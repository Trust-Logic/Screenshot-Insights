// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import { and, asc, inArray, sql } from "drizzle-orm";
import { formatLimitOffset, vecCosineDistance } from "forge-sql-orm";
import { getAi } from "./ai";
import { findCandidates } from "./candidates";
import { forgeSQL } from "./db";
import { imageChunk, imageIndex } from "./entities";
import { fetchIssueSummary } from "./jira";
import {
  chunkTexts,
  compareIndexed,
  cosine,
  embeddingInput,
  extractErrorTokens,
  tokenize,
  Verdict,
} from "./textDiff";

const SEMANTIC_HITS = 30;
const LIKE_HITS = 50;
const MAX_RESULTS = 20;
/** A short query is far from a whole page in embedding space, so the floor is low. */
const MIN_SEMANTIC = 0.3;
const MIN_IMAGE_SIMILARITY = 0.5;
const MIN_QUERY_WORDS_FOR_IMAGE = 3;
const RRF_K = 60;
const SNIPPET_CHARS = 180;

export interface SearchResult {
  attachmentId: string;
  issueKey: string;
  summary: string;
  status: string;
  filename: string;
  /** Best embedding similarity (0-1); null when the image was found by text only. */
  similarity: number | null;
  /** The query words occur in the stored OCR text (SQL LIKE). */
  textMatch: boolean;
  /** Part of the OCR text around the first matching word. */
  snippet: string;
  verdict?: Verdict;
}

export interface SearchResponse {
  results: SearchResult[];
  /** Words recognised in a screenshot used as the query. */
  recognizedWords?: number;
}

const escapeLike = (word: string) => word.replace(/[\\%_]/g, (c) => `\\${c}`);

const queryWords = (query: string): string[] =>
  [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 8);

const searchable = sql`lower(coalesce(${imageIndex.fullText}, ${imageIndex.tokens}))`;

function snippetOf(text: string, words: string[]): string {
  const lower = text.toLowerCase();
  const at = words.map((w) => lower.indexOf(w)).find((i) => i >= 0) ?? 0;
  const from = Math.max(0, at - SNIPPET_CHARS / 3);
  const part = text.slice(from, from + SNIPPET_CHARS).trim();
  return `${from > 0 ? "…" : ""}${part}${from + SNIPPET_CHARS < text.length ? "…" : ""}`;
}

const distanceAlias = sql.raw("distance");

async function likeRows(words: string[]): Promise<string[]> {
  if (words.length === 0) return [];
  const rows = await forgeSQL
    .select({ attachmentId: imageIndex.attachmentId })
    .from(imageIndex)
    .where(and(...words.map((w) => sql`${searchable} like ${`%${escapeLike(w)}%`}`)))
    .limit(formatLimitOffset(LIKE_HITS));
  return rows.map((r) => r.attachmentId);
}

/** Attachments nearest to the vector, best first (whole-text rows and chunks, best of both). */
async function semanticRows(vector: number[]): Promise<Map<string, number>> {
  const best = new Map<string, number>();
  const note = (attachmentId: string, distance: number) =>
    best.set(attachmentId, Math.max(best.get(attachmentId) ?? -1, 1 - distance));
  const [whole, chunks] = await Promise.all([
    forgeSQL
      .select({
        attachmentId: imageIndex.attachmentId,
        distance: sql<number>`${vecCosineDistance(imageIndex.embedding, vector)} as \`${distanceAlias}\``,
      })
      .from(imageIndex)
      .orderBy(asc(distanceAlias))
      .limit(formatLimitOffset(SEMANTIC_HITS)),
    forgeSQL
      .select({
        attachmentId: imageChunk.attachmentId,
        distance: sql<number>`${vecCosineDistance(imageChunk.embedding, vector)} as \`${distanceAlias}\``,
      })
      .from(imageChunk)
      .orderBy(asc(distanceAlias))
      .limit(formatLimitOffset(SEMANTIC_HITS)),
  ]);
  for (const row of [...whole, ...chunks]) note(row.attachmentId, row.distance);
  return best;
}

interface Scored {
  attachmentId: string;
  score: number;
  similarity: number | null;
  textMatch: boolean;
  verdict?: Verdict;
}

