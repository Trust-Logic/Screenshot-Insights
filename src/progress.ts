// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import { publishGlobal, signRealtimeToken } from "@forge/realtime";
import { kvs } from "@forge/kvs";
import { gte, lt, sql } from "drizzle-orm";
import { forgeSQL } from "./db";
import { imageIndex, indexTask } from "./entities";
import { getWindowCutoff } from "./settings";

/** A task that failed this many times is not retried (the row stays, so it is not re-added). */
export const MAX_ATTEMPTS = 3;
/** KVS key of the heartbeat of the running batch chain (a timestamp). */
export const CHAIN_KEY = "index_batch_chain";
/** A batch chain that has not reported for this long is considered dead. */
export const CHAIN_STALE_MS = 10 * 60 * 1000;

/**
 * Realtime channel of the admin page. It is a *signed* channel: nobody can subscribe without a
 * token, and tokens are only issued to Jira administrators (`getRealtimeToken` in index.ts). The
 * events hold counts only, never issue keys, file names or text.
 */
const PROGRESS_CHANNEL = "index-progress";

export type ProgressStatus = "scanning" | "indexing" | "idle";

export interface Progress {
  /** Screenshots of the look-back window that are in the index. */
  indexed: number;
  /** Tasks (`index_task`) waiting for indexing. */
  pending: number;
  /** Tasks given up after MAX_ATTEMPTS failed attempts. */
  failed: number;
  status: ProgressStatus;
  /** ISO time of this snapshot. */
  at: string;
}

const count = async (query: Promise<{ count: number }[]>): Promise<number> =>
  Number((await query)[0]?.count ?? 0);

/** The progress, read from the tables (the same snapshot is sent in every event). */
export async function getProgress(status?: ProgressStatus): Promise<Progress> {
  const since = await getWindowCutoff();
  const [indexed, pending, failed, last] = await Promise.all([
    count(
      forgeSQL
        .select({ count: sql<number>`count(*)` })
        .from(imageIndex)
        .where(gte(imageIndex.createdAt, since)),
    ),
    count(
      forgeSQL
        .select({ count: sql<number>`count(*)` })
        .from(indexTask)
        .where(lt(indexTask.attempts, MAX_ATTEMPTS)),
    ),
    count(
      forgeSQL
        .select({ count: sql<number>`count(*)` })
        .from(indexTask)
        .where(gte(indexTask.attempts, MAX_ATTEMPTS)),
    ),
    kvs.get<number>(CHAIN_KEY),
  ]);
  const running = Number.isFinite(Number(last)) && Date.now() - Number(last) < CHAIN_STALE_MS;
  return {
    indexed,
    pending,
    failed,
    status: status ?? (running || pending > 0 ? "indexing" : "idle"),
    at: new Date().toISOString(),
  };
}

/** Sends the current progress to the admin page. Never throws: progress must not stop indexing. */
export async function publishProgress(status?: ProgressStatus): Promise<void> {
  try {
    const progress = await getProgress(status);
    const { token } = await signRealtimeToken(PROGRESS_CHANNEL, { scope: "job" }, ["publish"]);
    const result = await publishGlobal(PROGRESS_CHANNEL, { ...progress }, token ? { token } : {});
    if (result.errors) console.warn("Could not publish the progress:", result.errors);
  } catch (e) {
    console.warn("Could not publish the progress:", e);
  }
}

/** A short-lived token that lets one admin subscribe to the channel (subscribe only). */
export async function signSubscribeToken(): Promise<{
  channel: string;
  token: string;
  expiresAt: string | number;
}> {
  const { token, expiresAt, errors } = await signRealtimeToken(
    PROGRESS_CHANNEL,
    { scope: "admin" },
    ["subscribe"],
  );
  if (!token) {
    throw new Error(`Could not create a realtime token: ${JSON.stringify(errors ?? [])}`);
  }
  return { channel: PROGRESS_CHANNEL, token, expiresAt };
}
