import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const kvs = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }));
vi.mock("@forge/kvs", () => ({ kvs }));

import {
  SettingsService,
  isWindowOption,
  WINDOW_MONTH_OPTIONS,
} from "../../../src/services/SettingsService";
import { SettingsStorage } from "../../../src/storage";

const settings = new SettingsService(new SettingsStorage());
const getWindowMonths = () => settings.getWindowMonths();
const setWindowMonths = (m: number) => settings.setWindowMonths(m);
const getWindowCutoff = () => settings.getWindowCutoff();

describe("SettingsService", () => {
  beforeEach(() => {
    kvs.get.mockReset();
    kvs.set.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("offers 3, 6 and 9 months", () => {
    expect([...WINDOW_MONTH_OPTIONS]).toEqual([3, 6, 9]);
    expect([3, 6, 9].every(isWindowOption)).toBe(true);
    expect([0, 1, 12, "3", null, undefined].some(isWindowOption)).toBe(false);
  });

  it("defaults to 3 months when nothing is stored", async () => {
    kvs.get.mockResolvedValue(undefined);
    expect(await getWindowMonths()).toBe(3);
  });

  it("defaults to 3 months for a value that is not an option", async () => {
    kvs.get.mockResolvedValue(5);
    expect(await getWindowMonths()).toBe(3);
  });

  it("returns the stored option, also when it was stored as text", async () => {
    kvs.get.mockResolvedValue(9);
    expect(await getWindowMonths()).toBe(9);
    kvs.get.mockResolvedValue("6");
    expect(await getWindowMonths()).toBe(6);
  });

  it("stores a valid option", async () => {
    await setWindowMonths(6);
    expect(kvs.set).toHaveBeenCalledWith("index_window_months", 6);
  });

  it("refuses an invalid option", async () => {
    await expect(setWindowMonths(4)).rejects.toThrow("Choose one of 3, 6, 9 months");
    expect(kvs.set).not.toHaveBeenCalled();
  });

  it("computes the cut-off as now minus the window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
    kvs.get.mockResolvedValue(6);
    const cutoff = await getWindowCutoff();
    expect(cutoff.toISOString().slice(0, 10)).toBe("2026-05-30");
  });

  it("gives the settings for the admin page", async () => {
    kvs.get.mockResolvedValue(6);
    expect(await settings.getSettings()).toEqual({ windowMonths: 6, windowOptions: [3, 6, 9] });
  });
});
