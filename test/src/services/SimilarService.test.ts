// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import { SimilarService } from "../../../src/services/SimilarService";

const mocks = vi.hoisted(() => ({
  fetchAttachments: vi.fn(),
  fetchIssueSummary: vi.fn(),
  findIndexed: vi.fn(),
  findCandidates: vi.fn(),
}));

const service = new SimilarService(
  { fetchAttachments: mocks.fetchAttachments, fetchIssueSummary: mocks.fetchIssueSummary } as never,
  { findIndexed: mocks.findIndexed } as never,
  { findCandidates: mocks.findCandidates } as never,
  { getWindowCutoff: async () => new Date("2026-08-30T00:00:00Z") } as never,
);

const attachment = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  filename: `${id}.png`,
  mimeType: "image/png",
  size: 1000,
  created: "2026-10-01T00:00:00.000+0000",
  ...over,
});
const page = "dashboard project settings billing invoices members permissions audit export";
const own = {
  attachmentId: "a1",
  issueKey: "KEY-1",
  filename: "a1.png",
  tokens: page,
  errorTokens: "",
  embedding: [1, 0],
};
const candidate = (id: string, issueKey: string, tokens: string, chunkSimilarity = 0.9) => ({
  attachmentId: id,
  issueKey,
  filename: `${id}.png`,
  tokens,
  errorTokens: "",
  embedding: [1, 0],
  chunkSimilarity,
});

beforeEach(() => {
  mocks.fetchAttachments.mockReset().mockResolvedValue([attachment("a1")]);
  mocks.fetchIssueSummary.mockReset().mockResolvedValue({ summary: "Same page", status: "Open" });
  mocks.findIndexed.mockReset().mockResolvedValue([own]);
  mocks.findCandidates.mockReset().mockResolvedValue([]);
});

describe("findSimilarMatches", () => {
  it("counts the documents of the window and those not indexed yet, as the user", async () => {
    mocks.fetchAttachments.mockResolvedValue([
      attachment("a1"),
      attachment("a2"),
      attachment("movie", { mimeType: "video/mp4" }),
      attachment("old", { created: "2026-01-01T00:00:00.000+0000" }),
    ]);
    const result = await service.findSimilarMatches("KEY-1");
    expect(mocks.fetchAttachments).toHaveBeenCalledWith("KEY-1", "user");
    expect(mocks.findIndexed).toHaveBeenCalledWith(["a1", "a2"]);
    expect(result).toMatchObject({ imageCount: 2, pending: 1, matches: [] });
  });

  it("returns the issue with the same page, with its data loaded as the user", async () => {
    mocks.findCandidates.mockResolvedValue([candidate("b1", "KEY-2", page)]);
    const { matches } = await service.findSimilarMatches("KEY-1");
    expect(mocks.findCandidates).toHaveBeenCalledWith(
      own,
      "KEY-1",
      new Date("2026-08-30T00:00:00Z"),
    );
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      issueKey: "KEY-2",
      summary: "Same page",
      status: "Open",
      verdict: "same",
      matchFilename: "b1.png",
    });
  });

  it("skips a candidate with other words and a low similarity", async () => {
    mocks.findCandidates.mockResolvedValue([
      candidate("c1", "KEY-3", "login password forgot register welcome email account", 0.3),
    ]);
    expect((await service.findSimilarMatches("KEY-1")).matches).toEqual([]);
  });

  it("drops the issue the user cannot see", async () => {
    mocks.findCandidates.mockResolvedValue([candidate("b1", "KEY-2", page)]);
    mocks.fetchIssueSummary.mockResolvedValue(null);
    expect((await service.findSimilarMatches("KEY-1")).matches).toEqual([]);
  });

  it("keeps one match per issue and at most three issues", async () => {
    mocks.findCandidates.mockResolvedValue([
      candidate("b1", "KEY-2", page),
      candidate("b2", "KEY-2", page),
      candidate("b3", "KEY-3", page),
      candidate("b4", "KEY-4", page),
      candidate("b5", "KEY-5", page),
    ]);
    const { matches } = await service.findSimilarMatches("KEY-1");
    expect(matches).toHaveLength(3);
    expect(new Set(matches.map((m) => m.issueKey)).size).toBe(3);
  });
});
