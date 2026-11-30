// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import Resolver, { Request } from "@forge/resolver";
import api, { route } from "@forge/api";
import { Queue } from "@forge/events";
import { applySchemaMigrations, dropSchemaMigrations } from "forge-sql-orm";
import { eq, inArray, sql } from "drizzle-orm";
import migration from "./migration";
import { forgeSQL } from "./db";
import { findCandidates } from "./candidates";
import { imageIndex } from "./entities";
import { fetchAttachments, fetchIssueSummary, MAX_ATTACHMENT_BYTES, pngAttachments } from "./jira";
import { indexIssue } from "./indexer";
import {
  getWindowMonths,
  isWindowOption,
  setWindowMonths,
  WINDOW_MONTH_OPTIONS,
  createdSince,
  getWindowCutoff,
} from "./settings";
import { signIssueSubscribeToken } from "./issueEvents";
import { describeError, getProgress, publishProgress, signSubscribeToken } from "./progress";
import { discover, indexBatch, startDiscovery } from "./sync";
import { searchByImage, searchByText } from "./search";
import { compareIndexed, cosine, IndexedText, isRelevantMatch, StoredMatch } from "./textDiff";

// Several Forge functions share this bundle so that their memory stays separate:
//  - `handler` (resolver): SQL reads, never loads the AI models;
//  - `handlerIssueEvent` queues an issue, `handlerIndexQueue` does OCR + embeddings and writes the index.
const resolver = new Resolver();

const MAX_MATCHES = 3;
const MAX_WORDS = 12;
const INDEX_QUEUE = "index-queue";

type IssueContext = { extension?: { issue?: { key?: string } } };

function getIssueKey(req: Request): string {
  const key = (req.context as IssueContext).extension?.issue?.key;
  if (!key) {
    throw new Error("This resolver must be called from an issue panel");
  }
  return key;
}

/** Index rows (OCR words + embedding) of the given attachments of this issue. */
async function loadIndexed(attachmentIds: string[]) {
  if (attachmentIds.length === 0) return [];
  return forgeSQL
    .select({
      attachmentId: imageIndex.attachmentId,
      filename: imageIndex.filename,
      tokens: imageIndex.tokens,
      errorTokens: imageIndex.errorTokens,
      embedding: imageIndex.embedding,
    })
    .from(imageIndex)
    .where(inArray(imageIndex.attachmentId, attachmentIds));
}

export interface SimilarMatch {
  /** The image of this issue and the similar image found in another issue. */
  attachmentId: string;
  filename: string;
  matchAttachmentId: string;
  matchFilename: string;
  issueKey: string;
  summary: string;
  status: string;
  similarity: number;
  wordOverlap: number;
  verdict: StoredMatch["verdict"];
  sameError: boolean;
  removed: string[];
  added: string[];
  alreadyLinked: boolean;
}

export interface SimilarResult {
  /** PNG attachments of this issue, and how many of them are not indexed yet. */
  imageCount: number;
  pending: number;
  matches: SimilarMatch[];
}

async function fetchLinkedKeys(issueKey: string): Promise<Set<string>> {
  const response = await api
    .asUser()
    .requestJira(route`/rest/api/3/issue/${issueKey}?fields=issuelinks`);
  if (!response.ok) return new Set();
  const body = (await response.json()) as {
    fields?: { issuelinks?: { inwardIssue?: { key: string }; outwardIssue?: { key: string } }[] };
  };
  const keys = new Set<string>();
  for (const link of body.fields?.issuelinks ?? []) {
    if (link.inwardIssue) keys.add(link.inwardIssue.key);
    if (link.outwardIssue) keys.add(link.outwardIssue.key);
  }
  return keys;
}

