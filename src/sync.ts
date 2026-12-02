// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { Queue } from "@forge/events";
import { kvs } from "@forge/kvs";
import { asc, desc, inArray, lt, sql } from "drizzle-orm";
import { formatLimitOffset } from "forge-sql-orm";
import { forgeSQL } from "./db";
import { imageIndex, indexTask } from "./entities";
import { indexFiles } from "./indexer";
import { notifyIssuePanels } from "./related";
import {
  JiraAttachment,
  MAX_ATTACHMENT_BYTES,
  documentAttachments,
  searchIssuesWithAttachments,
} from "./jira";
import {
  CHAIN_KEY,
  CHAIN_STALE_MS,
  clearError,
  MAX_ATTEMPTS,
  publishProgress,
  recordError,
  SCAN_KEY,
} from "./progress";
import { createdSince, getWindowCutoff } from "./settings";

// Hourly scan -> discover queue (finds the images that are not indexed and marks them as tasks)
// -> index-batch queue (indexes BATCH_SIZE tasks, then queues the next batch after a pause).
const DISCOVER_QUEUE = "discover-queue";
const INDEX_BATCH_QUEUE = "index-batch-queue";

/** Images indexed per batch. */
const BATCH_SIZE = 10;
/** Pause before the next batch is taken. */
const BATCH_DELAY_SECONDS = 30;
/** Pages of 100 issues scanned per discover run; the next run continues from the page token. */
const PAGES_PER_RUN = 10;
/** Stop starting new work when a function run has used this much of its 300 s. */
const TIME_BUDGET_MS = 240_000;
const IN_CHUNK = 500;
const INSERT_CHUNK = 100;

const discoverQueue = () => new Queue({ key: DISCOVER_QUEUE });
const batchQueue = () => new Queue({ key: INDEX_BATCH_QUEUE });

