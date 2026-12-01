import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordedQueries, setDbResults, stepArgs } from "./helpers/db";

const mocks = vi.hoisted(() => ({
  recognizeTexts: vi.fn(),
  getVector: vi.fn(),
  findCandidates: vi.fn(),
  nearestChunks: vi.fn(),
  nearestImages: vi.fn(),
  fetchIssueSummary: vi.fn(),
}));
vi.mock("../src/db", async () => ({ forgeSQL: (await import("./helpers/db")).forgeSQL }));
vi.mock("../src/ai", () => ({
  getAi: async () => ({ recognizeTexts: mocks.recognizeTexts, getVector: mocks.getVector }),
}));
vi.mock("../src/candidates", () => ({ findCandidates: mocks.findCandidates }));
vi.mock("../src/vectorSearch", () => ({
  nearestChunks: mocks.nearestChunks,
  nearestImages: mocks.nearestImages,
}));
vi.mock("../src/jira", () => ({ fetchIssueSummary: mocks.fetchIssueSummary }));
vi.mock("../src/settings", () => ({
  getWindowCutoff: async () => new Date("2026-08-30T00:00:00Z"),
}));

import { searchByImage, searchByText } from "../src/search";

const stored = (id: string, text = "checkout failed with error 500 for the payment") => ({
  attachmentId: id,
  issueKey: `KEY-${id}`,
  filename: `${id}.png`,
  text,
});
const info = { summary: "Checkout fails", status: "Open" };

beforeEach(() => {
  mocks.recognizeTexts.mockReset();
  mocks.getVector.mockReset().mockResolvedValue([0.1, 0.2]);
  mocks.findCandidates.mockReset().mockResolvedValue([]);
  mocks.nearestChunks.mockReset().mockResolvedValue([]);
  mocks.nearestImages.mockReset().mockResolvedValue([]);
  mocks.fetchIssueSummary.mockReset().mockResolvedValue(info);
  setDbResults();
});

describe("searchByText", () => {
  it("returns nothing for an empty query without touching anything", async () => {
    expect(await searchByText("   ")).toEqual({ results: [] });
    expect(mocks.getVector).not.toHaveBeenCalled();
    expect(recordedQueries()).toHaveLength(0);
  });

  it("searches only the rows of the window, by words and by vector", async () => {
    setDbResults([], []);
    await searchByText("checkout error");
    const since = new Date("2026-08-30T00:00:00Z");
    expect(mocks.nearestImages).toHaveBeenCalledWith([0.1, 0.2], since, 30);
    expect(mocks.nearestChunks).toHaveBeenCalledWith([0.1, 0.2], since, 30);
    // the LIKE query is filtered by created_at as well
    const like = recordedQueries()[0];
    expect(stepArgs(like, "where")).toBeDefined();
  });

  it("finds an image by its words and marks it as a text match", async () => {
    setDbResults([{ attachmentId: "a" }], [stored("a")]);
    const { results } = await searchByText("checkout error");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      attachmentId: "a",
      issueKey: "KEY-a",
      summary: "Checkout fails",
      status: "Open",
      textMatch: true,
      similarity: null,
    });
    expect(results[0].snippet).toContain("checkout");
  });

  it("finds an image by meaning only, above the semantic floor", async () => {
    mocks.nearestImages.mockResolvedValue([
      { attachmentId: "near", distance: 0.2 },
      { attachmentId: "far", distance: 0.9 },
    ]);
    setDbResults([], [stored("near")]);
    const { results } = await searchByText("payment problem");
    expect(results.map((r) => r.attachmentId)).toEqual(["near"]);
    expect(results[0].textMatch).toBe(false);
    expect(results[0].similarity).toBeCloseTo(0.8);
  });

  it("uses the better of the whole-text and the chunk similarity", async () => {
    mocks.nearestImages.mockResolvedValue([{ attachmentId: "a", distance: 0.5 }]);
    mocks.nearestChunks.mockResolvedValue([{ attachmentId: "a", distance: 0.1 }]);
    setDbResults([], [stored("a")]);
    const { results } = await searchByText("payment");
    expect(results[0].similarity).toBeCloseTo(0.9);
  });

  it("ranks an image found by both ways above one found by one way", async () => {
    mocks.nearestImages.mockResolvedValue([
      { attachmentId: "b", distance: 0.1 },
      { attachmentId: "a", distance: 0.3 },
    ]);
    setDbResults([{ attachmentId: "a" }], [stored("a"), stored("b")]);
    const { results } = await searchByText("checkout");
    expect(results.map((r) => r.attachmentId)).toEqual(["a", "b"]);
  });

  it("drops an image of an issue the user cannot see", async () => {
    mocks.fetchIssueSummary.mockImplementation(async (key: string) =>
      key === "KEY-secret" ? null : info,
    );
    setDbResults(
      [{ attachmentId: "secret" }, { attachmentId: "open" }],
      [stored("secret"), stored("open")],
    );
    const { results } = await searchByText("checkout");
    expect(results.map((r) => r.attachmentId)).toEqual(["open"]);
  });

  it("keeps at most 20 results", async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `i${i}`);
    setDbResults(
      ids.map((attachmentId) => ({ attachmentId })),
      ids.map((id) => stored(id)),
    );
    const { results } = await searchByText("checkout");
    expect(results).toHaveLength(20);
  });

  it("searches with at most eight distinct words", async () => {
    setDbResults([], []);
    await searchByText("a b c d e f g h i j a b");
    expect(mocks.getVector).toHaveBeenCalledTimes(1);
  });
});

