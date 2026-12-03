// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { kvs } from "@forge/kvs";
import { injectable } from "inversify";

const WINDOW_KEY = "index_window_months";

/** The setting of the administrator (KVS). */
@injectable()
export class SettingsStorage {
  async getWindowMonths(): Promise<number> {
    return Number(await kvs.get<number | string>(WINDOW_KEY));
  }

  async setWindowMonths(months: number): Promise<void> {
    await kvs.set(WINDOW_KEY, months);
  }
}
