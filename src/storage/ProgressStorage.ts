// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { kvs } from "@forge/kvs";
import { injectable } from "inversify";

export type JobName = "scan" | "batch";

export interface LastError {
  job: JobName;
  /** ISO time of the failure. */
  at: string;
  message: string;
}

/** KVS key of the running scan (a timestamp, removed when the scan has finished). */
const SCAN_KEY = "index_scan";
/** KVS key of the heartbeat of the running batch chain (a timestamp). */
const CHAIN_KEY = "index_batch_chain";
const errorKey = (job: JobName) => `index_last_error_${job}`;

/** What the background jobs report (KVS): the heartbeats of the scan and of the batch chain, and failures. */
@injectable()
export class ProgressStorage {
  async getScanStamp(): Promise<unknown> {
    return kvs.get<number>(SCAN_KEY);
  }
  async markScan(): Promise<void> {
    await kvs.set(SCAN_KEY, Date.now());
  }
  async clearScan(): Promise<void> {
    await kvs.delete(SCAN_KEY);
  }

  async getChainStamp(): Promise<unknown> {
    return kvs.get<number>(CHAIN_KEY);
  }
  async markChain(): Promise<void> {
    await kvs.set(CHAIN_KEY, Date.now());
  }
  async clearChain(): Promise<void> {
    await kvs.delete(CHAIN_KEY);
  }

  async getError(job: JobName): Promise<unknown> {
    return kvs.get<unknown>(errorKey(job));
  }
  async setError(error: LastError): Promise<void> {
    await kvs.set(errorKey(error.job), error);
  }
  async clearError(job: JobName): Promise<void> {
    await kvs.delete(errorKey(job));
  }
}
