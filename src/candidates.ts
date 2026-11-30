// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import { asc, eq, inArray, ne, sql } from "drizzle-orm";
import { formatLimitOffset, vecCosineDistance } from "forge-sql-orm";
import { forgeSQL } from "./db";
import { imageChunk, imageIndex } from "./entities";

/** Nearest chunk rows taken per query vector; an image contributes up to 5 query vectors. */
const CHUNK_HITS = 25;
/** Nearest whole-text rows: a safety net for images that have no chunk vectors yet. */
const WHOLE_HITS = 30;

export interface Candidate {
  attachmentId: string;
  issueKey: string;
  filename: string;
  tokens: string;
  errorTokens: string;
  embedding: number[];
  /** Best similarity between any chunk of the query image and any chunk of this candidate. */
  chunkSimilarity: number;
}

const distanceAlias = sql.raw("distance");

/**
 * Images of other issues that may show the same screen or a part of it. Every chunk of the image
 * (whole text, then its quarters) is searched among the chunks of the other images, so a small
 * crop finds the page whose quarter contains it. The words then decide (see compareIndexed).
 */
export async function findCandidates(
  image: {
    attachmentId?: string;
    embedding: number[];
    /** Chunk vectors of an image that is not in the index (a screenshot searched by the user). */
    vectors?: number[][];
  },
  excludeIssueKey: string,
): Promise<Candidate[]> {
  const own = image.attachmentId
    ? await forgeSQL
        .select({ embedding: imageChunk.embedding })
        .from(imageChunk)
        .where(eq(imageChunk.attachmentId, image.attachmentId))
    : [];
  const queries =
    own.length > 0 ? own.map((c) => c.embedding) : (image.vectors ?? [image.embedding]);

  const best = new Map<string, number>();
  const note = (attachmentId: string, distance: number) =>
    best.set(attachmentId, Math.max(best.get(attachmentId) ?? -1, 1 - distance));

  await Promise.all([
    ...queries.map(async (vector) => {
      const distance = sql<number>`${vecCosineDistance(imageChunk.embedding, vector)} as \`${distanceAlias}\``;
      const rows = await forgeSQL
        .select({ attachmentId: imageChunk.attachmentId, distance })
        .from(imageChunk)
        .where(ne(imageChunk.issueKey, excludeIssueKey))
        .orderBy(asc(distanceAlias))
        .limit(formatLimitOffset(CHUNK_HITS));
      for (const row of rows) note(row.attachmentId, row.distance);
    }),
    (async () => {
      const distance = sql<number>`${vecCosineDistance(imageIndex.embedding, image.embedding)} as \`${distanceAlias}\``;
      const rows = await forgeSQL
        .select({ attachmentId: imageIndex.attachmentId, distance })
        .from(imageIndex)
        .where(ne(imageIndex.issueKey, excludeIssueKey))
        .orderBy(asc(distanceAlias))
        .limit(formatLimitOffset(WHOLE_HITS));
      for (const row of rows) note(row.attachmentId, row.distance);
    })(),
  ]);

  if (best.size === 0) return [];
  const rows = await forgeSQL
    .select({
      attachmentId: imageIndex.attachmentId,
      issueKey: imageIndex.issueKey,
      filename: imageIndex.filename,
      tokens: imageIndex.tokens,
      errorTokens: imageIndex.errorTokens,
      embedding: imageIndex.embedding,
    })
    .from(imageIndex)
    .where(inArray(imageIndex.attachmentId, [...best.keys()]));
  return rows.map((row) => ({ ...row, chunkSimilarity: best.get(row.attachmentId) ?? 0 }));
}
