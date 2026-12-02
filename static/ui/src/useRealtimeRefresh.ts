// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { useEffect, useRef, useState } from "react";
import { realtime } from "@forge/bridge";
import { call } from "./api";

interface RealtimeToken {
  channel: string;
  token: string;
  expiresAt: string | number;
}

const REFRESH_BEFORE_EXPIRY_MS = 60_000;

/** Sent by Forge when the subscription is ready: a plain string, not an event of ours. */
const SUBSCRIPTION_STARTED = "SUBSCRIPTION_STARTED";

/** Token expiry as epoch milliseconds (accepts seconds, milliseconds or an ISO string). */
const expiryMs = (expiresAt: string | number): number => {
  const value = typeof expiresAt === "number" ? expiresAt : Date.parse(expiresAt);
  if (!Number.isFinite(value)) return Date.now() + 10 * 60_000;
  return value < 1e12 ? value * 1000 : value;
};

/** Whether the payload is our event of this type (an object, or the same as JSON text). */
const isEventOfType = (payload: unknown, type: string): boolean => {
  let data = payload;
  if (typeof payload === "string") {
    try {
      data = JSON.parse(payload);
    } catch {
      return false;
    }
  }
  return typeof data === "object" && data !== null && (data as { type?: unknown }).type === type;
};

/**
 * Calls `onEvent` for every realtime event of the given type; there is no polling anywhere.
 *
 * The events carry no data, they only say "the state changed": the page then asks its resolver
 * for the state, so a resolver decides what a user may see. The channel is signed: the token comes
 * from the resolver `tokenResolver` (which checks the user) and is renewed before it expires.
 *
 * `live`: subscribed. `received`: at least one event of ours has arrived.
 */
export function useRealtimeRefresh(
  tokenResolver: string,
  eventType: string,
  onEvent: () => void,
): { live: boolean; received: boolean } {
  const [live, setLive] = useState(false);
  const [received, setReceived] = useState(false);
  // the latest callback, so that a new function does not make the page subscribe again
  const handler = useRef(onEvent);
  useEffect(() => {
    handler.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    let cancelled = false;
    let subscription: { unsubscribe: () => Promise<void> } | undefined;
    let renewTimer: ReturnType<typeof setTimeout> | undefined;

    const connect = async () => {
      try {
        const { channel, token, expiresAt } = await call<RealtimeToken>(tokenResolver);
        if (cancelled) return;
        const next = await realtime.subscribeGlobal<Record<string, unknown>>(
          channel,
          (payload, subscriptionError) => {
            if (subscriptionError) {
              console.error("The realtime subscription failed:", subscriptionError);
              setLive(false);
              return;
            }
            if (payload === SUBSCRIPTION_STARTED) {
              setLive(true);
            } else if (isEventOfType(payload, eventType)) {
              setLive(true);
              setReceived(true);
              handler.current();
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
  }, [tokenResolver, eventType]);

  return { live, received };
}
