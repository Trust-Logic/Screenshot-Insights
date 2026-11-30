import { beforeEach, describe, expect, it, vi } from "vitest";
import { setDbResults } from "./helpers/db";

const mocks = vi.hoisted(() => ({
  kvsGet: vi.fn(),
  kvsSet: vi.fn(),
  kvsDelete: vi.fn(),
  publishGlobal: vi.fn(),
  signRealtimeToken: vi.fn(),
}));
vi.mock("../src/db", async () => ({ forgeSQL: (await import("./helpers/db")).forgeSQL }));
vi.mock("@forge/kvs", () => ({
  kvs: { get: mocks.kvsGet, set: mocks.kvsSet, delete: mocks.kvsDelete },
}));
vi.mock("@forge/realtime", () => ({
  publishGlobal: mocks.publishGlobal,
  signRealtimeToken: mocks.signRealtimeToken,
}));
vi.mock("../src/settings", () => ({
  getWindowCutoff: async () => new Date("2026-08-30T00:00:00Z"),
}));

import {
  clearError,
  describeError,
  getProgress,
  publishProgress,
  recordError,
  signSubscribeToken,
} from "../src/progress";

// the three counts are read in this order: indexed, pending, failed
const counts = (indexed: number, pending: number, failed: number) =>
  setDbResults([{ count: indexed }], [{ count: pending }], [{ count: failed }]);

// the KVS holds the running scan, the heartbeat of the batch chain and the last error of each job
const kvsValues = (values: Record<string, unknown>) =>
  mocks.kvsGet.mockImplementation(async (key: string) => values[key]);

beforeEach(() => {
  mocks.kvsGet.mockReset().mockResolvedValue(undefined);
  mocks.kvsSet.mockReset().mockResolvedValue(undefined);
  mocks.kvsDelete.mockReset().mockResolvedValue(undefined);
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

  it("is stalled when tasks are waiting but no batch is running", async () => {
    counts(10, 3, 0);
    expect((await getProgress()).status).toBe("stalled");
  });

  it("is stalled when the batch chain stopped reporting", async () => {
    counts(10, 3, 0);
    kvsValues({ index_batch_chain: Date.now() - 60 * 60 * 1000 });
    expect((await getProgress()).status).toBe("stalled");
  });

  it("is indexing while a batch chain reports to KVS", async () => {
    counts(10, 0, 0);
    kvsValues({ index_batch_chain: Date.now() - 1000 });
    expect((await getProgress()).status).toBe("indexing");
  });

  it("ignores a stale batch chain", async () => {
    counts(10, 0, 0);
    kvsValues({ index_batch_chain: Date.now() - 60 * 60 * 1000 });
    expect((await getProgress()).status).toBe("idle");
  });

  it("is scanning while a scan is running", async () => {
    counts(10, 3, 0);
    kvsValues({ index_scan: Date.now() - 1000 });
    expect((await getProgress()).status).toBe("scanning");
  });

  it("is scanning before it is indexing: the scan comes first", async () => {
    counts(10, 3, 0);
    kvsValues({ index_scan: Date.now() - 1000, index_batch_chain: Date.now() - 1000 });
    expect((await getProgress()).status).toBe("scanning");
  });

  it("ignores a scan that stopped reporting", async () => {
    counts(10, 0, 0);
    kvsValues({ index_scan: Date.now() - 60 * 60 * 1000 });
    expect((await getProgress()).status).toBe("idle");
  });

  it("counts zero when a table is empty", async () => {
    setDbResults([], [], []);
    expect(await getProgress()).toMatchObject({ indexed: 0, pending: 0, failed: 0 });
  });
});

describe("getProgress: the last error", () => {
  const failure = (job: string, at: string, message = "boom") => ({ job, at, message });

  it("has none when no job failed", async () => {
    counts(1, 0, 0);
    expect((await getProgress()).lastError).toBeNull();
  });

  it("returns the error of a failed job", async () => {
    counts(1, 0, 0);
    kvsValues({ index_last_error_batch: failure("batch", "2026-11-30T19:37:48.000Z") });
    expect((await getProgress()).lastError).toEqual(failure("batch", "2026-11-30T19:37:48.000Z"));
  });

  it("returns the newest when both jobs failed", async () => {
    counts(1, 0, 0);
    kvsValues({
      index_last_error_scan: failure("scan", "2026-11-30T20:00:00.000Z", "scan failed"),
      index_last_error_batch: failure("batch", "2026-11-30T19:00:00.000Z", "batch failed"),
    });
    expect((await getProgress()).lastError?.message).toBe("scan failed");
  });

  it("ignores a stored value that is not an error", async () => {
    counts(1, 0, 0);
    kvsValues({ index_last_error_scan: 12345, index_last_error_batch: { nothing: true } });
    expect((await getProgress()).lastError).toBeNull();
  });
});