resolver.define("findSimilar", async (req: Request): Promise<SimilarResult> => {
  const issueKey = getIssueKey(req);
  // screenshots older than the admin's time window are not indexed, so they are not "pending"
  const since = await getWindowCutoff();
  const images = createdSince(
    pngAttachments(await fetchAttachments(issueKey, "user")).filter(
      (a) => a.size <= MAX_ATTACHMENT_BYTES,
    ),
    since,
  );
  const own = await loadIndexed(images.map((a) => a.id));
  const pending = images.length - own.length;

  // Best candidate per other issue, across all indexed images of this issue.
  const best = new Map<
    string,
    SimilarMatch & {
      score: number;
      texts: { a: IndexedText & { embedding: number[] }; b: IndexedText & { embedding: number[] } };
    }
  >();
  for (const image of own) {
    for (const candidate of await findCandidates(image, issueKey, since)) {
      const whole = cosine(image.embedding, candidate.embedding);
      const match = compareIndexed(image, candidate, whole, false, candidate.chunkSimilarity);
      // "similar" alone is noisy (same app, same menu): a strong match or the same error text
      const relevant = isRelevantMatch(match);
      if (!relevant) continue;
      // a crop is far from the whole page: report the closest chunk, not the whole-text similarity
      const similarity = Math.max(whole, candidate.chunkSimilarity);
      const score = (match.verdict === "same" ? 1 : 0) + similarity + (match.sameError ? 0.1 : 0);
      if (score <= (best.get(candidate.issueKey)?.score ?? -1)) continue;
      best.set(candidate.issueKey, {
        attachmentId: image.attachmentId,
        filename: image.filename,
        matchAttachmentId: candidate.attachmentId,
        matchFilename: candidate.filename,
        issueKey: candidate.issueKey,
        summary: "",
        status: "",
        similarity,
        wordOverlap: match.wordOverlap,
        verdict: match.verdict,
        sameError: match.sameError,
        removed: [],
        added: [],
        texts: { a: image, b: candidate },
        alreadyLinked: false,
        score,
      });
    }
  }

  const ranked = [...best.values()].sort((a, b) => b.score - a.score);
  const linked = ranked.length ? await fetchLinkedKeys(issueKey) : new Set<string>();
  const matches: SimilarMatch[] = [];
  for (const { score: _score, texts, ...match } of ranked) {
    if (matches.length >= MAX_MATCHES) break;
    const info = await fetchIssueSummary(match.issueKey);
    if (!info) continue;
    const words = compareIndexed(texts.a, texts.b, cosine(texts.a.embedding, texts.b.embedding));
    matches.push({
      ...match,
      ...info,
      removed: words.removed.slice(0, MAX_WORDS),
      added: words.added.slice(0, MAX_WORDS),
      alreadyLinked: linked.has(match.issueKey),
    });
  }
  return { imageCount: images.length, pending, matches };
});

const enqueueIndexing = (issueKey: string) =>
  new Queue({ key: INDEX_QUEUE }).push({ body: { issueKey } });

// The token that lets the panel of this issue follow its matches live (subscribe, this issue
// only). Only a user who can see the issue gets one: the issue is loaded as the user.
resolver.define("getRealtimeToken", async (req: Request) => {
  const issueKey = getIssueKey(req);
  if (!(await fetchIssueSummary(issueKey))) {
    throw new Error("You cannot see this issue");
  }
  return signIssueSubscribeToken(issueKey);
});

resolver.define("scanIssue", async (req: Request): Promise<void> => {
  await enqueueIndexing(getIssueKey(req));
});

resolver.define("linkIssue", async (req: Request<{ issueKey: string }>): Promise<void> => {
  const response = await api.asUser().requestJira(route`/rest/api/3/issueLink`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: { name: "Relates" },
      inwardIssue: { key: req.payload.issueKey },
      outwardIssue: { key: getIssueKey(req) },
    }),
  });
  if (!response.ok) {
    throw new Error(`Could not link the issues (${response.status})`);
  }
});

export const handler = resolver.getDefinitions();

// Global page "Screenshot search": its own function, because it loads the models (embeddings, OCR)
// that must not share memory with the issue panel resolver.
const MAX_QUERY_CHARS = 200;
const MAX_QUERY_IMAGE_BYTES = 6 * 1024 * 1024;
const searchResolver = new Resolver();

searchResolver.define("searchText", async (req: Request<{ query: string }>) =>
  searchByText(String(req.payload.query ?? "").slice(0, MAX_QUERY_CHARS)),
);

