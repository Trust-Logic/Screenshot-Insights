import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordedQueries, setDbResults, stepArgs } from "./helpers/db";

const mocks = vi.hoisted(() => ({
  pushed: [] as { key: string; event: Record<string, unknown> }[],
  kvsGet: vi.fn(),
  kvsSet: vi.fn(),
  kvsDelete: vi.fn(),
  indexFiles: vi.fn(),
  search: vi.fn(),
  publishProgress: vi.fn(),
}));
vi.mock("../src/db", async () => ({ forgeSQL: (await import("./helpers/db")).forgeSQL }));
vi.mock("@forge/events", () => ({
  Queue: class {
    constructor(private readonly options: { key: string }) {}
    push(event: Record<string, unknown>) {
      mocks.pushed.push({ key: this.options.key, event });
      return Promise.resolve({ jobId: "1" });
    }
  },
}));
vi.mock("@forge/kvs", () => ({
  kvs: { get: mocks.kvsGet, set: mocks.kvsSet, delete: mocks.kvsDelete },
}));
vi.mock("../src/indexer", () => ({ indexFiles: mocks.indexFiles }));
vi.mock("../src/jira", async (importActual) => ({
  ...(await importActual<typeof import("../src/jira")>()),
  searchIssuesWithAttachments: mocks.search,
}));
vi.mock("../src/progress", () => ({
  CHAIN_KEY: "index_batch_chain",
  CHAIN_STALE_MS: 10 * 60 * 1000,
  MAX_ATTEMPTS: 3,
  publishProgress: mocks.publishProgress,
}));
vi.mock("../src/settings", async (importActual) => ({
  ...(await importActual<typeof import("../src/settings")>()),
  getWindowCutoff: async () => new Date("2026-08-30T00:00:00Z"),
}));

import { discover, indexBatch, startDiscovery } from "../src/sync";

const png = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  filename: `${id}.png`,
  mimeType: "image/png",
  size: 1000,
  created: "2026-10-01T00:00:00.000+0000",
  ...over,
});
const pushesTo = (key: string) => mocks.pushed.filter((p) => p.key === key);

