// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import { kvs } from "@forge/kvs";

/** How many months back screenshots are looked at; the choices of the admin page. */
export const WINDOW_MONTH_OPTIONS = [3, 6, 9] as const;
const DEFAULT_WINDOW_MONTHS = 3;

const WINDOW_KEY = "index_window_months";

export const isWindowOption = (value: unknown): value is number =>
  typeof value === "number" && (WINDOW_MONTH_OPTIONS as readonly number[]).includes(value);

export async function getWindowMonths(): Promise<number> {
  const value = Number(await kvs.get<number | string>(WINDOW_KEY));
  return isWindowOption(value) ? value : DEFAULT_WINDOW_MONTHS;
}

export async function setWindowMonths(months: number): Promise<void> {
  if (!isWindowOption(months)) {
    throw new Error(`Choose one of ${WINDOW_MONTH_OPTIONS.join(", ")} months`);
  }
  await kvs.set(WINDOW_KEY, months);
}

/** The oldest date that is still looked at: now minus the configured window. */
export async function getWindowCutoff(): Promise<Date> {
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - (await getWindowMonths()));
  return cutoff;
}

/** Keeps the attachments created on or after `since`. */
export function createdSince<T extends { created: string }>(items: T[], since: Date): T[] {
  return items.filter((item) => new Date(item.created) >= since);
}
