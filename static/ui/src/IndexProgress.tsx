// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import React, { useCallback, useEffect, useState } from "react";
import { realtime } from "@forge/bridge";
import Heading from "@atlaskit/heading";
import Lozenge from "@atlaskit/lozenge";
import Button from "@atlaskit/button/new";
import ProgressBar from "@atlaskit/progress-bar";
import { Inline, Stack } from "@atlaskit/primitives/compiled";
import { call } from "./api";
import { Muted, Note } from "./ui";

interface LastError {
  job: "scan" | "batch";
  at: string;
  message: string;
}

interface Progress {
  indexed: number;
  pending: number;
  failed: number;
  status: "scanning" | "indexing" | "idle" | "stalled";
  /** The latest failure of a background job, until a later run succeeds. */
  lastError?: LastError | null;
  at: string;
}

const REFRESH_BEFORE_EXPIRY_MS = 60_000;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface RealtimeToken {
  channel: string;
  token: string;
  expiresAt: string | number;
}

/** Token expiry as epoch milliseconds (accepts seconds, milliseconds or an ISO string). */
const expiryMs = (expiresAt: string | number): number => {
  const value = typeof expiresAt === "number" ? expiresAt : Date.parse(expiresAt);
  if (!Number.isFinite(value)) return Date.now() + 10 * 60_000;
  return value < 1e12 ? value * 1000 : value;
};

/** Sent by Forge when the subscription is ready: a plain string, not an event of ours. */
const SUBSCRIPTION_STARTED = "SUBSCRIPTION_STARTED";

/** Whether the payload is our "admin" event (an object, or the same as JSON text). */
const isAdminEvent = (payload: unknown): boolean => {
  let data = payload;
  if (typeof payload === "string") {
    try {
      data = JSON.parse(payload);
    } catch {
      return false;
    }
  }
  return typeof data === "object" && data !== null && (data as { type?: unknown }).type === "admin";
};

const STATUS: Record<
  Progress["status"],
  { label: string; appearance: "inprogress" | "success" | "removed" }
> = {
  scanning: { label: "Scanning issues", appearance: "inprogress" },
  indexing: { label: "Indexing", appearance: "inprogress" },
  idle: { label: "Up to date", appearance: "success" },
  stalled: { label: "Stalled", appearance: "removed" },
};

const JOB: Record<LastError["job"], string> = { scan: "The scan", batch: "An indexing batch" };

const when = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
};

/** A snapshot replaces the shown one unless it is older (a slow request must not undo a newer one). */
const isNewer = (next: Progress, current: Progress): boolean => {
  const a = Date.parse(next.at);
  const b = Date.parse(current.at);
  return Number.isNaN(a) || Number.isNaN(b) || a >= b;
};

