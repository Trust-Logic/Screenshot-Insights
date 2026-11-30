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

/** `stalled`: tasks are waiting but no batch has reported for a while (it stopped or failed). */
export type ProgressStatus = "scanning" | "indexing" | "idle" | "stalled";

/** Which background job failed: the scan that finds screenshots, or a batch that indexes them. */
export type JobName = "scan" | "batch";

interface LastError {
  job: JobName;
  /** ISO time of the failure. */
  at: string;
  message: string;
}

const errorKey = (job: JobName) => `index_last_error_${job}`;
const MAX_MESSAGE_CHARS = 600;

export interface Progress {
  /** Screenshots of the look-back window that are in the index. */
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

/** The newest stored failure of the scan and of the batches. */
async function readLastError(): Promise<LastError | null> {
  const [scan, batch] = await Promise.all([
    kvs.get<unknown>(errorKey("scan")),
    kvs.get<unknown>(errorKey("batch")),
  ]);
  const errors = [scan, batch].filter(isLastError);
  errors.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return errors[0] ?? null;
}

type ForgeSqlError = Error & {
  code?: string;
  query?: string;
  cause?: Error & { code?: string; context?: { debug?: unknown } };
};

/** The message shown on the admin page for any failure of an SQL query: never the SQL itself. */
const SQL_FAILED_MESSAGE = "An SQL query failed";

/** A failed Forge SQL / Drizzle query (they carry the query, or an SQL error code). */
const isSqlError = (error: unknown): boolean => {
  const e = error as ForgeSqlError;
  return (
    typeof e?.query === "string" ||
    /^Failed query:/i.test(String(e?.message ?? "")) ||
    String(e?.code ?? "").startsWith("SQL_") ||
    String(e?.cause?.code ?? "").startsWith("SQL_")
  );
};

/**
 * `message` is for the admin page: the reason, but for a failed SQL query only that it failed
 * (the query and the database's answer stay out of the page). `details` is for the log and has
 * everything, including what Forge SQL hides: its errors say only "Unknown SQL execution error"
 * and keep the real reason in `cause.context.debug`, which a plain log prints as `[Object]`.
 */
export function describeError(error: unknown): { message: string; details: string } {
  const e = error as ForgeSqlError;
  const reason = e?.cause ?? e;
  const base = reason instanceof Error ? reason.message : String(error);
  const code = reason?.code ? `${reason.code}: ` : "";
  const debug = e?.cause?.context?.debug;
  const debugText = debug === undefined ? "" : ` (${JSON.stringify(debug)})`;
  const full = `${code}${base}${debugText}`;
  const query = typeof e?.query === "string" ? `\nquery: ${e.query}` : "";
  return {
    message: isSqlError(error) ? SQL_FAILED_MESSAGE : full.slice(0, MAX_MESSAGE_CHARS),
    details: `${full.slice(0, MAX_MESSAGE_CHARS)}${query}`,
  };
}

const count = async (query: Promise<{ count: number }[]>): Promise<number> =>
  Number((await query)[0]?.count ?? 0);

/** The progress, read from the tables (the same snapshot is sent in every event). */
export async function getProgress(status?: ProgressStatus): Promise<Progress> {
  const since = await getWindowCutoff();
  const [indexed, pending, failed, last, lastError] = await Promise.all([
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
    readLastError(),
  ]);
  const running = Number.isFinite(Number(last)) && Date.now() - Number(last) < CHAIN_STALE_MS;
  return {
    indexed,
    pending,
    failed,
    status: status ?? (running ? "indexing" : pending > 0 ? "stalled" : "idle"),
    lastError,
    at: new Date().toISOString(),
  };
}

/**
 * Whether Forge gave this invocation a realtime context token. Resolvers get one; a queue consumer
 * or a scheduled trigger may not, and publishing without it may be accepted but not delivered.
 */
const hasContextToken = (): boolean => {
  try {
    const runtime = (globalThis as { __forge_runtime__?: { realtime?: { contextToken?: string } } })
      .__forge_runtime__;
    return Boolean(runtime?.realtime?.contextToken);
  } catch {
    return false;
  }
};

/** Sends the current progress to the admin page. Never throws: progress must not stop indexing. */
export async function publishProgress(status?: ProgressStatus): Promise<void> {
  try {
    const progress = await getProgress(status);
    const signed = await signRealtimeToken(PROGRESS_CHANNEL, { scope: "job" }, ["publish"]);
    // the errors are printed as JSON: a log shows nested objects as [Object]
    if (!signed.token) {
      console.warn("Could not sign the publish token:", JSON.stringify(signed.errors ?? []));
    }
    const result = await publishGlobal(
      PROGRESS_CHANNEL,
      { ...progress },
      signed.token ? { token: signed.token } : {},
    );
    const context = `context token: ${hasContextToken() ? "yes" : "no"}`;
    if (result.errors) {
      console.warn("Could not publish the progress:", JSON.stringify(result.errors), context);
    } else if (!result.eventId) {
      // accepted, but Forge made no event out of it: nobody will receive it
      console.warn(
        `The progress was accepted without an event id, so it was probably not delivered (${progress.status}, ${context}, timestamp ${result.eventTimestamp ?? "none"})`,
      );
    } else {
      console.log(
        `Published the progress (${progress.status}, event ${result.eventId}, ${context})`,
      );
    }
  } catch (e) {
    console.warn("Could not publish the progress:", e);
  }
}

/**
 * Remembers that a background job failed, so the admin page can show it, and tells the page at
 * once. A failed batch also ends the chain's heartbeat: nothing is running any more. Never throws.
 */
export async function recordError(job: JobName, error: unknown): Promise<void> {
  const { message, details } = describeError(error);
  console.error(`The ${job} failed: ${details}`);
  try {
    await kvs.set(errorKey(job), { job, at: new Date().toISOString(), message });
    if (job === "batch") await kvs.delete(CHAIN_KEY);
  } catch (e) {
    console.warn("Could not store the error:", e);
  }
  await publishProgress();
}

/** A job finished without failing: its earlier error is no longer true. Never throws. */
export async function clearError(job: JobName): Promise<void> {
  try {
    await kvs.delete(errorKey(job));
  } catch (e) {
    console.warn("Could not clear the error:", e);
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
