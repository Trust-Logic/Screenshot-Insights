// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { Queue } from "@forge/events";
import { inject, injectable } from "inversify";
import { CHAIN_STALE_MS, FORGE_INJECTION_TOKENS, Queues } from "../constants";
import { readableAttachments } from "../core/utils";
import { ImageIndexRepository, IndexTaskRepository } from "../database";
import { JiraAttachment, JiraService } from "../jira";
import { ProgressStorage } from "../storage";
import type { IndexerService } from "./IndexerService";
import type { ProgressService } from "./ProgressService";
import type { RelatedService } from "./RelatedService";
import type { SettingsService } from "./SettingsService";

// Hourly scan -> discover queue (finds the images that are not indexed and marks them as tasks)
// -> index-batch queue (indexes BATCH_SIZE tasks, then queues the next batch after a pause).

/** Images indexed per batch. */
const BATCH_SIZE = 10;
/** Pause before the next batch is taken. */
const BATCH_DELAY_SECONDS = 30;
/** Pages of 100 issues scanned per discover run; the next run continues from the page token. */
const PAGES_PER_RUN = 10;
/** Stop starting new work when a function run has used this much of its 300 s. */
const TIME_BUDGET_MS = 240_000;
const INSERT_CHUNK = 100;

const chunks = <T>(items: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

@injectable()
export class SyncService {
  constructor(
    @inject(FORGE_INJECTION_TOKENS.JiraService) private readonly jira: JiraService,
    @inject(FORGE_INJECTION_TOKENS.IndexerService) private readonly indexer: IndexerService,
    @inject(FORGE_INJECTION_TOKENS.RelatedService) private readonly related: RelatedService,
    @inject(FORGE_INJECTION_TOKENS.ImageIndexRepository)
    private readonly images: ImageIndexRepository,
    @inject(FORGE_INJECTION_TOKENS.IndexTaskRepository)
    private readonly tasks: IndexTaskRepository,
    @inject(FORGE_INJECTION_TOKENS.ProgressService) private readonly progress: ProgressService,
    @inject(FORGE_INJECTION_TOKENS.ProgressStorage) private readonly storage: ProgressStorage,
    @inject(FORGE_INJECTION_TOKENS.SettingsService) private readonly settings: SettingsService,
  ) {}

  /** Puts one issue on the index queue (an issue event, or the "scan this issue" button). */
  async enqueueIssue(issueKey: string): Promise<void> {
    await new Queue({ key: Queues.INDEX }).push({ body: { issueKey } });
  }

  /** The hourly trigger: only starts a scan. */
  async startDiscovery(): Promise<void> {
    await new Queue({ key: Queues.DISCOVER }).push({ body: {} });
  }

  /**
   * Scans the issues of the window, marks every image that is not indexed as an `index_task`, and
   * starts the batch indexing. Continues itself through the queue when a run is not enough.
   */
  async discover(pageToken?: string): Promise<void> {
    try {
      await this.runDiscover(pageToken);
    } catch (e) {
      // the admin page shows it; rethrown so that Forge marks the run as failed
      try {
        await this.storage.clearScan();
      } catch {
        // the scan mark goes stale on its own
      }
      await this.progress.recordError("scan", e);
      throw e;
    }
  }

  /**
   * Indexes the next BATCH_SIZE tasks (newest images first) and, while tasks are left, queues
   * the next batch after BATCH_DELAY_SECONDS.
   */
  async indexBatch(): Promise<void> {
    try {
      await this.runBatch();
    } catch (e) {
      await this.progress.recordError("batch", e);
      throw e;
    }
  }

  /** Attachments of the page that are not indexed yet. */
  private async unindexed(attachments: { issueKey: string; file: JiraAttachment }[]) {
    const known = await this.images.existingIds(attachments.map((a) => a.file.id));
    return attachments.filter((a) => !known.has(a.file.id));
  }

  private async runDiscover(pageToken?: string): Promise<void> {
    const started = Date.now();
    await this.storage.markScan();
    await this.progress.publishProgress();
    const since = await this.settings.getWindowCutoff();
    let token = pageToken;
    let marked = 0;
    for (let page = 0; page < PAGES_PER_RUN && Date.now() - started < TIME_BUDGET_MS; page++) {
      const result = await this.jira.searchIssuesWithAttachments(since, token);
      const images = result.issues.flatMap((issue) =>
        readableAttachments(issue.attachments, since).map((file) => ({
          issueKey: issue.key,
          file,
        })),
      );
      const fresh = await this.unindexed(images);
      for (const part of chunks(fresh, INSERT_CHUNK)) {
        await this.tasks.insertIgnore(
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
      await new Queue({ key: Queues.DISCOVER }).push({ body: { pageToken: token } });
    }
    await this.startBatches();
    await this.progress.clearError("scan");
    // a scan that goes on in the next run keeps its mark
    if (!token) await this.storage.clearScan();
    await this.progress.publishProgress();
  }

  /** Starts the batch chain unless one is already running (it reports to KVS after every batch). */
  private async startBatches(): Promise<void> {
    if ((await this.tasks.countPending()) === 0) return;
    const last = Number(await this.storage.getChainStamp());
    if (Number.isFinite(last) && Date.now() - last < CHAIN_STALE_MS) return;
    await this.storage.markChain();
    await this.pushBatch(0);
  }

  // concurrency: at most one batch runs at a time, even if two chains ever exist
  private pushBatch(delayInSeconds: number) {
    return new Queue({ key: Queues.INDEX_BATCH }).push({
      body: {},
      delayInSeconds,
      concurrency: { key: "index-batch", limit: 1 },
    });
  }

  private async runBatch(): Promise<void> {
    await this.storage.markChain();
    const tasks = await this.tasks.nextBatch(BATCH_SIZE);

    // An image of a new or changed issue is indexed at once by the issue event, so it may be in
    // the index already: drop its task without reading it again.
    const indexed = await this.images.existingIds(tasks.map((t) => t.attachmentId));
    if (indexed.size > 0) await this.tasks.deleteByAttachmentIds([...indexed]);
    const todo = tasks.filter((t) => !indexed.has(t.attachmentId));

    if (todo.length > 0) {
      const { done, failed } = await this.indexer.indexFiles(
        todo.map((t) => ({
          attachmentId: t.attachmentId,
          issueKey: t.issueKey,
          filename: t.filename,
          created: t.createdAt,
        })),
        Date.now() + TIME_BUDGET_MS,
      );
      await this.tasks.deleteByAttachmentIds(done);
      await this.tasks.incrementAttempts(failed);
      console.log(`Indexed ${done.length}, failed ${failed.length} of ${todo.length} task(s)`);
      // the panels of these issues and of the issues that have a match among the new images
      if (done.length > 0) await this.related.notifyIssuePanels(done);
    }
    if (indexed.size > 0) console.log(`${indexed.size} task(s) were already indexed`);

    await this.progress.clearError("batch");
    if ((await this.tasks.countPending()) > 0) {
      await this.pushBatch(BATCH_DELAY_SECONDS);
    } else {
      await this.storage.clearChain();
    }
    await this.progress.publishProgress();
  }
}
