// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { inject, injectable } from "inversify";
import { FORGE_INJECTION_TOKENS } from "../constants";
import { SettingsStorage } from "../storage";

/** How many months back images are looked at; the choices of the admin page. */
export const WINDOW_MONTH_OPTIONS = [3, 6, 9] as const;
const DEFAULT_WINDOW_MONTHS = 3;

export const isWindowOption = (value: unknown): value is number =>
  typeof value === "number" && (WINDOW_MONTH_OPTIONS as readonly number[]).includes(value);

@injectable()
export class SettingsService {
  constructor(
    @inject(FORGE_INJECTION_TOKENS.SettingsStorage)
    private readonly storage: SettingsStorage,
  ) {}

  async getWindowMonths(): Promise<number> {
    const value = await this.storage.getWindowMonths();
    return isWindowOption(value) ? value : DEFAULT_WINDOW_MONTHS;
  }

  async setWindowMonths(months: number): Promise<void> {
    if (!isWindowOption(months)) {
      throw new Error(`Choose one of ${WINDOW_MONTH_OPTIONS.join(", ")} months`);
    }
    await this.storage.setWindowMonths(months);
  }

  async getSettings(): Promise<{ windowMonths: number; windowOptions: number[] }> {
    return { windowMonths: await this.getWindowMonths(), windowOptions: [...WINDOW_MONTH_OPTIONS] };
  }

  /** The oldest date that is still looked at: now minus the configured window. */
  async getWindowCutoff(): Promise<Date> {
    const cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - (await this.getWindowMonths()));
    return cutoff;
  }
}