searchResolver.define("searchImage", async (req: Request<{ imageBase64: string }>) => {
  const image = Buffer.from(String(req.payload.imageBase64 ?? ""), "base64");
  if (image.length === 0 || image.length > MAX_QUERY_IMAGE_BYTES) {
    throw new Error("Use an image up to 6 MB");
  }
  return searchByImage(image);
});

export const handlerSearch = searchResolver.getDefinitions();

// Admin / configure page (jira:adminPage): its own function, it only touches the settings table.
const adminResolver = new Resolver();

async function requireJiraAdmin(): Promise<void> {
  const response = await api
    .asUser()
    .requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
  const body = response.ok
    ? ((await response.json()) as { permissions?: { ADMINISTER?: { havePermission?: boolean } } })
    : undefined;
  if (!body?.permissions?.ADMINISTER?.havePermission) {
    throw new Error("Only Jira administrators can change these settings");
  }
}

adminResolver.define("getSettings", async () => ({
  windowMonths: await getWindowMonths(),
  windowOptions: [...WINDOW_MONTH_OPTIONS],
}));

// Progress of the catch-up job, read from the tables. For Jira administrators only: the realtime
// event only says "refresh", the page then asks for the state here.
adminResolver.define("getProgress", async () => {
  await requireJiraAdmin();
  return getProgress();
});

// "Index now": the same scan the hourly trigger starts, so an administrator does not have to wait.
// The token that lets this administrator follow the progress live (subscribe only). Without it
// nobody can subscribe to the signed channel.
adminResolver.define("getRealtimeToken", async () => {
  await requireJiraAdmin();
  return signSubscribeToken();
});

adminResolver.define("startIndexing", async () => {
  await requireJiraAdmin();
  await startDiscovery();
  return { started: true };
});

adminResolver.define("saveSettings", async (req: Request<{ windowMonths: number }>) => {
  await requireJiraAdmin();
  const months = Number(req.payload.windowMonths);
  if (!isWindowOption(months)) {
    throw new Error(`Choose one of ${WINDOW_MONTH_OPTIONS.join(", ")} months`);
  }
  await setWindowMonths(months);
  return { windowMonths: months };
});

export const handlerAdmin = adminResolver.getDefinitions();

// --- background indexing (separate Forge function, so the models never share memory with the resolver)

export const handlerIssueEvent = async (event: { issue?: { key?: string } }): Promise<void> => {
  const key = event.issue?.key;
  if (key) {
    await enqueueIndexing(key);
  }
};

// Async events API v2: the consumer is a plain function and the pushed data is `event.body`.
export const handlerIndexQueue = async (event: { body: { issueKey?: string } }): Promise<void> => {
  const { issueKey } = event.body;
  if (issueKey) {
    try {
      const indexed = await indexIssue(issueKey);
      console.log(`Indexed ${indexed} new image(s) of ${issueKey}`);
      // new screenshots changed the index: tell the admin page (nothing to tell for an issue
      // update that brought no new screenshot, and that is the usual case)
      if (indexed > 0) await publishProgress();
    } catch (e) {
      // Forge SQL hides the reason in `debug`, which a plain log prints as [Object]
      console.error(`Could not index ${issueKey}: ${describeError(e).details}`);
      throw e;
    }
  }
};

// Hourly scheduled trigger -> discover queue -> index-batch queue (see src/sync.ts).
export const handlerSchedule = async (): Promise<void> => startDiscovery();

export const handlerDiscover = async (event: { body: { pageToken?: string } }): Promise<void> =>
  discover(event.body?.pageToken);

export const handlerIndexBatch = async (): Promise<void> => indexBatch();

// --- development helper: run the indexing for one issue synchronously and see the result/error.
// The URL has no authentication, so it only indexes (idempotent) and returns counts and errors.

const json = (statusCode: number, body: unknown) => ({
  statusCode,
  statusText: statusCode === 200 ? "OK" : "Error",
  headers: { "Content-Type": ["application/json"] },
  body: JSON.stringify(body),
});

