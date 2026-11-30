// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import React, { useEffect, useState } from "react";
import { realtime } from "@forge/bridge";
import Heading from "@atlaskit/heading";
import Lozenge from "@atlaskit/lozenge";
import ProgressBar from "@atlaskit/progress-bar";
import { Inline, Stack } from "@atlaskit/primitives/compiled";
import { call } from "./api";
import { Muted, Note } from "./ui";

interface Progress {
  indexed: number;
  pending: number;
  failed: number;
  status: "scanning" | "indexing" | "idle";
  at: string;
}

interface RealtimeToken {
  channel: string;
  token: string;
  expiresAt: string | number;
}

const FALLBACK_POLL_MS = 30_000;
const REFRESH_BEFORE_EXPIRY_MS = 60_000;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Token expiry as epoch milliseconds (accepts seconds, milliseconds or an ISO string). */
const expiryMs = (expiresAt: string | number): number => {
  const value = typeof expiresAt === "number" ? expiresAt : Date.parse(expiresAt);
  if (!Number.isFinite(value)) return Date.now() + 10 * 60_000;
  return value < 1e12 ? value * 1000 : value;
};

const STATUS: Record<Progress["status"], { label: string; appearance: "inprogress" | "success" }> =
  {
    scanning: { label: "Scanning issues", appearance: "inprogress" },
    indexing: { label: "Indexing", appearance: "inprogress" },
    idle: { label: "Up to date", appearance: "success" },
  };

/** Progress of the catch-up job: the first snapshot from the tables, then live realtime events. */
export const IndexProgress = () => {
  const [progress, setProgress] = useState<Progress>();
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string>();

  // first snapshot, straight from index_task / image_index
  useEffect(() => {
    call<Progress>("getProgress")
      .then(setProgress)
      .catch((e) => setError(message(e)));
  }, []);

  // live events; the token is issued to administrators only and is renewed before it expires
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
              setLive(false);
              return;
            }
            const data = (typeof payload === "string" ? JSON.parse(payload) : payload) as Progress;
            setProgress(data);
            setLive(true);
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
  }, []);

  // without a live connection, fall back to polling the snapshot
  useEffect(() => {
    if (live) return;
    const timer = setInterval(() => {
      call<Progress>("getProgress")
        .then(setProgress)
        .catch(() => undefined);
    }, FALLBACK_POLL_MS);
    return () => clearInterval(timer);
  }, [live]);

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
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center">
        <Heading size="small">Indexing progress</Heading>
        <Lozenge appearance={status.appearance}>{status.label}</Lozenge>
        <Lozenge appearance={live ? "success" : "default"}>
          {live ? "Live" : "Updating every 30 s"}
        </Lozenge>
      </Inline>
      <ProgressBar value={done} ariaLabel="Indexing progress" />
      <Muted>
        {progress.indexed} indexed · {progress.pending} waiting · {progress.failed} failed
        {total > 0 ? ` · ${Math.round(done * 100)}%` : ""}
      </Muted>
    </Stack>
  );
};
