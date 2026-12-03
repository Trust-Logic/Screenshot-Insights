// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { and, gte, inArray, sql } from "drizzle-orm";
import { formatLimitOffset } from "forge-sql-orm";
import { injectable } from "inversify";
import { FORGE_SQL_ORM } from "./DbUtils";
import { imageIndex } from "./entities";
import { Nearest, nearestImageRows } from "./VectorQueries";

/** A row of the index: the OCR words, the error lines and the vector of one document. */
export interface IndexedImage {
  attachmentId: string;
  issueKey: string;
  filename: string;
  tokens: string;
  errorTokens: string;
  embedding: number[];
}

export interface ImageText {
  attachmentId: string;
  issueKey: string;
  filename: string;
  text: string;
}

export type NewImage = typeof imageIndex.$inferInsert;

/** `IN (...)` lists are sent in parts of this size. */
const IN_CHUNK = 500;

const escapeLike = (word: string) => word.replace(/[\\%_]/g, (c) => `\\${c}`);
const searchable = sql`lower(coalesce(${imageIndex.fullText}, ${imageIndex.tokens}))`;

@injectable()
export class ImageIndexRepository {
  /** Which of the attachments are in the index. */
  async existingIds(attachmentIds: string[]): Promise<Set<string>> {
    const known = new Set<string>();
    for (let from = 0; from < attachmentIds.length; from += IN_CHUNK) {
      const rows = await FORGE_SQL_ORM.select({ attachmentId: imageIndex.attachmentId })
        .from(imageIndex)
        .where(inArray(imageIndex.attachmentId, attachmentIds.slice(from, from + IN_CHUNK)));
      for (const row of rows) known.add(row.attachmentId);
    }
    return known;
  }

  /** The index rows (words and vector) of the attachments. */
  async findIndexed(attachmentIds: string[]): Promise<IndexedImage[]> {
    if (attachmentIds.length === 0) return [];
    return FORGE_SQL_ORM.select({
      attachmentId: imageIndex.attachmentId,
      issueKey: imageIndex.issueKey,
      filename: imageIndex.filename,
      tokens: imageIndex.tokens,
      errorTokens: imageIndex.errorTokens,
      embedding: imageIndex.embedding,
    })
      .from(imageIndex)
      .where(inArray(imageIndex.attachmentId, attachmentIds));
  }

  /** The text of the attachments (the full text, else the words), for snippets and the rerank. */
  async findTexts(attachmentIds: string[]): Promise<ImageText[]> {
    return FORGE_SQL_ORM.select({
      attachmentId: imageIndex.attachmentId,
      issueKey: imageIndex.issueKey,
      filename: imageIndex.filename,
      text: sql<string>`coalesce(${imageIndex.fullText}, ${imageIndex.tokens})`,
    })
      .from(imageIndex)
      .where(inArray(imageIndex.attachmentId, attachmentIds));
  }

  /** Attachments created since `since` whose text contains every word (SQL LIKE). */
  async findIdsByWords(words: string[], since: Date, limit: number): Promise<string[]> {
    if (words.length === 0) return [];
    const rows = await FORGE_SQL_ORM.select({ attachmentId: imageIndex.attachmentId })
      .from(imageIndex)
      .where(
        and(
          gte(imageIndex.createdAt, since),
          ...words.map((w) => sql`${searchable} like ${`%${escapeLike(w)}%`}`),
        ),
      )
      .limit(formatLimitOffset(limit));
    return rows.map((r) => r.attachmentId);
  }

  /** Images of the window that are in the index. */
  async countSince(since: Date): Promise<number> {
    const [row] = await FORGE_SQL_ORM.select({ count: sql<number>`count(*)` })
      .from(imageIndex)
      .where(gte(imageIndex.createdAt, since));
    return Number(row?.count ?? 0);
  }

  /** Throws when the attachment is in the index already (unique key). */
  async insert(row: NewImage): Promise<void> {
    await FORGE_SQL_ORM.insert(imageIndex).values([row]);
  }

  /** Whole-text vectors nearest to the vector among the images created since `since`. */
  nearest(
    vector: number[],
    since: Date,
    limit: number,
    excludeIssueKey?: string,
  ): Promise<Nearest[]> {
    return nearestImageRows(vector, since, limit, excludeIssueKey);
  }
}
