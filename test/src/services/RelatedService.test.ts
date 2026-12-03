import { beforeEach, describe, expect, it, vi } from "vitest";
import { RelatedService } from "../../../src/services/RelatedService";

const mocks = vi.hoisted(() => ({
  findCandidates: vi.fn(),
  publishIssueIndexed: vi.fn(),
  findIndexed: vi.fn(),
}));

const service = new RelatedService(
  { findIndexed: mocks.findIndexed } as never,
  { findCandidates: mocks.findCandidates } as never,
  { publishIssueIndexed: mocks.publishIssueIndexed } as never,
  { getWindowCutoff: async () => new Date("2026-08-30T00:00:00Z") } as never,
);
const notifyIssuePanels = (ids: string[]) => service.notifyIssuePanels(ids);
const setDbResults = (...results: unknown[]) => {
  const [first] = results;
  if (first instanceof Error) mocks.findIndexed.mockRejectedValue(first);
  else mocks.findIndexed.mockResolvedValue(first ?? []);
};

const page = "dashboard project settings billing invoices members permissions audit export";
const other = "login password forgot register welcome email account profile avatar";

const image = (attachmentId: string, issueKey: string, tokens = page, errorTokens = "") => ({
  attachmentId,
  issueKey,
  tokens,
  errorTokens,
  embedding: [1, 0],
});
const candidate = (
  attachmentId: string,
  issueKey: string,
  tokens = page,
  errorTokens = "",
  embedding = [1, 0],
) => ({
  attachmentId,
  issueKey,
  filename: `${attachmentId}.png`,
  tokens,
  errorTokens,
  embedding,
  chunkSimilarity: 0.95,
});
const told = () => mocks.publishIssueIndexed.mock.calls.map((c) => c[0]);

beforeEach(() => {
  mocks.findCandidates.mockReset().mockResolvedValue([]);
  mocks.publishIssueIndexed.mockReset().mockResolvedValue(undefined);
  mocks.findIndexed.mockReset().mockResolvedValue([]);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("notifyIssuePanels", () => {
  it("does nothing, not even a query, for no screenshots", async () => {
    await notifyIssuePanels([]);
    expect(mocks.findIndexed).not.toHaveBeenCalled();
    expect(mocks.publishIssueIndexed).not.toHaveBeenCalled();
  });

  it("tells the panel of the issue of the new screenshot", async () => {
    setDbResults([image("a", "KEY-1")]);
    await notifyIssuePanels(["a"]);
    expect(told()).toEqual(["KEY-1"]);
  });

  it("looks for matches only in the window and never in the issue of the screenshot itself", async () => {
    setDbResults([image("a", "KEY-1")]);
    await notifyIssuePanels(["a"]);
    const [, exclude, since] = mocks.findCandidates.mock.calls[0];
    expect(exclude).toBe("KEY-1");
    expect(since).toEqual(new Date("2026-08-30T00:00:00Z"));
  });

  it("also tells the panel of an issue that has a screenshot the new one matches", async () => {
    setDbResults([image("a", "KEY-1")]);
    mocks.findCandidates.mockResolvedValue([candidate("b", "KEY-2")]);
    await notifyIssuePanels(["a"]);
    expect(told()).toEqual(["KEY-1", "KEY-2"]);
  });

  it("does not tell an issue whose screenshot is no match", async () => {
    setDbResults([image("a", "KEY-1")]);
    mocks.findCandidates.mockResolvedValue([candidate("b", "KEY-2", other, "", [0, 1])]);
    await notifyIssuePanels(["a"]);
    expect(told()).toEqual(["KEY-1"]);
  });

  it("uses the rule of the panel: the same error text is a match even on another screen", async () => {
    setDbResults([
      image("a", "KEY-1", "login form email password", "error 500 something went wrong"),
    ]);
    mocks.findCandidates.mockResolvedValue([
      candidate(
        "b",
        "KEY-3",
        "invoice table amount date overview",
        "error 500 something went wrong",
        [0.65, 0.76],
      ),
    ]);
    await notifyIssuePanels(["a"]);
    expect(told()).toEqual(["KEY-1", "KEY-3"]);
  });

  it("tells every issue once, however many of its screenshots or of the new ones match", async () => {
    setDbResults([image("a", "KEY-1"), image("c", "KEY-1")]);
    mocks.findCandidates.mockResolvedValue([candidate("b", "KEY-2"), candidate("d", "KEY-2")]);
    await notifyIssuePanels(["a", "c"]);
    expect(told()).toEqual(["KEY-1", "KEY-2"]);
  });

  it("tells the issues of several new screenshots, each with its own matches", async () => {
    setDbResults([image("a", "KEY-1"), image("c", "KEY-4", other)]);
    mocks.findCandidates
      .mockResolvedValueOnce([candidate("b", "KEY-2")])
      .mockResolvedValueOnce([candidate("e", "KEY-5", other)]);
    await notifyIssuePanels(["a", "c"]);
    expect(told()).toEqual(["KEY-1", "KEY-4", "KEY-2", "KEY-5"]);
  });

  it("tells at most 25 issues", async () => {
    setDbResults([image("a", "KEY-1")]);
    mocks.findCandidates.mockResolvedValue(
      Array.from({ length: 40 }, (_, i) => candidate(`b${i}`, `OTHER-${i}`)),
    );
    await notifyIssuePanels(["a"]);
    expect(told()).toHaveLength(25);
    expect(told()[0]).toBe("KEY-1");
  });

  it("never throws, and tells nobody, when the screenshots cannot be read", async () => {
    setDbResults(new Error("db down"));
    await expect(notifyIssuePanels(["a"])).resolves.toBeUndefined();
    expect(mocks.publishIssueIndexed).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(
      "Could not notify the issue panels:",
      expect.any(Error),
    );
  });

  it("never throws when the search for matches fails", async () => {
    setDbResults([image("a", "KEY-1")]);
    mocks.findCandidates.mockRejectedValue(new Error("search failed"));
    await expect(notifyIssuePanels(["a"])).resolves.toBeUndefined();
  });
});
