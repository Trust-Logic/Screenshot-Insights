import { beforeEach, describe, expect, it, vi } from "vitest";
import { setDbResults } from "./helpers/db";

const mocks = vi.hoisted(() => ({
  pushed: [] as { key: string; event: Record<string, unknown> }[],
  requestJira: vi.fn(),
  kvsGet: vi.fn(),
  kvsSet: vi.fn(),
  ensureSchema: vi.fn(),
  findCandidates: vi.fn(),
  searchByText: vi.fn(),
  searchByImage: vi.fn(),
  indexIssue: vi.fn(),
  startDiscovery: vi.fn(),
  discover: vi.fn(),
  indexBatch: vi.fn(),
  getProgress: vi.fn(),
  signSubscribeToken: vi.fn(),
  publishProgress: vi.fn(),
  signIssueSubscribeToken: vi.fn(),
  describeError: vi.fn(),
  fetchAttachments: vi.fn(),
  fetchIssueSummary: vi.fn(),
}));

vi.mock("../src/db", async () => ({ forgeSQL: (await import("./helpers/db")).forgeSQL }));
vi.mock("@forge/api", async (importActual) => {
  const actual = await importActual<typeof import("@forge/api")>();
  const client = () => ({ requestJira: mocks.requestJira });
  return { ...actual, default: { asUser: client, asApp: client } };
});
vi.mock("@forge/events", () => ({
  Queue: class {
    constructor(private readonly options: { key: string }) {}
    push(event: Record<string, unknown>) {
      mocks.pushed.push({ key: this.options.key, event });
      return Promise.resolve({ jobId: "1" });
    }
  },
}));
vi.mock("@forge/kvs", () => ({ kvs: { get: mocks.kvsGet, set: mocks.kvsSet } }));
// the guard of the resolvers is tested in schema.test.ts; here only that every resolver gets it
const guard = vi.hoisted(() => ({ resolvers: 0 }));
vi.mock("../src/schema", () => ({
  ensureSchema: mocks.ensureSchema,
  guardedResolver: <T>(resolver: T): T => {
    guard.resolvers++;
    return resolver;
  },
}));
vi.mock("../src/candidates", () => ({ findCandidates: mocks.findCandidates }));
vi.mock("../src/search", () => ({
  searchByText: mocks.searchByText,
  searchByImage: mocks.searchByImage,
}));
vi.mock("../src/indexer", () => ({ indexIssue: mocks.indexIssue }));
vi.mock("../src/issueEvents", () => ({
  signIssueSubscribeToken: mocks.signIssueSubscribeToken,
}));
vi.mock("../src/sync", () => ({
  startDiscovery: mocks.startDiscovery,
  discover: mocks.discover,
  indexBatch: mocks.indexBatch,
}));
vi.mock("../src/progress", () => ({
  getProgress: mocks.getProgress,
  signSubscribeToken: mocks.signSubscribeToken,
  publishProgress: mocks.publishProgress,
  describeError: mocks.describeError,
}));
vi.mock("../src/jira", async (importActual) => ({
  ...(await importActual<typeof import("../src/jira")>()),
  fetchAttachments: mocks.fetchAttachments,
  fetchIssueSummary: mocks.fetchIssueSummary,
}));

import {
  handler,
  handlerAdmin,
  handlerDiscover,
  handlerIndexBatch,
  handlerIndexQueue,
  handlerIssueEvent,
  handlerMigration,
  handlerSchedule,
  handlerSearch,
} from "../src/index";

type Definitions = typeof handler;
const invoke = (
  definitions: Definitions,
  functionKey: string,
  payload: unknown = {},
  context: unknown = {},
) =>
  definitions(
    { call: { functionKey, payload }, context } as unknown as Parameters<Definitions>[0],
    {} as Parameters<Definitions>[1],
  );

const respond = (body: unknown, ok = true, status = 200) => ({
  ok,
  status,
  json: async () => body,
});
const asAdmin = (admin: boolean) =>
  mocks.requestJira.mockResolvedValue(
    respond({ permissions: { ADMINISTER: { havePermission: admin } } }),
  );
const issue = (key = "KEY-1") => ({ extension: { issue: { key } } });