describe("describeError", () => {
  // what Forge SQL throws: the reason is only in cause.context.debug
  const forgeSqlError = () =>
    Object.assign(new Error("Failed query: select ... limit ?"), {
      query: "select `attachment_id` from `index_task` limit ?",
      cause: Object.assign(new Error("Unknown SQL execution error"), {
        code: "SQL_EXECUTION_ERROR",
        context: { debug: { sqlMessage: "You have an error in your SQL syntax near '?'" } },
      }),
    });

  it("says only that an SQL query failed, with no SQL and no database answer, for the page", () => {
    const { message } = describeError(forgeSqlError());
    expect(message).toBe("An SQL query failed");
    for (const hidden of [
      "index_task",
      "select",
      "limit",
      "syntax",
      "SQL_EXECUTION_ERROR",
      "Unknown",
    ]) {
      expect(message).not.toContain(hidden);
    }
  });

  it("keeps the code, the debug field and the query for the log", () => {
    const { details } = describeError(forgeSqlError());
    expect(details).toContain("SQL_EXECUTION_ERROR");
    expect(details).toContain("Unknown SQL execution error");
    expect(details).toContain("You have an error in your SQL syntax near '?'");
    expect(details).toContain("query: select `attachment_id` from `index_task` limit ?");
  });

  it.each([
    [
      "a Drizzle error that carries the query",
      Object.assign(new Error("boom"), { query: "select 1" }),
    ],
    ["a message that starts with 'Failed query:'", new Error("Failed query: select 1")],
    [
      "an error code that starts with SQL_",
      Object.assign(new Error("x"), { code: "SQL_QUERY_TIMEOUT" }),
    ],
    [
      "a cause with an SQL_ code",
      Object.assign(new Error("x"), {
        cause: Object.assign(new Error("y"), { code: "SQL_EXECUTION_ERROR" }),
      }),
    ],
  ])("treats %s as an SQL failure", (_name, error) => {
    expect(describeError(error).message).toBe("An SQL query failed");
  });

  it("does not hide a failure that has nothing to do with SQL", () => {
    expect(describeError(new Error("Failed to search issues: 400")).message).toBe(
      "Failed to search issues: 400",
    );
    expect(describeError(new Error("OCR worker crashed")).message).toBe("OCR worker crashed");
  });

  it("describes a plain error by its message", () => {
    expect(describeError(new Error("network down"))).toEqual({
      message: "network down",
      details: "network down",
    });
  });

  it("describes a value that is not an error", () => {
    expect(describeError("odd").message).toBe("odd");
  });

  it("keeps the message short", () => {
    expect(describeError(new Error("x".repeat(5000))).message).toHaveLength(600);
  });
});

describe("recordError and clearError", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  it("stores only that an SQL query failed, never the SQL, but logs everything", async () => {
    const sqlError = Object.assign(new Error("Failed query: select * from index_task limit ?"), {
      query: "select * from index_task limit ?",
      cause: Object.assign(new Error("Unknown SQL execution error"), {
        code: "SQL_EXECUTION_ERROR",
        context: { debug: { sqlMessage: "syntax error near '?'" } },
      }),
    });
    await recordError("batch", sqlError);
    expect(mocks.kvsSet).toHaveBeenCalledWith("index_last_error_batch", {
      job: "batch",
      at: expect.any(String),
      message: "An SQL query failed",
    });
    const logged = String((console.error as ReturnType<typeof vi.fn>).mock.calls[0][0]);
    expect(logged).toContain("select * from index_task limit ?");
    expect(logged).toContain("syntax error near '?'");
  });

  it("stores the error with the job and the time, logs it and tells the admin page", async () => {
    await recordError("scan", new Error("search failed"));
    expect(mocks.kvsSet).toHaveBeenCalledWith("index_last_error_scan", {
      job: "scan",
      at: expect.any(String),
      message: "search failed",
    });
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("The scan failed: search failed"),
    );
    expect(mocks.publishGlobal).toHaveBeenCalledOnce();
  });

  it("ends the heartbeat of the batch chain when a batch failed: nothing is running any more", async () => {
    await recordError("batch", new Error("db"));
    expect(mocks.kvsSet).toHaveBeenCalledWith("index_last_error_batch", expect.anything());
    expect(mocks.kvsDelete).toHaveBeenCalledWith("index_batch_chain");
  });

  it("keeps the heartbeat when only the scan failed", async () => {
    await recordError("scan", new Error("search"));
    expect(mocks.kvsDelete).not.toHaveBeenCalled();
  });

  it("publishes even when the error cannot be stored, and never throws", async () => {
    mocks.kvsSet.mockRejectedValue(new Error("kvs down"));
    await expect(recordError("batch", new Error("db"))).resolves.toBeUndefined();
    expect(mocks.publishGlobal).toHaveBeenCalledOnce();
  });

  it("forgets the error of a job that succeeded", async () => {
    await clearError("batch");
    expect(mocks.kvsDelete).toHaveBeenCalledWith("index_last_error_batch");
    expect(mocks.kvsDelete).not.toHaveBeenCalledWith("index_last_error_scan");
  });

  it("never throws when the error cannot be cleared", async () => {
    mocks.kvsDelete.mockRejectedValue(new Error("kvs down"));
    await expect(clearError("scan")).resolves.toBeUndefined();
  });
});

