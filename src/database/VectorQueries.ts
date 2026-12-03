// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { and, asc, gte, ne, sql } from "drizzle-orm";
import { formatLimitOffset, vecCosineDistance } from "forge-sql-orm";
import { FORGE_SQL_ORM } from "./DbUtils";
import { imageChunk, imageIndex } from "./entities";

export interface Nearest {
  attachmentId: string;
  /** Cosine distance to the query vector (0 = identical). */
  distance: number;
}

const distanceAlias = sql.raw("distance");

// The plain Drizzle builder: FORGE_SQL_ORM.select() aliases the fields, which a CTE cannot reference.
const db = () => FORGE_SQL_ORM.getDrizzleQueryBuilder();

/**
 * Both searches filter first, then rank by vector: a CTE keeps only the rows created on or after
 * `since` (and not of `excludeIssueKey`), and VEC_COSINE_DISTANCE is computed over that set only.
 */
export async function nearestChunkRows(
  vector: number[],
  since: Date,
  limit: number,
  excludeIssueKey?: string,
): Promise<Nearest[]> {
  const recent = db()
    .$with("recent_chunk")
    .as(
      db()
        .select({ attachmentId: imageChunk.attachmentId, embedding: imageChunk.embedding })
        .from(imageChunk)
        .where(
          and(
            gte(imageChunk.createdAt, since),
            excludeIssueKey ? ne(imageChunk.issueKey, excludeIssueKey) : undefined,
          ),
        ),
    );
  return db()
    .with(recent)
    .select({
      attachmentId: recent.attachmentId,
      distance: sql<number>`${vecCosineDistance(sql`${recent.embedding}`, vector)} as \`${distanceAlias}\``,
    })
    .from(recent)
    .orderBy(asc(distanceAlias))
    .limit(formatLimitOffset(limit));
}

export async function nearestImageRows(
  vector: number[],
  since: Date,
  limit: number,
  excludeIssueKey?: string,
): Promise<Nearest[]> {
  const recent = db()
    .$with("recent_image")
    .as(
      db()
        .select({ attachmentId: imageIndex.attachmentId, embedding: imageIndex.embedding })
        .from(imageIndex)
        .where(
          and(
            gte(imageIndex.createdAt, since),
            excludeIssueKey ? ne(imageIndex.issueKey, excludeIssueKey) : undefined,
          ),
        ),
    );
  return db()
    .with(recent)
    .select({
      attachmentId: recent.attachmentId,
      distance: sql<number>`${vecCosineDistance(sql`${recent.embedding}`, vector)} as \`${distanceAlias}\``,
    })
    .from(recent)
    .orderBy(asc(distanceAlias))
    .limit(formatLimitOffset(limit));
}