const chunks = <T>(items: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

/** The hourly trigger: only starts a scan. */
export async function startDiscovery(): Promise<void> {
  await discoverQueue().push({ body: {} });
}

const pendingCount = async (): Promise<number> => {
  const [{ count }] = await forgeSQL
    .select({ count: sql<number>`count(*)` })
    .from(indexTask)
    .where(lt(indexTask.attempts, MAX_ATTEMPTS));
  return Number(count);
};

/** Attachments (PNG, JPEG or PDF, small enough, inside the window) of the page that are not indexed yet. */
async function unindexed(attachments: { issueKey: string; file: JiraAttachment }[]) {
  const known = new Set<string>();
  for (const part of chunks(attachments, IN_CHUNK)) {
    const rows = await forgeSQL
      .select({ attachmentId: imageIndex.attachmentId })
      .from(imageIndex)
      .where(
        inArray(
          imageIndex.attachmentId,
          part.map((a) => a.file.id),
        ),
      );
    for (const row of rows) known.add(row.attachmentId);
  }
  return attachments.filter((a) => !known.has(a.file.id));
}

/**
 * Scans the issues of the window, marks every image that is not indexed as an `index_task`, and
 * starts the batch indexing. Continues itself through the queue when a run is not enough.
 */
export async function discover(pageToken?: string): Promise<void> {
  try {
    await runDiscover(pageToken);
  } catch (e) {
    // the admin page shows it; rethrown so that Forge marks the run as failed
    try {
      await kvs.delete(SCAN_KEY);
    } catch {
      // the scan mark goes stale on its own
    }
    await recordError("scan", e);
    throw e;
  }
}

async function runDiscover(pageToken?: string): Promise<void> {
  const started = Date.now();
  await kvs.set(SCAN_KEY, Date.now());
  await publishProgress();
  const since = await getWindowCutoff();
  let token = pageToken;
  let marked = 0;
  for (let page = 0; page < PAGES_PER_RUN && Date.now() - started < TIME_BUDGET_MS; page++) {
    const result = await searchIssuesWithAttachments(since, token);
    const images = result.issues.flatMap((issue) =>
      createdSince(
        documentAttachments(issue.attachments).filter((a) => a.size <= MAX_ATTACHMENT_BYTES),
        since,
      ).map((file) => ({ issueKey: issue.key, file })),
    );
    const fresh = await unindexed(images);
    for (const part of chunks(fresh, INSERT_CHUNK)) {
      // INSERT IGNORE: the unique attachment id keeps a task (or a failed one) from being added twice
      await forgeSQL
        .insert(indexTask)
        .ignore()
        .values(
          part.map(({ issueKey, file }) => ({
            attachmentId: file.id,
            issueKey,
            filename: file.filename.slice(0, 255),
            createdAt: new Date(file.created),
          })),
        );
    }
    marked += fresh.length;
    token = result.nextPageToken;
    if (!token) break;
  }
  console.log(`Marked ${marked} image(s) for indexing${token ? ", scan continues" : ""}`);
  if (token) {
    await discoverQueue().push({ body: { pageToken: token } });
  }
  await startBatches();
  await clearError("scan");
  // a scan that goes on in the next run keeps its mark
  if (!token) await kvs.delete(SCAN_KEY);
  await publishProgress();
}

/** Starts the batch chain unless one is already running (it reports to KVS after every batch). */
async function startBatches(): Promise<void> {
  if ((await pendingCount()) === 0) return;
  const last = Number(await kvs.get<number>(CHAIN_KEY));
  if (Number.isFinite(last) && Date.now() - last < CHAIN_STALE_MS) return;
  await kvs.set(CHAIN_KEY, Date.now());
  await pushBatch(0);
}

// concurrency: at most one batch runs at a time, even if two chains ever exist
const pushBatch = (delayInSeconds: number) =>
  batchQueue().push({
    body: {},
    delayInSeconds,
    concurrency: { key: "index-batch", limit: 1 },
  });

/** The attachments of the list that are in the index. */
async function alreadyIndexed(attachmentIds: string[]): Promise<Set<string>> {
  if (attachmentIds.length === 0) return new Set();
  const rows = await forgeSQL
    .select({ attachmentId: imageIndex.attachmentId })
    .from(imageIndex)
    .where(inArray(imageIndex.attachmentId, attachmentIds));
  return new Set(rows.map((row) => row.attachmentId));
}

/**
 * Indexes the next BATCH_SIZE tasks (newest images first) and, while tasks are left, queues
 * the next batch after BATCH_DELAY_SECONDS.
 */
export async function indexBatch(): Promise<void> {
  try {
    await runBatch();
  } catch (e) {
    await recordError("batch", e);
    throw e;
  }
}

async function runBatch(): Promise<void> {
  await kvs.set(CHAIN_KEY, Date.now());
  const tasks = await forgeSQL
    .select({
      attachmentId: indexTask.attachmentId,
      issueKey: indexTask.issueKey,
      filename: indexTask.filename,
      createdAt: indexTask.createdAt,
    })
    .from(indexTask)
    .where(lt(indexTask.attempts, MAX_ATTEMPTS))
    .orderBy(desc(indexTask.createdAt), asc(indexTask.attachmentId))
    .limit(formatLimitOffset(BATCH_SIZE));

  // An image of a new or changed issue is indexed at once by the issue event, so it may be in
  // the index already: drop its task without reading it again.
  const indexed = await alreadyIndexed(tasks.map((t) => t.attachmentId));
  if (indexed.size > 0) {
    await forgeSQL.delete(indexTask).where(inArray(indexTask.attachmentId, [...indexed]));
  }
  const todo = tasks.filter((t) => !indexed.has(t.attachmentId));

  if (todo.length > 0) {
    const { done, failed } = await indexFiles(
      todo.map((t) => ({
        attachmentId: t.attachmentId,
        issueKey: t.issueKey,
        filename: t.filename,
        created: t.createdAt,
      })),
      Date.now() + TIME_BUDGET_MS,
    );
    if (done.length > 0) {
      await forgeSQL.delete(indexTask).where(inArray(indexTask.attachmentId, done));
    }
    if (failed.length > 0) {
      await forgeSQL
        .update(indexTask)
        .set({ attempts: sql`${indexTask.attempts} + 1` })
        .where(inArray(indexTask.attachmentId, failed));
    }
    console.log(`Indexed ${done.length}, failed ${failed.length} of ${todo.length} task(s)`);
    // the panels of these issues and of the issues that have a match among the new images
    if (done.length > 0) await notifyIssuePanels(done);
  }
  if (indexed.size > 0) console.log(`${indexed.size} task(s) were already indexed`);

  await clearError("batch");
  if ((await pendingCount()) > 0) {
    await pushBatch(BATCH_DELAY_SECONDS);
    await publishProgress();
  } else {
    await kvs.delete(CHAIN_KEY);
    await publishProgress();
  }
}
