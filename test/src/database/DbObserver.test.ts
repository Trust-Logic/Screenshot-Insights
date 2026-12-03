// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ executeWithMetadata: vi.fn() }));
vi.mock("../../../src/database/DbUtils", () => ({
  FORGE_SQL_ORM: { executeWithMetadata: mocks.executeWithMetadata },
}));

import { NOTICE_DB_MS, SLOW_DB_MS, withDbMetrics } from "../../../src/database/DbObserver";

/** Runs the work, then reports `ms` of database time to the observer. */
const reporting = (ms: number, printPlans = vi.fn(async () => undefined)) => {
  mocks.executeWithMetadata.mockImplementation(async (run, onMetadata) => {
    const result = await run();
    await onMetadata(ms, 123, printPlans);
    return result;
  });
  return printPlans;
};

describe("withDbMetrics", () => {
  it("returns the result of the work", async () => {
    reporting(1);
    expect(await withDbMetrics("x", async () => 42)).toBe(42);
  });

  it("stays quiet for a fast run", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const debug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
    const plans = reporting(NOTICE_DB_MS);
    await withDbMetrics("x", async () => 1);
    expect(warn).not.toHaveBeenCalled();
    expect(debug).not.toHaveBeenCalled();
    expect(plans).not.toHaveBeenCalled();
  });

  it("logs a debug line for a noticeable run", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
    const plans = reporting(NOTICE_DB_MS + 1);
    await withDbMetrics("The scan", async () => 1);
    expect(debug).toHaveBeenCalledWith(expect.stringContaining("The scan"));
    expect(plans).not.toHaveBeenCalled();
  });

  it("warns and prints the query plans for a slow run", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const plans = reporting(SLOW_DB_MS + 1);
    await withDbMetrics("The batch", async () => 1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("The batch"));
    expect(plans).toHaveBeenCalledOnce();
  });
});