describe("publishProgress", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  it("only tells the admin page that something changed, with a publish-only token", async () => {
    await publishProgress();
    expect(mocks.signRealtimeToken).toHaveBeenCalledWith("index-progress", { scope: "admin" }, [
      "publish",
    ]);
    expect(mocks.publishGlobal).toHaveBeenCalledOnce();
    expect(mocks.publishGlobal.mock.calls[0]).toEqual([
      "index-progress",
      { type: "admin" },
      { token: "TOKEN" },
    ]);
  });

  it("signs the publisher's and the subscriber's token with exactly the same claims", async () => {
    // Forge delivers an event only when the claims of both tokens match exactly
    await publishProgress();
    await signSubscribeToken();
    const [publishCall, subscribeCall] = mocks.signRealtimeToken.mock.calls;
    expect(publishCall[0]).toBe(subscribeCall[0]);
    expect(publishCall[1]).toEqual(subscribeCall[1]);
    expect(publishCall[1]).toEqual({ scope: "admin" });
    expect(publishCall[2]).toEqual(["publish"]);
    expect(subscribeCall[2]).toEqual(["subscribe"]);
  });

  it("does not read the tables: the page asks for the state itself", async () => {
    await publishProgress();
    expect(mocks.kvsGet).not.toHaveBeenCalled();
  });

  it("does not publish without a token, because nobody could receive it, and logs why as JSON", async () => {
    mocks.signRealtimeToken.mockResolvedValue({ token: null, errors: [{ message: "denied" }] });
    await publishProgress();
    expect(mocks.publishGlobal).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(
      "Could not sign the publish token:",
      '[{"message":"denied"}]',
    );
  });

  it("logs that the page was notified, with the event id", async () => {
    mocks.publishGlobal.mockResolvedValue({ eventId: "evt-1" });
    await publishProgress();
    expect(console.log).toHaveBeenCalledWith("Notified the admin page (event evt-1)");
  });

  it("logs, without a warning, that nobody was listening when the event has no id (no subscriber)", async () => {
    mocks.publishGlobal.mockResolvedValue({ eventId: null, eventTimestamp: null });
    await publishProgress();
    expect(console.log).toHaveBeenCalledWith("Notified the admin page: nobody was listening");
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("logs the reason as JSON when Forge refuses the event", async () => {
    mocks.publishGlobal.mockResolvedValue({ errors: [{ message: "Unauthorized", status: 401 }] });
    await publishProgress();
    expect(console.warn).toHaveBeenCalledWith(
      "Could not notify the admin page:",
      '[{"message":"Unauthorized","status":401}]',
    );
    expect(console.log).not.toHaveBeenCalled();
  });

  it("never throws, whatever fails", async () => {
    mocks.publishGlobal.mockRejectedValue(new Error("network down"));
    await expect(publishProgress()).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith(
      "Could not notify the admin page:",
      expect.any(Error),
    );
    mocks.signRealtimeToken.mockRejectedValue(new Error("realtime down"));
    await expect(publishProgress()).resolves.toBeUndefined();
  });
});

describe("signSubscribeToken", () => {
  it("returns a subscribe-only token for the channel", async () => {
    expect(await signSubscribeToken()).toEqual({
      channel: "index-progress",
      token: "TOKEN",
      expiresAt: 123,
    });
    expect(mocks.signRealtimeToken).toHaveBeenCalledWith("index-progress", { scope: "admin" }, [
      "subscribe",
    ]);
  });

  it("throws when no token can be signed", async () => {
    mocks.signRealtimeToken.mockResolvedValue({ token: null, errors: [{ message: "denied" }] });
    await expect(signSubscribeToken()).rejects.toThrow("Could not create a realtime token");
  });
});
