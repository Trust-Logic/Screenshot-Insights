// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { eq } from "drizzle-orm";
import { injectable } from "inversify";
import { FORGE_SQL_ORM } from "./DbUtils";
import { imageChunk } from "./entities";
import { Nearest, nearestChunkRows } from "./VectorQueries";

export type NewChunk = typeof imageChunk.$inferInsert;

@injectable()
export class ImageChunkRepository {
  /** The vectors (whole text, then quarters) of an indexed image. */
  async embeddingsOf(attachmentId: string): Promise<number[][]> {
    const rows = await FORGE_SQL_ORM.select({ embedding: imageChunk.embedding })
      .from(imageChunk)
      .where(eq(imageChunk.attachmentId, attachmentId));
    return rows.map((r) => r.embedding);
  }

  async insertAll(rows: NewChunk[]): Promise<void> {
    await FORGE_SQL_ORM.insert(imageChunk).values(rows);
  }

  /** Chunk vectors nearest to the vector among the images created since `since`. */
  nearest(
    vector: number[],
    since: Date,
    limit: number,
    excludeIssueKey?: string,
  ): Promise<Nearest[]> {
    return nearestChunkRows(vector, since, limit, excludeIssueKey);
  }
}
