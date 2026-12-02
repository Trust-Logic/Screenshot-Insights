// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { useSyncExternalStore } from "react";
import { invoke } from "@forge/bridge";

/**
 * While the app is being installed (its database is not ready yet), a resolver answers
 * `{ installing: true }`. The call then waits and asks again, and the pages show a spinner with
 * the note "The app is being installed" (<InstallingNote />). It is a bounded wait for the install,
 * not a poll: when the app is ready, every call is a single request.
 */
const RETRY_MS = 4000;
const MAX_ATTEMPTS = 30; // about two minutes

const isInstalling = (result: unknown): boolean =>
  typeof result === "object" &&
  result !== null &&
  (result as { installing?: unknown }).installing === true;

// how many calls wait for the install now (the page may make several calls at the same time)
let waiting = 0;
const listeners = new Set<() => void>();
const changed = (by: number) => {
  waiting += by;
  for (const listener of listeners) listener();
};

/** True while a call waits for the install to finish. */
export const useInstalling = (): boolean =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => waiting > 0,
  );

/** Calls a resolver and returns its plain result (the bridge may wrap it with metadata). */
export const call = async <T>(name: string, payload?: Record<string, unknown>): Promise<T> => {
  let counted = false;
  try {
    for (let attempt = 1; ; attempt++) {
      const result = await invoke(name, payload);
      if (!isInstalling(result)) return result as T;
      if (attempt >= MAX_ATTEMPTS) {
        throw new Error("The app is still being installed. Reload the page in a minute.");
      }
      if (!counted) {
        counted = true;
        changed(1);
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  } finally {
    if (counted) changed(-1);
  }
};
