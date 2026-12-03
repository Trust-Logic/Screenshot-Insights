// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { asc, desc, inArray, lt, gte, sql } from "drizzle-orm";
import { formatLimitOffset } from "forge-sql-orm";
import { injectable } from "inversify";
import { MAX_ATTEMPTS } from "../constants";
import { FORGE_SQL_ORM } from "./DbUtils";
import { indexTask } from "./entities";

export interface IndexTaskRow {
  attachmentId: string;
  issueKey: string;
  filename: string;
  createdAt: Date;
}

/** Images waiting to be read: the queue of the batch indexing. */
@injectable()
export class IndexTaskRepository {
  /** Tasks that can still be tried. */
  async countPending(): Promise<number> {
    const [row] = await FORGE_SQL_ORM.select({ count: sql<number>`count(*)` })
      .from(indexTask)
      .where(lt(indexTask.attempts, MAX_ATTEMPTS));
    return Number(row?.count ?? 0);
  }

  /** Tasks given up after MAX_ATTEMPTS attempts. */
  async countFailed(): Promise<number> {
    const [row] = await FORGE_SQL_ORM.select({ count: sql<number>`count(*)` })
      .from(indexTask)
      .where(gte(indexTask.attempts, MAX_ATTEMPTS));
    return Number(row?.count ?? 0);
  }

  /** INSERT IGNORE: the unique attachment id keeps a task (or a failed one) from being added twice. */
  async insertIgnore(rows: IndexTaskRow[]): Promise<void> {
    await FORGE_SQL_ORM.insert(indexTask).ignore().values(rows);
  }

  /** The next tasks, newest images first. */
  async nextBatch(limit: number): Promise<IndexTaskRow[]> {
    return FORGE_SQL_ORM.select({
      attachmentId: indexTask.attachmentId,
      issueKey: indexTask.issueKey,
      filename: indexTask.filename,
      createdAt: indexTask.createdAt,
    })
      .from(indexTask)
      .where(lt(indexTask.attempts, MAX_ATTEMPTS))
      .orderBy(desc(indexTask.createdAt), asc(indexTask.attachmentId))
      .limit(formatLimitOffset(limit));
  }

  async deleteByAttachmentIds(attachmentIds: string[]): Promise<void> {
    if (attachmentIds.length === 0) return;
    await FORGE_SQL_ORM.delete(indexTask).where(inArray(indexTask.attachmentId, attachmentIds));
  }

  async incrementAttempts(attachmentIds: string[]): Promise<void> {
    if (attachmentIds.length === 0) return;
    await FORGE_SQL_ORM.update(indexTask)
      .set({ attempts: sql`${indexTask.attempts} + 1` })
      .where(inArray(indexTask.attachmentId, attachmentIds));
  }
}
