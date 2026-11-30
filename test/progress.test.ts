import { beforeEach, describe, expect, it, vi } from "vitest";
import { setDbResults } from "./helpers/db";

const mocks = vi.hoisted(() => ({
  kvsGet: vi.fn(),
  publishGlobal: vi.fn(),
  signRealtimeToken: vi.fn(),
}));
vi.mock("../src/db", async () => ({ forgeSQL: (await import("./helpers/db")).forgeSQL }));
vi.mock("@forge/kvs", () => ({ kvs: { get: mocks.kvsGet } }));
vi.mock("@forge/realtime", () => ({
  publishGlobal: mocks.publishGlobal,
  signRealtimeToken: mocks.signRealtimeToken,
}));
vi.mock("../src/settings", () => ({
  getWindowCutoff: async () => new Date("2026-08-30T00:00:00Z"),
}));

import { getProgress, publishProgress, signSubscribeToken } from "../src/progress";

// the three counts are read in this order: indexed, pending, failed
const counts = (indexed: number, pending: number, failed: number) =>
  setDbResults([{ count: indexed }], [{ count: pending }], [{ count: failed }]);

beforeEach(() => {
  mocks.kvsGet.mockReset().mockResolvedValue(undefined);
  mocks.publishGlobal.mockReset().mockResolvedValue({ eventId: "1" });
  mocks.signRealtimeToken.mockReset().mockResolvedValue({ token: "TOKEN", expiresAt: 123 });
});

describe("getProgress", () => {
  it("reads the counts from the tables", async () => {
    counts(40, 8, 2);
    const progress = await getProgress();
    expect(progress).toMatchObject({ indexed: 40, pending: 8, failed: 2 });
    expect(Date.parse(progress.at)).not.toBeNaN();
  });

  it("is idle when nothing is waiting and no batch is running", async () => {
    counts(10, 0, 0);
    expect((await getProgress()).status).toBe("idle");
  });

  it("is indexing while tasks are waiting", async () => {
    counts(10, 3, 0);
    expect((await getProgress()).status).toBe("indexing");
  });

  it("is indexing while a batch chain reports to KVS", async () => {
    counts(10, 0, 0);
    mocks.kvsGet.mockResolvedValue(Date.now() - 1000);
    expect((await getProgress()).status).toBe("indexing");
  });

  it("ignores a stale batch chain", async () => {
    counts(10, 0, 0);
    mocks.kvsGet.mockResolvedValue(Date.now() - 60 * 60 * 1000);
    expect((await getProgress()).status).toBe("idle");
  });

  it("uses the status it is given", async () => {
    counts(10, 0, 0);
    expect((await getProgress("scanning")).status).toBe("scanning");
  });

  it("counts zero when a table is empty", async () => {
    setDbResults([], [], []);
    expect(await getProgress()).toMatchObject({ indexed: 0, pending: 0, failed: 0 });
  });
});

describe("publishProgress", () => {
  it("publishes the snapshot on the signed channel with a publish-only token", async () => {
    counts(5, 1, 0);
    await publishProgress("indexing");
    expect(mocks.signRealtimeToken).toHaveBeenCalledWith("index-progress", expect.anything(), [
      "publish",
    ]);
    const [channel, payload, options] = mocks.publishGlobal.mock.calls[0];
    expect(channel).toBe("index-progress");
    expect(payload).toMatchObject({ indexed: 5, pending: 1, failed: 0, status: "indexing" });
    expect(options).toEqual({ token: "TOKEN" });
  });

  it("publishes without a token when none could be signed", async () => {
    counts(5, 1, 0);
    mocks.signRealtimeToken.mockResolvedValue({ token: null, errors: [{ message: "x" }] });
    await publishProgress();
    expect(mocks.publishGlobal.mock.calls[0][2]).toEqual({});
  });

  it("never throws, whatever fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setDbResults(new Error("db down"));
    await expect(publishProgress()).resolves.toBeUndefined();
    counts(1, 0, 0);
    mocks.publishGlobal.mockResolvedValue({ errors: ["RATE_LIMIT_EXCEEDED"] });
    await expect(publishProgress()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

describe("signSubscribeToken", () => {
  it("returns a subscribe-only token for the channel", async () => {
    const result = await signSubscribeToken();
    expect(result).toEqual({ channel: "index-progress", token: "TOKEN", expiresAt: 123 });
    expect(mocks.signRealtimeToken).toHaveBeenCalledWith("index-progress", expect.anything(), [
      "subscribe",
    ]);
  });

  it("throws when no token can be signed", async () => {
    mocks.signRealtimeToken.mockResolvedValue({ token: null, errors: [{ message: "denied" }] });
    await expect(signSubscribeToken()).rejects.toThrow("Could not create a realtime token");
  });
});
