import { beforeEach, describe, expect, it, vi } from "vitest";
import { CandidateService } from "../../../src/services/CandidateService";

const mocks = vi.hoisted(() => ({
  nearestChunks: vi.fn(),
  nearestImages: vi.fn(),
  embeddingsOf: vi.fn(),
  findIndexed: vi.fn(),
}));

const service = new CandidateService(
  { nearest: mocks.nearestImages, findIndexed: mocks.findIndexed } as never,
  { nearest: mocks.nearestChunks, embeddingsOf: mocks.embeddingsOf } as never,
);
const findCandidates = (...args: Parameters<CandidateService["findCandidates"]>) =>
  service.findCandidates(...args);

const since = new Date("2026-08-30T00:00:00Z");
const row = (id: string) => ({
  attachmentId: id,
  issueKey: "KEY-2",
  filename: `${id}.png`,
  tokens: "one two three",
  errorTokens: "",
  embedding: [1, 0],
});

beforeEach(() => {
  mocks.nearestChunks.mockReset().mockResolvedValue([]);
  mocks.nearestImages.mockReset().mockResolvedValue([]);
  mocks.embeddingsOf.mockReset().mockResolvedValue([]);
  mocks.findIndexed.mockReset().mockResolvedValue([]);
});

describe("findCandidates", () => {
  it("searches every chunk of an indexed image, and the whole text, filtered by date", async () => {
    mocks.embeddingsOf.mockResolvedValue([
      [1, 0],
      [0, 1],
    ]);
    await findCandidates({ attachmentId: "me", embedding: [0.5, 0.5] }, "KEY-1", since);

    expect(mocks.nearestChunks).toHaveBeenCalledTimes(2);
    expect(mocks.nearestChunks).toHaveBeenCalledWith([1, 0], since, 25, "KEY-1");
    expect(mocks.nearestChunks).toHaveBeenCalledWith([0, 1], since, 25, "KEY-1");
    expect(mocks.nearestImages).toHaveBeenCalledWith([0.5, 0.5], since, 30, "KEY-1");
  });

  it("uses the vectors it is given for an image that is not in the index", async () => {
    await findCandidates(
      {
        embedding: [0.5, 0.5],
        vectors: [
          [1, 0],
          [0, 1],
          [1, 1],
        ],
      },
      "",
      since,
    );
    expect(mocks.nearestChunks).toHaveBeenCalledTimes(3);
    expect(mocks.embeddingsOf).not.toHaveBeenCalled();
    expect(mocks.findIndexed).not.toHaveBeenCalled();
  });

  it("falls back to the whole embedding when the image has no vectors", async () => {
    await findCandidates({ embedding: [0.5, 0.5] }, "", since);
    expect(mocks.nearestChunks).toHaveBeenCalledTimes(1);
    expect(mocks.nearestChunks).toHaveBeenCalledWith([0.5, 0.5], since, 25, "");
  });

  it("returns nothing when no vector is near", async () => {
    expect(await findCandidates({ embedding: [1, 0] }, "KEY-1", since)).toEqual([]);
    expect(mocks.findIndexed).not.toHaveBeenCalled();
  });

  it("gives each candidate its best chunk similarity", async () => {
    mocks.nearestChunks
      .mockResolvedValueOnce([
        { attachmentId: "a", distance: 0.4 },
        { attachmentId: "b", distance: 0.1 },
      ])
      .mockResolvedValueOnce([{ attachmentId: "a", distance: 0.2 }]);
    mocks.nearestImages.mockResolvedValue([{ attachmentId: "c", distance: 0.5 }]);
    mocks.embeddingsOf.mockResolvedValue([
      [1, 0],
      [0, 1],
    ]);
    mocks.findIndexed.mockResolvedValue([row("a"), row("b"), row("c")]);
    const found = await findCandidates({ attachmentId: "me", embedding: [1, 0] }, "KEY-1", since);
    const similarity = Object.fromEntries(found.map((c) => [c.attachmentId, c.chunkSimilarity]));
    expect(similarity.a).toBeCloseTo(0.8);
    expect(similarity.b).toBeCloseTo(0.9);
    expect(similarity.c).toBeCloseTo(0.5);
  });
});