beforeEach(() => {
  mocks.pushed.length = 0;
  for (const mock of Object.values(mocks)) if (typeof mock === "function") mock.mockReset();
  mocks.kvsGet.mockResolvedValue(undefined);
  setDbResults();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

describe("admin page resolver", () => {
  it("shows the settings to anyone: the window and its options", async () => {
    mocks.kvsGet.mockResolvedValue(6);
    expect(await invoke(handlerAdmin, "getSettings")).toEqual({
      windowMonths: 6,
      windowOptions: [3, 6, 9],
    });
  });

  it("defaults to 3 months", async () => {
    expect(await invoke(handlerAdmin, "getSettings")).toMatchObject({ windowMonths: 3 });
  });

  it("saves a valid window for an administrator", async () => {
    asAdmin(true);
    expect(await invoke(handlerAdmin, "saveSettings", { windowMonths: 9 })).toEqual({
      windowMonths: 9,
    });
    expect(mocks.kvsSet).toHaveBeenCalledWith("index_window_months", 9);
  });

  it("does not save for a user who is not an administrator", async () => {
    asAdmin(false);
    await expect(invoke(handlerAdmin, "saveSettings", { windowMonths: 9 })).rejects.toThrow(
      "Only Jira administrators",
    );
    expect(mocks.kvsSet).not.toHaveBeenCalled();
  });

  it("does not trust the answer when Jira cannot check the permission", async () => {
    mocks.requestJira.mockResolvedValue(respond({}, false, 500));
    await expect(invoke(handlerAdmin, "saveSettings", { windowMonths: 9 })).rejects.toThrow(
      "Only Jira administrators",
    );
  });

  it.each([5, 0, "abc", null])("refuses the window %s", async (windowMonths) => {
    asAdmin(true);
    await expect(invoke(handlerAdmin, "saveSettings", { windowMonths })).rejects.toThrow(
      "Choose one of 3, 6, 9 months",
    );
    expect(mocks.kvsSet).not.toHaveBeenCalled();
  });

  it("gives the progress only to administrators", async () => {
    mocks.getProgress.mockResolvedValue({ indexed: 1 });
    asAdmin(false);
    await expect(invoke(handlerAdmin, "getProgress")).rejects.toThrow("Only Jira administrators");
    expect(mocks.getProgress).not.toHaveBeenCalled();

    asAdmin(true);
    expect(await invoke(handlerAdmin, "getProgress")).toEqual({ indexed: 1 });
  });

  it("starts the indexing scan for an administrator, without waiting for the hourly trigger", async () => {
    asAdmin(true);
    expect(await invoke(handlerAdmin, "startIndexing")).toEqual({ started: true });
    expect(mocks.startDiscovery).toHaveBeenCalledOnce();
  });

  it("does not start the indexing for a user who is not an administrator", async () => {
    asAdmin(false);
    await expect(invoke(handlerAdmin, "startIndexing")).rejects.toThrow("Only Jira administrators");
    expect(mocks.startDiscovery).not.toHaveBeenCalled();
  });

  it("gives the realtime token only to administrators", async () => {
    mocks.signSubscribeToken.mockResolvedValue({ channel: "c", token: "t", expiresAt: 1 });
    asAdmin(false);
    await expect(invoke(handlerAdmin, "getRealtimeToken")).rejects.toThrow(
      "Only Jira administrators",
    );
    expect(mocks.signSubscribeToken).not.toHaveBeenCalled();

    asAdmin(true);
    expect(await invoke(handlerAdmin, "getRealtimeToken")).toEqual({
      channel: "c",
      token: "t",
      expiresAt: 1,
    });
  });
});

describe("issue panel resolver: the realtime token", () => {
  it("gives the token of this issue to a user who can see it", async () => {
    mocks.fetchIssueSummary.mockResolvedValue({ summary: "S", status: "Open" });
    mocks.signIssueSubscribeToken.mockResolvedValue({
      channel: "issue-index-KEY-1",
      token: "t",
      expiresAt: 1,
    });
    expect(await invoke(handler, "getRealtimeToken", {}, issue("KEY-1"))).toEqual({
      channel: "issue-index-KEY-1",
      token: "t",
      expiresAt: 1,
    });
    expect(mocks.fetchIssueSummary).toHaveBeenCalledWith("KEY-1");
    expect(mocks.signIssueSubscribeToken).toHaveBeenCalledWith("KEY-1");
  });

  it("gives no token to a user who cannot see the issue", async () => {
    mocks.fetchIssueSummary.mockResolvedValue(null);
    await expect(invoke(handler, "getRealtimeToken", {}, issue("KEY-1"))).rejects.toThrow(
      "You cannot see this issue",
    );
    expect(mocks.signIssueSubscribeToken).not.toHaveBeenCalled();
  });

  it("only works from an issue panel", async () => {
    await expect(invoke(handler, "getRealtimeToken", {}, {})).rejects.toThrow("issue panel");
    expect(mocks.signIssueSubscribeToken).not.toHaveBeenCalled();
  });
});

describe("issue panel resolver", () => {
  it("queues the issue for indexing on scanIssue", async () => {
    await invoke(handler, "scanIssue", {}, issue("KEY-7"));
    expect(mocks.pushed).toEqual([{ key: "index-queue", event: { body: { issueKey: "KEY-7" } } }]);
  });

  it("only works from an issue panel", async () => {
    await expect(invoke(handler, "scanIssue", {}, {})).rejects.toThrow("issue panel");
  });

  describe("findSimilar", () => {
    const recent = new Date().toISOString();
    const png = (id: string, over: Record<string, unknown> = {}) => ({
      id,
      filename: `${id}.png`,
      mimeType: "image/png",
      size: 1000,
      created: recent,
      ...over,
    });
    const page = "dashboard project settings billing invoices members permissions audit export";

    it("has nothing to show for an issue without screenshots", async () => {
      mocks.fetchAttachments.mockResolvedValue([]);
      expect(await invoke(handler, "findSimilar", {}, issue())).toEqual({
        imageCount: 0,
        pending: 0,
        matches: [],
      });
    });

    it("ignores screenshots older than the window, so they are never pending", async () => {
      mocks.fetchAttachments.mockResolvedValue([
        png("old", { created: "2020-01-01T00:00:00.000+0000" }),
      ]);
      expect(await invoke(handler, "findSimilar", {}, issue())).toMatchObject({
        imageCount: 0,
        pending: 0,
      });
    });

    it("counts the screenshots that are not indexed yet as pending", async () => {
      mocks.fetchAttachments.mockResolvedValue([png("a1")]);
      setDbResults([]);
      expect(await invoke(handler, "findSimilar", {}, issue())).toEqual({
        imageCount: 1,
        pending: 1,
        matches: [],
      });
    });

    it("returns the match in another issue with its link state", async () => {
      mocks.fetchAttachments.mockResolvedValue([png("a1")]);
      setDbResults([
        {
          attachmentId: "a1",
          filename: "a1.png",
          tokens: page,
          errorTokens: "",
          embedding: [1, 0],
        },
      ]);
      mocks.findCandidates.mockResolvedValue([
        {
          attachmentId: "b1",
          issueKey: "KEY-2",
          filename: "b1.png",
          tokens: page,
          errorTokens: "",
          embedding: [1, 0],
          chunkSimilarity: 0.95,
        },
      ]);
      mocks.fetchIssueSummary.mockResolvedValue({ summary: "Same screen", status: "Open" });

      const result = (await invoke(handler, "findSimilar", {}, issue("KEY-1"))) as {
        imageCount: number;
        pending: number;
        matches: Record<string, unknown>[];
      };
      expect(result.pending).toBe(0);
      expect(result.matches).toHaveLength(1);
      expect(result.matches[0]).toMatchObject({
        issueKey: "KEY-2",
        summary: "Same screen",
        verdict: "same",
        attachmentId: "a1",
        matchAttachmentId: "b1",
      });
      expect(mocks.findCandidates.mock.calls[0][1]).toBe("KEY-1");
      // the panel only reads: no request to Jira changes or even asks for the links of the issue
      expect(mocks.requestJira).not.toHaveBeenCalled();
    });

    it("drops a match in an issue the user cannot see", async () => {
      mocks.fetchAttachments.mockResolvedValue([png("a1")]);
      setDbResults([
        {
          attachmentId: "a1",
          filename: "a1.png",
          tokens: page,
          errorTokens: "",
          embedding: [1, 0],
        },
      ]);
      mocks.findCandidates.mockResolvedValue([
        {
          attachmentId: "b1",
          issueKey: "KEY-2",
          filename: "b1.png",
          tokens: page,
          errorTokens: "",
          embedding: [1, 0],
          chunkSimilarity: 0.95,
        },
      ]);
      mocks.fetchIssueSummary.mockResolvedValue(null);
      const result = (await invoke(handler, "findSimilar", {}, issue())) as { matches: unknown[] };
      expect(result.matches).toEqual([]);
    });

    it("does not show a weak match", async () => {
      mocks.fetchAttachments.mockResolvedValue([png("a1")]);
      setDbResults([
        {
          attachmentId: "a1",
          filename: "a1.png",
          tokens: page,
          errorTokens: "",
          embedding: [1, 0],
        },
      ]);
      mocks.findCandidates.mockResolvedValue([
        {
          attachmentId: "b1",
          issueKey: "KEY-2",
          filename: "b1.png",
          tokens: "login password forgot register welcome email account",
          errorTokens: "",
          embedding: [0, 1],
          chunkSimilarity: 0.2,
        },
      ]);
      const result = (await invoke(handler, "findSimilar", {}, issue())) as { matches: unknown[] };
      expect(result.matches).toEqual([]);
    });
  });
});

describe("search page resolver", () => {
  it("cuts the query to 200 characters", async () => {
    mocks.searchByText.mockResolvedValue({ results: [] });
    await invoke(handlerSearch, "searchText", { query: "x".repeat(500) });
    expect(mocks.searchByText).toHaveBeenCalledWith("x".repeat(200));
  });

  it("searches by a screenshot", async () => {
    mocks.searchByImage.mockResolvedValue({ results: [] });
    await invoke(handlerSearch, "searchImage", {
      imageBase64: Buffer.from("png-bytes").toString("base64"),
    });
    expect(mocks.searchByImage.mock.calls[0][0].toString()).toBe("png-bytes");
  });

  it("refuses an empty image and an image over 6 MB", async () => {
    await expect(invoke(handlerSearch, "searchImage", { imageBase64: "" })).rejects.toThrow("6 MB");
    const big = Buffer.alloc(6 * 1024 * 1024 + 1).toString("base64");
    await expect(invoke(handlerSearch, "searchImage", { imageBase64: big })).rejects.toThrow(
      "6 MB",
    );
    expect(mocks.searchByImage).not.toHaveBeenCalled();
  });
});

describe("triggers and consumers", () => {
  it("queues an issue when it is created or updated", async () => {
    await handlerIssueEvent({ issue: { key: "KEY-3" } });
    expect(mocks.pushed).toEqual([{ key: "index-queue", event: { body: { issueKey: "KEY-3" } } }]);
  });

  it("ignores an event without an issue key", async () => {
    await handlerIssueEvent({});
    expect(mocks.pushed).toEqual([]);
  });

  it("indexes the issue of a queue message", async () => {
    mocks.indexIssue.mockResolvedValue(2);
    await handlerIndexQueue({ body: { issueKey: "KEY-3" } });
    expect(mocks.indexIssue).toHaveBeenCalledWith("KEY-3");
  });

  it("tells the admin page when the issue brought new screenshots into the index", async () => {
    mocks.indexIssue.mockResolvedValue(2);
    await handlerIndexQueue({ body: { issueKey: "KEY-3" } });
    expect(mocks.publishProgress).toHaveBeenCalledOnce();
  });

  it("tells the admin page only after the issue was indexed", async () => {
    const order: string[] = [];
    mocks.indexIssue.mockImplementation(async () => {
      order.push("index");
      return 1;
    });
    mocks.publishProgress.mockImplementation(async () => void order.push("publish"));
    await handlerIndexQueue({ body: { issueKey: "KEY-3" } });
    expect(order).toEqual(["index", "publish"]);
  });

  it("does not bother the admin page when an issue update brought no new screenshot", async () => {
    mocks.indexIssue.mockResolvedValue(0);
    await handlerIndexQueue({ body: { issueKey: "KEY-3" } });
    expect(mocks.publishProgress).not.toHaveBeenCalled();
  });

  it("does not tell the admin page when indexing the issue fails", async () => {
    mocks.indexIssue.mockRejectedValue(new Error("boom"));
    mocks.describeError.mockReturnValue({ message: "boom", details: "boom" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(handlerIndexQueue({ body: { issueKey: "KEY-3" } })).rejects.toThrow("boom");
    expect(mocks.publishProgress).not.toHaveBeenCalled();
  });

  it("does not tell the admin page for a message without an issue key", async () => {
    await handlerIndexQueue({ body: {} });
    expect(mocks.publishProgress).not.toHaveBeenCalled();
  });

  it("logs what Forge SQL hides and rethrows when indexing an issue fails", async () => {
    const failure = new Error("Unknown SQL execution error");
    mocks.indexIssue.mockRejectedValue(failure);
    mocks.describeError.mockReturnValue({
      message: "short",
      details: "SQL_EXECUTION_ERROR (debug)",
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(handlerIndexQueue({ body: { issueKey: "KEY-3" } })).rejects.toBe(failure);
    expect(mocks.describeError).toHaveBeenCalledWith(failure);
    expect(log).toHaveBeenCalledWith("Could not index KEY-3: SQL_EXECUTION_ERROR (debug)");
  });

  it("ignores a queue message without an issue key", async () => {
    await handlerIndexQueue({ body: {} });
    expect(mocks.indexIssue).not.toHaveBeenCalled();
  });

  it("starts the hourly scan from the scheduled trigger", async () => {
    await handlerSchedule();
    expect(mocks.startDiscovery).toHaveBeenCalledOnce();
  });

  it("continues a scan from its page token", async () => {
    await handlerDiscover({ body: { pageToken: "T" } });
    expect(mocks.discover).toHaveBeenCalledWith("T");
    await handlerDiscover({ body: {} });
    expect(mocks.discover).toHaveBeenLastCalledWith(undefined);
  });

  it("runs one batch from the batch queue", async () => {
    await handlerIndexBatch();
    expect(mocks.indexBatch).toHaveBeenCalledOnce();
  });

  it("makes sure the schema is applied on install, upgrade and every hour", async () => {
    await handlerMigration();
    expect(mocks.ensureSchema).toHaveBeenCalledOnce();
  });

  it("fails the migration trigger when the schema cannot be applied", async () => {
    mocks.ensureSchema.mockRejectedValue(new Error("migration failed"));
    await expect(handlerMigration()).rejects.toThrow("migration failed");
  });
});

describe("the schema is checked before the database is used", () => {
  it("guards the three resolvers of the panel, the search page and the admin page", () => {
    expect(guard.resolvers).toBe(3);
  });

  it("checks it before indexing an issue, a scan page and a batch", async () => {
    mocks.indexIssue.mockResolvedValue(0);
    await handlerIndexQueue({ body: { issueKey: "KEY-1" } });
    await handlerDiscover({ body: {} });
    await handlerIndexBatch();
    expect(mocks.ensureSchema).toHaveBeenCalledTimes(3);
  });

  it("does not index while the schema is not ready", async () => {
    mocks.ensureSchema.mockRejectedValue(new Error("not ready"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.describeError.mockReturnValue({ details: "not ready" });
    await expect(handlerIndexQueue({ body: { issueKey: "KEY-1" } })).rejects.toThrow("not ready");
    await expect(handlerDiscover({ body: {} })).rejects.toThrow("not ready");
    await expect(handlerIndexBatch()).rejects.toThrow("not ready");
    expect(mocks.indexIssue).not.toHaveBeenCalled();
    expect(mocks.discover).not.toHaveBeenCalled();
    expect(mocks.indexBatch).not.toHaveBeenCalled();
  });

  it("does not wait for the schema to put an issue or a scan on a queue", async () => {
    mocks.ensureSchema.mockRejectedValue(new Error("not ready"));
    await handlerIssueEvent({ issue: { key: "KEY-1" } });
    await handlerSchedule();
    expect(mocks.ensureSchema).not.toHaveBeenCalled();
  });
});

describe("Rovo agent handlers", () => {
  it("exposes the actions as handlers", async () => {
    const { handlerAgentSearch, handlerAgentSimilar } = await import("../src/index");
    const agent = await import("../src/agent");
    expect(handlerAgentSimilar).toBe(agent.findSimilarIssuesAction);
    expect(handlerAgentSearch).toBe(agent.searchIssuesByTextAction);
  });
});
