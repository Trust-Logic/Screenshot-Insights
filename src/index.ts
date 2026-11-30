// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import Resolver, { Request } from "@forge/resolver";
import api, { route } from "@forge/api";
import { Queue } from "@forge/events";
import { applySchemaMigrations } from "forge-sql-orm";
import { eq, inArray, sql } from "drizzle-orm";
import migration from "./migration";
import { forgeSQL } from "./db";
import { findCandidates } from "./candidates";
import { imageIndex } from "./entities";
import { diffPngs, DiffResult } from "./opencv";
import {
  downloadAttachment,
  fetchAttachments,
  fetchIssueSummary,
  MAX_ATTACHMENT_BYTES,
  pngAttachments,
} from "./jira";
import { backfillChunks, backfillText, indexIssue } from "./indexer";
import { searchByImage, searchByText } from "./search";
import { compareIndexed, cosine, IndexedText, StoredMatch } from "./textDiff";

// Two Forge functions share this bundle so that their memory stays separate:
//  - `handler` (resolver): OpenCV diff + SQL reads, never loads the AI models;
//  - `handlerIssueEvent` queues an issue, `handlerIndexQueue` does OCR + embeddings and writes the index.
const resolver = new Resolver();

const DEFAULT_THRESHOLD = 30;
const DEFAULT_TOLERANCE = 2;
const MAX_TOLERANCE = 10;
const MAX_SIDE = 1280;
// Tiny crops sit far from a whole page in embedding space, so score a wide candidate set by words.
const CANDIDATES_PER_IMAGE = 200;
const MAX_MATCHES = 3;
const MAX_WORDS = 12;
const MIN_SIMILAR = 0.85;
const INDEX_QUEUE = "index-queue";

type IssueContext = { extension?: { issue?: { key?: string } } };

function getIssueKey(req: Request): string {
  const key = (req.context as IssueContext).extension?.issue?.key;
  if (!key) {
    throw new Error("This resolver must be called from an issue panel");
  }
  return key;
}

resolver.define(
  "compare",
  async (
    req: Request<{
      attachmentA: string;
      attachmentB: string;
      threshold?: number;
      tolerance?: number;
      align?: boolean;
    }>,
  ): Promise<DiffResult> => {
    // Attachments are downloaded as the viewing user, so Jira enforces their permissions; this
    // also allows comparing with an attachment of another issue (a similar-image match).
    const [a, b] = await Promise.all([
      downloadAttachment(req.payload.attachmentA, "user"),
      downloadAttachment(req.payload.attachmentB, "user"),
    ]);
    const threshold = Math.min(255, Math.max(1, req.payload.threshold ?? DEFAULT_THRESHOLD));
    const tolerance = Math.min(
      MAX_TOLERANCE,
      Math.max(0, Math.round(req.payload.tolerance ?? DEFAULT_TOLERANCE)),
    );
    return diffPngs(a, b, {
      threshold,
      tolerance,
      align: req.payload.align ?? true,
      maxSide: MAX_SIDE,
    });
  },
);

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
  const images = pngAttachments(await fetchAttachments(issueKey, "user")).filter(
    (a) => a.size <= MAX_ATTACHMENT_BYTES,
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
    for (const candidate of await findCandidates(image, issueKey)) {
      const whole = cosine(image.embedding, candidate.embedding);
      const match = compareIndexed(image, candidate, whole, false, candidate.chunkSimilarity);
      // "similar" alone is noisy (same app, same menu): require a strong match or the same error text
      const relevant =
        match.verdict === "same" ||
        match.sameError ||
        (match.verdict === "similar" && match.semanticSimilarity >= MIN_SIMILAR);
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
// that must not share memory with the OpenCV diff.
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

// --- background indexing (separate Forge function, so the models never share the OpenCV memory)

export const handlerIssueEvent = async (event: { issue?: { key?: string } }): Promise<void> => {
  const key = event.issue?.key;
  if (key) {
    await enqueueIndexing(key);
  }
};

// Async events API v2: the consumer is a plain function and the pushed data is `event.body`.
export const handlerIndexQueue = async (event: {
  body: { issueKey?: string; backfill?: boolean; backfillText?: boolean };
}): Promise<void> => {
  if (event.body.backfillText) {
    const { done, remaining } = await backfillText();
    console.log(`Stored the text of ${done} image(s), ${remaining} remaining`);
    if (remaining > 0 && done > 0) {
      await new Queue({ key: INDEX_QUEUE }).push({ body: { backfillText: true } });
    }
    return;
  }
  if (event.body.backfill) {
    const { done, remaining } = await backfillChunks();
    console.log(`Backfilled chunks of ${done} image(s), ${remaining} remaining`);
    if (remaining > 0 && done > 0) {
      await new Queue({ key: INDEX_QUEUE }).push({ body: { backfill: true } });
    }
    return;
  }
  const { issueKey } = event.body;
  if (issueKey) {
    console.log(`Indexed ${await indexIssue(issueKey)} new image(s) of ${issueKey}`);
  }
};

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
    const candidates = await findCandidates(image, issueKey);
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
  if (event.queryParameters?.backfilltext?.[0] === "1") {
    await new Queue({ key: INDEX_QUEUE }).push({ body: { backfillText: true } });
    return json(200, { queued: "full text backfill" });
  }
  if (event.queryParameters?.backfill?.[0] === "1") {
    await new Queue({ key: INDEX_QUEUE }).push({ body: { backfill: true } });
    return json(200, { queued: "chunk backfill" });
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
