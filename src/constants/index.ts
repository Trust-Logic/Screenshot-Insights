// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

export { FORGE_INJECTION_TOKENS } from "./ForgeInjectionTokens";

/** Names of the Forge resolver functions the pages call (static/ui/src/api.ts uses the same). */
export const ResolverNames = {
  FIND_SIMILAR: "findSimilar",
  GET_ISSUE_REALTIME_TOKEN: "getRealtimeToken",
  SCAN_ISSUE: "scanIssue",
  SEARCH_TEXT: "searchText",
  SEARCH_IMAGE: "searchImage",
  GET_SETTINGS: "getSettings",
  SAVE_SETTINGS: "saveSettings",
  GET_PROGRESS: "getProgress",
  GET_ADMIN_REALTIME_TOKEN: "getRealtimeToken",
  START_INDEXING: "startIndexing",
} as const;

/** Forge queues (manifest `consumer`): the hourly scan, the images to read, one issue. */
export const Queues = {
  INDEX: "index-queue",
  DISCOVER: "discover-queue",
  INDEX_BATCH: "index-batch-queue",
} as const;

/** A task that failed this many times is not retried (the row stays, so it is not re-added). */
export const MAX_ATTEMPTS = 3;
/** Largest attachment that is downloaded and read. */
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

/** A scan or a batch chain that has not reported for this long is considered dead. */
export const CHAIN_STALE_MS = 10 * 60 * 1000;
