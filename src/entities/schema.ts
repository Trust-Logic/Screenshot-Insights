// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  index,
  int,
  longtext,
  mysqlTable,
  primaryKey,
  text,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";
import { forgeDateTimeString, uuidBinary, vectorTiDBType } from "forge-sql-orm";

/** One row per indexed image attachment (PNG or JPEG): OCR words plus a MiniLM embedding of them. */
export const imageIndex = mysqlTable(
  "image_index",
  {
    /** Random UUID (no AUTO_INCREMENT: sequential keys make write hotspots in TiDB). */
    id: uuidBinary("id")
      .notNull()
      .$defaultFn(() => randomUUID()),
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
    /** When the attachment was created in Jira (rows from before v4: when they were migrated). */
    createdAt: forgeDateTimeString("created_at")
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    primaryKey({ columns: [table.id], name: "id" }),
    uniqueIndex("uq_image_index_attachment").on(table.attachmentId),
    index("idx_image_index_issue").on(table.issueKey),
    index("idx_image_index_created").on(table.createdAt),
  ],
);

/**
 * Extra vectors per image: part 0 is the whole text, parts 1-4 are its quarters. A small crop of
 * a page sits far from the whole page's vector but close to the quarter that contains it.
 */
export const imageChunk = mysqlTable(
  "image_chunk",
  {
    /** Random UUID (no AUTO_INCREMENT: sequential keys make write hotspots in TiDB). */
    id: uuidBinary("id")
      .notNull()
      .$defaultFn(() => randomUUID()),
    attachmentId: varchar("attachment_id", { length: 64 }).notNull(),
    issueKey: varchar("issue_key", { length: 64 }).notNull(),
    part: int().notNull(),
    embedding: vectorTiDBType("embedding", { dimension: 384 }).notNull(),
    /** Same as `image_index.created_at` of the image the chunk belongs to. */
    createdAt: forgeDateTimeString("created_at")
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    primaryKey({ columns: [table.id], name: "id" }),
    uniqueIndex("uq_image_chunk_part").on(table.attachmentId, table.part),
    index("idx_image_chunk_issue").on(table.issueKey),
    index("idx_image_chunk_created").on(table.createdAt),
  ],
);

/**
 * Screenshots found by the hourly scan that are not indexed yet. The batch indexer takes them
 * `BATCH_SIZE` at a time and deletes a row once the image is indexed. A row with too many failed
 * attempts is kept (so the scan does not add it again) but is not retried.
 */
export const indexTask = mysqlTable(
  "index_task",
  {
    id: uuidBinary("id")
      .notNull()
      .$defaultFn(() => randomUUID()),
    attachmentId: varchar("attachment_id", { length: 64 }).notNull(),
    issueKey: varchar("issue_key", { length: 64 }).notNull(),
    filename: varchar({ length: 255 }).notNull(),
    attempts: int().notNull().default(0),
    /** When the attachment was created in Jira. */
    createdAt: forgeDateTimeString("created_at")
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    primaryKey({ columns: [table.id], name: "id" }),
    uniqueIndex("uq_index_task_attachment").on(table.attachmentId),
    index("idx_index_task_created").on(table.createdAt),
  ],
);