/** Fills in issue data, drops images of issues the user cannot see, keeps the best MAX_RESULTS. */
async function finish(scored: Scored[], words: string[]): Promise<SearchResult[]> {
  const ranked = scored.sort((a, b) => b.score - a.score).slice(0, MAX_RESULTS * 2);
  if (ranked.length === 0) return [];
  const rows = await forgeSQL
    .select({
      attachmentId: imageIndex.attachmentId,
      issueKey: imageIndex.issueKey,
      filename: imageIndex.filename,
      text: sql<string>`coalesce(${imageIndex.fullText}, ${imageIndex.tokens})`,
    })
    .from(imageIndex)
    .where(
      inArray(
        imageIndex.attachmentId,
        ranked.map((r) => r.attachmentId),
      ),
    );
  const byId = new Map(rows.map((r) => [r.attachmentId, r]));
  const issues = new Map<string, Promise<{ summary: string; status: string } | null>>();
  const issueInfo = (key: string) => {
    if (!issues.has(key)) issues.set(key, fetchIssueSummary(key));
    return issues.get(key)!;
  };

  const results: SearchResult[] = [];
  for (const item of ranked) {
    const row = byId.get(item.attachmentId);
    if (!row) continue;
    const info = await issueInfo(row.issueKey);
    if (!info) continue; // no access to that issue
    results.push({
      attachmentId: row.attachmentId,
      issueKey: row.issueKey,
      filename: row.filename,
      ...info,
      similarity: item.similarity,
      textMatch: item.textMatch,
      verdict: item.verdict,
      snippet: snippetOf(row.text, words),
    });
    if (results.length >= MAX_RESULTS) break;
  }
  return results;
}

/** Words typed by the user: SQL LIKE on the OCR text plus semantic search, fused with RRF. */
export async function searchByText(query: string): Promise<SearchResponse> {
  const words = queryWords(query);
  if (words.length === 0) return { results: [] };
  const ai = await getAi();
  const vector = await ai.getVector(embeddingInput(query) || query.toLowerCase());
  const [likeIds, semantic] = await Promise.all([likeRows(words), semanticRows(vector)]);

  const semanticIds = [...semantic.entries()]
    .filter(([, similarity]) => similarity >= MIN_SEMANTIC)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id);
  const scored = new Map<string, Scored>();
  const add = (id: string, rank: number, patch: Partial<Scored>) => {
    const item = scored.get(id) ?? {
      attachmentId: id,
      score: 0,
      similarity: semantic.get(id) ?? null,
      textMatch: false,
    };
    item.score += 1 / (RRF_K + rank);
    Object.assign(item, patch);
    scored.set(id, item);
  };
  likeIds.forEach((id, rank) => add(id, rank, { textMatch: true }));
  semanticIds.forEach((id, rank) => add(id, rank, {}));
  return { results: await finish([...scored.values()], words) };
}

/**
 * A screenshot used as the query: its text is read with OCR and matched like indexed images are
 * (whole text and quarters, so a crop finds its page).
 */
export async function searchByImage(image: Buffer): Promise<SearchResponse> {
  const ai = await getAi();
  const [raw] = await ai.recognizeTexts([image]);
  const words = tokenize(raw);
  if (words.length < MIN_QUERY_WORDS_FOR_IMAGE) {
    return { results: [], recognizedWords: words.length };
  }
  const tokens = words.join(" ");
  const vectors = await Promise.all(chunkTexts(tokens).map((text) => ai.getVector(text)));
  const whole = vectors[0];
  const query = { tokens, errorTokens: extractErrorTokens(raw).join(" ") };

  const scored: Scored[] = [];
  for (const candidate of await findCandidates({ embedding: whole, vectors }, "")) {
    const wholeSimilarity = cosine(whole, candidate.embedding);
    const match = compareIndexed(
      query,
      candidate,
      wholeSimilarity,
      false,
      candidate.chunkSimilarity,
    );
    const similarity = Math.max(wholeSimilarity, candidate.chunkSimilarity);
    const relevant =
      match.verdict === "same" || match.sameError || similarity >= MIN_IMAGE_SIMILARITY;
    if (!relevant) continue;
    scored.push({
      attachmentId: candidate.attachmentId,
      score: (match.verdict === "same" ? 1 : 0) + similarity + (match.sameError ? 0.1 : 0),
      similarity,
      textMatch: false,
      verdict: match.verdict,
    });
  }
  const results = await finish(scored, words.slice(0, 8));
  return { results, recognizedWords: words.length };
}