/** Candidates of other issues for every indexed image of `issueKey`, with all the metrics. */
async function debugSimilar(issueKey: string) {
  const own = await forgeSQL
    .select({
      attachmentId: imageIndex.attachmentId,
      filename: imageIndex.filename,
      tokens: imageIndex.tokens,
      errorTokens: imageIndex.errorTokens,
      embedding: imageIndex.embedding,
    })
    .from(imageIndex)
    .where(eq(imageIndex.issueKey, issueKey));
  const out = [];
  for (const image of own) {
    const candidates = await findCandidates(image, issueKey, await getWindowCutoff());
    out.push({
      image: image.filename,
      words: image.tokens.split(" ").length,
      candidates: candidates
        .map((c) => {
          const whole = cosine(image.embedding, c.embedding);
          const m = compareIndexed(image, c, whole, false, c.chunkSimilarity);
          return {
            issue: c.issueKey,
            file: c.filename,
            similarity: Number(whole.toFixed(3)),
            chunkSimilarity: Number(c.chunkSimilarity.toFixed(3)),
            wordOverlap: Number(m.wordOverlap.toFixed(3)),
            containment: Number(m.containment.toFixed(3)),
            phrases: Number(m.phraseContainment.toFixed(3)),
            errorOverlap: m.errorOverlap,
            verdict: m.verdict,
          };
        })
        .sort((a, b) => b.chunkSimilarity - a.chunkSimilarity),
    });
  }
  return out;
}

export const handlerDebugIndex = async (event: { queryParameters?: Record<string, string[]> }) => {
  if (event.queryParameters?.list?.[0] === "1") {
    const rows = await forgeSQL
      .select({
        attachmentId: imageIndex.attachmentId,
        issueKey: imageIndex.issueKey,
        filename: imageIndex.filename,
        words: sql<number>`length(${imageIndex.tokens}) - length(replace(${imageIndex.tokens}, ' ', '')) + 1`,
        errorWords: sql<number>`length(${imageIndex.errorTokens}) - length(replace(${imageIndex.errorTokens}, ' ', '')) + 1`,
        tokens: imageIndex.tokens,
        errorTokens: imageIndex.errorTokens,
        textChars: sql<number>`length(${imageIndex.fullText})`,
        chunks: sql<number>`(select count(*) from image_chunk c where c.attachment_id = image_index.attachment_id)`,
      })
      .from(imageIndex);
    return json(200, rows);
  }
  if (event.queryParameters?.migrate?.[0] === "1") {
    try {
      return json(200, { migrated: await applySchemaMigrations(migration) });
    } catch (e) {
      return json(500, { error: e instanceof Error ? e.message : String(e) });
    }
  }
  const key = event.queryParameters?.issue?.[0];
  if (!key || !/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) {
    return json(400, { error: "Use ?issue=KEY-1 (add &reset=1 to drop its index rows first)" });
  }
  const started = Date.now();
  try {
    if (event.queryParameters?.reset?.[0] === "1") {
      await forgeSQL.delete(imageIndex).where(eq(imageIndex.issueKey, key));
    }
    if (event.queryParameters?.similar?.[0] === "1") {
      return json(200, { issue: key, candidates: await debugSimilar(key) });
    }
    if (event.queryParameters?.async?.[0] === "1") {
      await enqueueIndexing(key);
      return json(200, { issue: key, queued: true });
    }
    const indexed = await indexIssue(key);
    const [{ total }] = await forgeSQL.select({ total: sql<number>`count(*)` }).from(imageIndex);
    return json(200, {
      issue: key,
      indexedNow: indexed,
      rowsInIndex: Number(total),
      ms: Date.now() - started,
    });
  } catch (e) {
    const error =
      e instanceof Error ? { message: e.message, stack: e.stack } : { message: String(e) };
    return json(500, { issue: key, error, ms: Date.now() - started });
  }
};

export const handlerMigration = async () => applySchemaMigrations(migration);

// TEMPORARY web trigger: drops every table and the migration history (forge-sql-orm refuses to do
// it in PRODUCTION). To be removed when there is a production version.
export const handlerDropMigrations = async () => dropSchemaMigrations();
