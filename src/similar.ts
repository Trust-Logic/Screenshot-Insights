// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import api, { route } from "@forge/api";
import { inArray } from "drizzle-orm";
import { findCandidates } from "./candidates";
import { forgeSQL } from "./db";
import { imageIndex } from "./entities";
import {
  fetchAttachments,
  fetchIssueSummary,
  MAX_ATTACHMENT_BYTES,
  imageAttachments,
} from "./jira";
import { createdSince, getWindowCutoff } from "./settings";
import { compareIndexed, cosine, IndexedText, isRelevantMatch, StoredMatch } from "./textDiff";

const MAX_MATCHES = 3;
const MAX_WORDS = 12;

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

interface SimilarMatch {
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
  /** Image attachments (PNG, JPEG) of this issue, and how many of them are not indexed yet. */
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

/** Screenshots of other issues that look like the ones of this issue (as the current user). */
export async function findSimilarMatches(issueKey: string): Promise<SimilarResult> {
  // screenshots older than the admin's time window are not indexed, so they are not "pending"
  const since = await getWindowCutoff();
  const images = createdSince(
    imageAttachments(await fetchAttachments(issueKey, "user")).filter(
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
}
