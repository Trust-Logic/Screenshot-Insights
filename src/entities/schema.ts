// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import {
  int,
  longtext,
  mysqlTable,
  primaryKey,
  text,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";
import { vectorTiDBType } from "forge-sql-orm";

/** One row per indexed PNG attachment: OCR words plus a MiniLM embedding of them. */
export const imageIndex = mysqlTable(
  "image_index",
  {
    id: int().autoincrement().notNull(),
    attachmentId: varchar("attachment_id", { length: 64 }).notNull(),
    issueKey: varchar("issue_key", { length: 64 }).notNull(),
    filename: varchar({ length: 255 }).notNull(),
    /** Word-like OCR tokens (lower case), also the input of the embedding. */
    tokens: text().notNull(),
    /** Tokens of lines that look like an error message (may be empty). */
    errorTokens: text("error_tokens").notNull(),
    /** Full OCR text as read (whitespace collapsed); null for rows indexed before it was stored. */
    fullText: longtext("full_text"),
    embedding: vectorTiDBType("embedding", { dimension: 384 }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.id], name: "id" }),
    uniqueIndex("uq_image_index_attachment").on(table.attachmentId),
  ],
);

/**
 * Extra vectors per image: part 0 is the whole text, parts 1-4 are its quarters. A small crop of
 * a page sits far from the whole page's vector but close to the quarter that contains it.
 */
export const imageChunk = mysqlTable(
  "image_chunk",
  {
    id: int().autoincrement().notNull(),
    attachmentId: varchar("attachment_id", { length: 64 }).notNull(),
    issueKey: varchar("issue_key", { length: 64 }).notNull(),
    part: int().notNull(),
    embedding: vectorTiDBType("embedding", { dimension: 384 }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.id], name: "id" }),
    uniqueIndex("uq_image_chunk_part").on(table.attachmentId, table.part),
  ],
);