/** Progress of the catch-up job: the first snapshot from the tables, then live realtime events. */
export const IndexProgress = () => {
  const [progress, setProgress] = useState<Progress>();
  const [live, setLive] = useState(false);
  const [received, setReceived] = useState(false);
  const [error, setError] = useState<string>();
  const [starting, setStarting] = useState(false);
  const [started, setStarted] = useState(false);
  const [startError, setStartError] = useState<string>();

  const show = useCallback(
    (next: Progress) =>
      setProgress((current) => (!current || isNewer(next, current) ? next : current)),
    [],
  );

  // first snapshot, straight from index_task / image_index
  useEffect(() => {
    call<Progress>("getProgress")
      .then(show)
      .catch((e) => setError(message(e)));
  }, [show]);

  // One place that asks for the state; the admin event uses it (the first load asks directly).
  const refresh = useCallback(() => {
    call<Progress>("getProgress")
      .then(show)
      .catch(() => undefined);
  }, [show]);

  // The realtime event carries no data: it says "the state changed", and the page then asks the
  // getProgress resolver. The channel is signed: the token comes from an administrators-only
  // resolver and is renewed before it expires.
  useEffect(() => {
    let cancelled = false;
    let subscription: { unsubscribe: () => Promise<void> } | undefined;
    let renewTimer: ReturnType<typeof setTimeout> | undefined;

    const connect = async () => {
      try {
        const { channel, token, expiresAt } = await call<RealtimeToken>("getRealtimeToken");
        if (cancelled) return;
        const next = await realtime.subscribeGlobal<Record<string, unknown>>(
          channel,
          (payload, subscriptionError) => {
            if (subscriptionError) {
              console.error("The progress subscription failed:", subscriptionError);
              setLive(false);
              return;
            }
            if (payload === SUBSCRIPTION_STARTED) {
              setLive(true);
            } else if (isAdminEvent(payload)) {
              setLive(true);
              setReceived(true);
              refresh();
            }
          },
          { token },
        );
        if (cancelled) {
          void next.unsubscribe();
          return;
        }
        subscription = next;
        setLive(true);
        const wait = Math.max(30_000, expiryMs(expiresAt) - Date.now() - REFRESH_BEFORE_EXPIRY_MS);
        renewTimer = setTimeout(async () => {
          await subscription?.unsubscribe();
          subscription = undefined;
          if (!cancelled) void connect();
        }, wait);
      } catch (e) {
        console.error(e);
        setLive(false);
      }
    };
    // oxlint-disable-next-line react/set-state-in-effect
    void connect();
    return () => {
      cancelled = true;
      if (renewTimer) clearTimeout(renewTimer);
      void subscription?.unsubscribe();
    };
  }, [refresh]);

  // does not wait for the hourly scan: starts the same scan now, the progress then arrives live
  const startNow = async () => {
    setStarting(true);
    setStarted(false);
    setStartError(undefined);
    try {
      await call("startIndexing");
      setStarted(true);
    } catch (e) {
      setStartError(message(e));
    } finally {
      setStarting(false);
    }
  };

  if (error) {
    return (
      <Note tone="error" title="Could not load the indexing progress">
        {error}
      </Note>
    );
  }
  if (!progress) return <Note loading title="Loading the indexing progress…" />;

  const total = progress.indexed + progress.pending + progress.failed;
  const done = total === 0 ? 1 : (progress.indexed + progress.failed) / total;
  const status = STATUS[progress.status];
  // "Live" once an event has really arrived; "Connected" is a subscription that has not delivered
  // anything yet. There is no polling: the state is only read at first and on an event.
  const connection = live ? (received ? "Live" : "Connected") : "Not connected";
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center">
        <Heading size="small">Indexing progress</Heading>
        <Lozenge appearance={status.appearance}>{status.label}</Lozenge>
        <Lozenge appearance={live && received ? "success" : "default"}>{connection}</Lozenge>
      </Inline>
      {progress.lastError && (
        <Note tone="error" title="Last error">
          {JOB[progress.lastError.job]} failed on {when(progress.lastError.at)}:{" "}
          {progress.lastError.message}
        </Note>
      )}
      {progress.status === "stalled" && (
        <Note tone="warning" title="Indexing has stopped">
          {progress.pending} screenshot(s) are waiting, but no indexing batch is running. Press
          Index now to continue.
        </Note>
      )}
      <Inline space="space.100" alignBlock="center">
        <Button isLoading={starting} onClick={startNow}>
          Index now
        </Button>
        <Muted>
          The scan runs every hour on its own. Start it now to look for new screenshots at once.
        </Muted>
      </Inline>
      {started && (
        <Note tone="success" title="Indexing started">
          The scan was queued. The progress below updates as it runs.
        </Note>
      )}
      {startError && (
        <Note tone="error" title="Could not start the indexing">
          {startError}
        </Note>
      )}
      <ProgressBar value={done} ariaLabel="Indexing progress" />
      <Muted>
        {progress.indexed} indexed · {progress.pending} waiting · {progress.failed} failed
        {total > 0 ? ` · ${Math.round(done * 100)}%` : ""}
      </Muted>
    </Stack>
  );
};
