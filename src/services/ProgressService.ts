// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { publishGlobal, signRealtimeToken } from "@forge/realtime";
import { inject, injectable } from "inversify";
import { CHAIN_STALE_MS, FORGE_INJECTION_TOKENS } from "../constants";
import { describeError } from "../core/utils/errorUtils";
import { ImageIndexRepository, IndexTaskRepository } from "../database";
import { JobName, LastError, ProgressStorage } from "../storage";
import { SettingsService } from "./SettingsService";

/**
 * Realtime channel of the admin page. The event is only `{ type: "admin" }`: a signal that the
 * state changed, with no data in it. The page answers it by asking the `getProgress` resolver,
 * which is for Jira administrators only.
 *
 * The channel is signed, and Forge delivers an event only to a subscription whose token has
 * exactly the same claims as the token the event was published with (a mismatch means "no
 * subscribers", an event id of null). So both tokens are made from the one constant below.
 */
const PROGRESS_CHANNEL = "index-progress";
const CHANNEL_CLAIMS = { scope: "admin" };

/** `stalled`: tasks are waiting but no batch has reported for a while (it stopped or failed). */
type ProgressStatus = "scanning" | "indexing" | "idle" | "stalled";

export interface Progress {
  /** Images of the look-back window that are in the index. */
  indexed: number;
  /** Tasks (`index_task`) waiting for indexing. */
  pending: number;
  /** Tasks given up after MAX_ATTEMPTS failed attempts. */
  failed: number;
  status: ProgressStatus;
  /** The latest failure of a background job that has not been followed by a success, if any. */
  lastError: LastError | null;
  /** ISO time of this snapshot. */
  at: string;
}

const isLastError = (value: unknown): value is LastError =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as LastError).message === "string" &&
  typeof (value as LastError).at === "string";

@injectable()
export class ProgressService {
  constructor(
    @inject(FORGE_INJECTION_TOKENS.ImageIndexRepository)
    private readonly images: ImageIndexRepository,
    @inject(FORGE_INJECTION_TOKENS.IndexTaskRepository)
    private readonly tasks: IndexTaskRepository,
    @inject(FORGE_INJECTION_TOKENS.ProgressStorage)
    private readonly storage: ProgressStorage,
    @inject(FORGE_INJECTION_TOKENS.SettingsService)
    private readonly settings: SettingsService,
  ) {}

  /** The newest stored failure of the scan and of the batches. */
  private async readLastError(): Promise<LastError | null> {
    const [scan, batch] = await Promise.all([
      this.storage.getError("scan"),
      this.storage.getError("batch"),
    ]);
    const errors = [scan, batch].filter(isLastError);
    errors.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return errors[0] ?? null;
  }

  /** The progress, read from the tables (the same snapshot is sent in every event). */
  async getProgress(): Promise<Progress> {
    const since = await this.settings.getWindowCutoff();
    const [indexed, pending, failed, last, scan, lastError] = await Promise.all([
      this.images.countSince(since),
      this.tasks.countPending(),
      this.tasks.countFailed(),
      this.storage.getChainStamp(),
      this.storage.getScanStamp(),
      this.readLastError(),
    ]);
    const fresh = (stamp: unknown) =>
      Number.isFinite(Number(stamp)) && Date.now() - Number(stamp) < CHAIN_STALE_MS;
    const running = fresh(last);
    return {
      indexed,
      pending,
      failed,
      status: fresh(scan) ? "scanning" : running ? "indexing" : pending > 0 ? "stalled" : "idle",
      lastError,
      at: new Date().toISOString(),
    };
  }

  /**
   * Tells the admin page that the state changed (it then reads it with `getProgress`). Never
   * throws: progress must not stop indexing.
   */
  async publishProgress(): Promise<void> {
    try {
      const signed = await signRealtimeToken(PROGRESS_CHANNEL, CHANNEL_CLAIMS, ["publish"]);
      if (!signed.token) {
        // without the token the event would go to nobody: the channel is signed
        console.warn("Could not sign the publish token:", JSON.stringify(signed.errors ?? []));
        return;
      }
      const result = await publishGlobal(
        PROGRESS_CHANNEL,
        { type: "admin" },
        { token: signed.token },
      );
      // the errors are printed as JSON: a log shows nested objects as [Object]
      if (result.errors) {
        console.warn("Could not notify the admin page:", JSON.stringify(result.errors));
      } else if (!result.eventId) {
        // per the Forge docs the event id is null when no subscriber is connected: normal while
        // the admin page is closed, it is not a failure
        console.log("Notified the admin page: nobody was listening");
      } else {
        console.log(`Notified the admin page (event ${result.eventId})`);
      }
    } catch (e) {
      console.warn("Could not notify the admin page:", e);
    }
  }

  /**
   * Remembers that a background job failed, so the admin page can show it, and tells the page at
   * once. A failed batch also ends the chain's heartbeat: nothing is running any more. Never throws.
   */
  async recordError(job: JobName, error: unknown): Promise<void> {
    const { message, details } = describeError(error);
    console.error(`The ${job} failed: ${details}`);
    try {
      await this.storage.setError({ job, at: new Date().toISOString(), message });
      if (job === "batch") await this.storage.clearChain();
    } catch (e) {
      console.warn("Could not store the error:", e);
    }
    await this.publishProgress();
  }

  /** A job finished without failing: its earlier error is no longer true. Never throws. */
  async clearError(job: JobName): Promise<void> {
    try {
      await this.storage.clearError(job);
    } catch (e) {
      console.warn("Could not clear the error:", e);
    }
  }

  /** A short-lived token that lets one administrator subscribe to the channel (subscribe only). */
  async signSubscribeToken(): Promise<{
    channel: string;
    token: string;
    expiresAt: string | number;
  }> {
    const { token, expiresAt, errors } = await signRealtimeToken(PROGRESS_CHANNEL, CHANNEL_CLAIMS, [
      "subscribe",
    ]);
    if (!token) {
      throw new Error(`Could not create a realtime token: ${JSON.stringify(errors ?? [])}`);
    }
    return { channel: PROGRESS_CHANNEL, token, expiresAt };
  }
}