beforeEach(() => {
  mocks.pushed.length = 0;
  mocks.kvsGet.mockReset().mockResolvedValue(undefined);
  mocks.kvsSet.mockReset();
  mocks.kvsDelete.mockReset();
  mocks.indexFiles.mockReset();
  mocks.search.mockReset();
  mocks.publishProgress.mockReset();
  setDbResults();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

describe("startDiscovery (the hourly trigger)", () => {
  it("only puts a scan on the discover queue", async () => {
    await startDiscovery();
    expect(mocks.pushed).toEqual([{ key: "discover-queue", event: { body: {} } }]);
  });
});

describe("discover", () => {
  it("marks only the PNGs of the window that are small enough and not indexed", async () => {
    mocks.search.mockResolvedValue({
      issues: [
        {
          key: "KEY-1",
          attachments: [
            png("known"),
            png("fresh"),
            png("jpeg", { mimeType: "image/jpeg" }),
            png("huge", { size: 9 * 1024 * 1024 }),
            png("old", { created: "2026-01-01T00:00:00.000+0000" }),
          ],
        },
      ],
    });
    // known ids, the insert, the pending count
    setDbResults([{ attachmentId: "known" }], [], [{ count: 0 }]);
    await discover();

    const insert = recordedQueries().find((q) => q.op === "insert")!;
    expect(insert.steps.map((s) => s.name)).toContain("ignore");
    const rows = stepArgs(insert, "values")![0] as { attachmentId: string; issueKey: string }[];
    expect(rows.map((r) => [r.attachmentId, r.issueKey])).toEqual([["fresh", "KEY-1"]]);
    expect(mocks.pushed).toEqual([]);
  });

  it("continues itself through the queue when the scan is not finished", async () => {
    mocks.search.mockResolvedValue({ issues: [], nextPageToken: "NEXT" });
    setDbResults([{ count: 0 }]);
    await discover();
    expect(mocks.search).toHaveBeenCalledTimes(10);
    expect(pushesTo("discover-queue")).toEqual([
      { key: "discover-queue", event: { body: { pageToken: "NEXT" } } },
    ]);
  });

  it("starts from the page token it was given", async () => {
    mocks.search.mockResolvedValue({ issues: [] });
    setDbResults([{ count: 0 }]);
    await discover("TOKEN");
    expect(mocks.search).toHaveBeenCalledTimes(1);
    expect(mocks.search.mock.calls[0][1]).toBe("TOKEN");
  });

  it("starts the batch chain when tasks are waiting and none is running", async () => {
    mocks.search.mockResolvedValue({ issues: [] });
    setDbResults([{ count: 4 }]);
    await discover();
    expect(mocks.kvsSet).toHaveBeenCalledWith("index_batch_chain", expect.any(Number));
    expect(pushesTo("index-batch-queue")).toEqual([
      {
        key: "index-batch-queue",
        event: { body: {}, delayInSeconds: 0, concurrency: { key: "index-batch", limit: 1 } },
      },
    ]);
  });

  it("does not start a second chain while one reports to KVS", async () => {
    mocks.search.mockResolvedValue({ issues: [] });
    mocks.kvsGet.mockResolvedValue(Date.now() - 1000);
    setDbResults([{ count: 4 }]);
    await discover();
    expect(pushesTo("index-batch-queue")).toEqual([]);
  });

  it("restarts a chain that stopped reporting", async () => {
    mocks.search.mockResolvedValue({ issues: [] });
    mocks.kvsGet.mockResolvedValue(Date.now() - 60 * 60 * 1000);
    setDbResults([{ count: 4 }]);
    await discover();
    expect(pushesTo("index-batch-queue")).toHaveLength(1);
  });

  it("does not start a chain when nothing is waiting", async () => {
    mocks.search.mockResolvedValue({ issues: [] });
    setDbResults([{ count: 0 }]);
    await discover();
    expect(pushesTo("index-batch-queue")).toEqual([]);
  });

  it("publishes the progress when it starts and when it ends", async () => {
    mocks.search.mockResolvedValue({ issues: [] });
    setDbResults([{ count: 0 }]);
    await discover();
    expect(mocks.publishProgress.mock.calls).toEqual([["scanning"], [undefined]]);
  });
});

describe("indexBatch", () => {
  const task = (id: string) => ({
    attachmentId: id,
    issueKey: "KEY-1",
    filename: `${id}.png`,
    createdAt: new Date("2026-10-01T00:00:00Z"),
  });

  it("indexes the next 10 tasks, newest first", async () => {
    mocks.indexFiles.mockResolvedValue({ done: [], failed: [] });
    setDbResults([], [{ count: 0 }]);
    await indexBatch();
    const select = recordedQueries()[0];
    expect(stepArgs(select, "limit")).toBeDefined();
    expect(select.steps.map((s) => s.name)).toEqual([
      "select",
      "from",
      "where",
      "orderBy",
      "limit",
    ]);
  });

  it("deletes the finished tasks, counts a failed attempt and queues the next batch after 30 s", async () => {
    mocks.indexFiles.mockResolvedValue({ done: ["a"], failed: ["b"] });
    setDbResults([task("a"), task("b"), task("c")], [], [], [{ count: 2 }]);
    await indexBatch();

    expect(
      mocks.indexFiles.mock.calls[0][0].map((f: { attachmentId: string }) => f.attachmentId),
    ).toEqual(["a", "b", "c"]);
    expect(mocks.indexFiles.mock.calls[0][1]).toBeGreaterThan(Date.now());
    expect(recordedQueries().map((q) => q.op)).toEqual(["select", "delete", "update", "select"]);
    expect(pushesTo("index-batch-queue")).toEqual([
      {
        key: "index-batch-queue",
        event: { body: {}, delayInSeconds: 30, concurrency: { key: "index-batch", limit: 1 } },
      },
    ]);
    expect(mocks.kvsDelete).not.toHaveBeenCalled();
    expect(mocks.publishProgress).toHaveBeenCalledWith("indexing");
  });

  it("does not delete or update anything when nothing was done or failed", async () => {
    mocks.indexFiles.mockResolvedValue({ done: [], failed: [] });
    setDbResults([task("a")], [{ count: 1 }]);
    await indexBatch();
    expect(recordedQueries().map((q) => q.op)).toEqual(["select", "select"]);
  });

  it("ends the chain when no task is left", async () => {
    mocks.indexFiles.mockResolvedValue({ done: ["a"], failed: [] });
    setDbResults([task("a")], [], [{ count: 0 }]);
    await indexBatch();
    expect(pushesTo("index-batch-queue")).toEqual([]);
    expect(mocks.kvsDelete).toHaveBeenCalledWith("index_batch_chain");
    expect(mocks.publishProgress).toHaveBeenCalledWith("idle");
  });

  it("ends the chain without indexing when there are no tasks", async () => {
    setDbResults([], [{ count: 0 }]);
    await indexBatch();
    expect(mocks.indexFiles).not.toHaveBeenCalled();
    expect(mocks.kvsDelete).toHaveBeenCalled();
  });

  it("reports to KVS that the chain is alive", async () => {
    setDbResults([], [{ count: 0 }]);
    await indexBatch();
    expect(mocks.kvsSet).toHaveBeenCalledWith("index_batch_chain", expect.any(Number));
  });
});