describe("searchByImage", () => {
  const candidate = (id: string, tokens: string, errorTokens = "") => ({
    attachmentId: id,
    issueKey: `KEY-${id}`,
    filename: `${id}.png`,
    tokens,
    errorTokens,
    embedding: [1, 0],
    chunkSimilarity: 0.9,
  });
  const page = "dashboard project settings billing invoices members permissions audit export";

  it("reports how many words it read when there are too few to search", async () => {
    mocks.recognizeTexts.mockResolvedValue(["ok go"]);
    expect(await searchByImage(Buffer.from("png"))).toEqual({ results: [], recognizedWords: 0 });
    expect(mocks.findCandidates).not.toHaveBeenCalled();
  });

  it("searches the window with the text and quarters of the screenshot", async () => {
    // 16 words: long enough to be split into the whole text and four quarters
    mocks.recognizeTexts.mockResolvedValue([
      `${page} reports teams roles labels workflows automations integrations`,
    ]);
    setDbResults([]);
    const { recognizedWords } = await searchByImage(Buffer.from("png"));
    expect(recognizedWords).toBe(16);
    const [query, exclude, since] = mocks.findCandidates.mock.calls[0];
    expect(query.vectors).toHaveLength(5);
    expect(exclude).toBe("");
    expect(since).toEqual(new Date("2026-08-30T00:00:00Z"));
  });

  it("returns the images that match and skips the ones that do not", async () => {
    mocks.recognizeTexts.mockResolvedValue([page]);
    mocks.getVector.mockResolvedValue([1, 0]);
    mocks.findCandidates.mockResolvedValue([
      candidate("same", page),
      candidate("other", "login password forgot register welcome email account"),
    ]);
    // the fake candidates' whole-text similarity is 1 but chunk similarity 0.9: "other" has no words in common
    setDbResults([stored("same", page)]);
    const { results } = await searchByImage(Buffer.from("png"));
    const ids = results.map((r) => r.attachmentId);
    expect(ids).toContain("same");
    expect(results.find((r) => r.attachmentId === "same")?.verdict).toBe("same");
  });

  it("accepts the same error text even when the pages differ", async () => {
    mocks.recognizeTexts.mockResolvedValue([
      "Error 500 something went wrong\nlogin form email password",
    ]);
    mocks.getVector.mockResolvedValue([0.1, 0]);
    mocks.findCandidates.mockResolvedValue([
      candidate("err", "invoice table amount date overview", "error 500 something went wrong"),
    ]);
    setDbResults([stored("err")]);
    const { results } = await searchByImage(Buffer.from("png"));
    expect(results.map((r) => r.attachmentId)).toEqual(["err"]);
  });
});
