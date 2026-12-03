import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordedQueries, setDbResults } from "../../helpers/db";

const mocks = vi.hoisted(() => ({ nearestChunkRows: vi.fn(), nearestImageRows: vi.fn() }));
vi.mock("../../../src/database/DbUtils", async () => ({
  FORGE_SQL_ORM: (await import("../../helpers/db")).forgeSQL,
}));
vi.mock("../../../src/database/VectorQueries", () => mocks);

import { ImageChunkRepository } from "../../../src/database/ImageChunkRepository";
import { ImageIndexRepository } from "../../../src/database/ImageIndexRepository";
import { IndexTaskRepository } from "../../../src/database/IndexTaskRepository";

const since = new Date("2026-08-30T00:00:00Z");

beforeEach(() => setDbResults());

describe("ImageIndexRepository", () => {
  const repo = new ImageIndexRepository();

  it("tells which attachments are indexed, asking in parts of 500", async () => {
    const ids = Array.from({ length: 501 }, (_, i) => `a${i}`);
    setDbResults([{ attachmentId: "a1" }], [{ attachmentId: "a500" }]);
    const known = await repo.existingIds(ids);
    expect([...known]).toEqual(["a1", "a500"]);
    expect(recordedQueries()).toHaveLength(2);
  });

  it("does not ask for no attachments", async () => {
    expect((await repo.existingIds([])).size).toBe(0);
    expect(await repo.findIndexed([])).toEqual([]);
    expect(await repo.findIdsByWords([], since, 5)).toEqual([]);
    expect(recordedQueries()).toHaveLength(0);
  });

  it("returns the index rows and the texts it is given", async () => {
    setDbResults([{ attachmentId: "a" }], [{ attachmentId: "b", text: "t" }]);
    expect(await repo.findIndexed(["a"])).toEqual([{ attachmentId: "a" }]);
    expect(await repo.findTexts(["b"])).toEqual([{ attachmentId: "b", text: "t" }]);
  });

  it("finds the ids of the texts that contain the words", async () => {
    setDbResults([{ attachmentId: "a" }, { attachmentId: "b" }]);
    expect(await repo.findIdsByWords(["rent"], since, 5)).toEqual(["a", "b"]);
    expect(recordedQueries()[0].steps.map((s) => s.name)).toContain("limit");
  });

  it("counts the images of the window", async () => {
    setDbResults([{ count: "7" }]);
    expect(await repo.countSince(since)).toBe(7);
    setDbResults([]);
    expect(await repo.countSince(since)).toBe(0);
  });

  it("inserts one row, and lets a duplicate fail", async () => {
    await repo.insert({ attachmentId: "a" } as never);
    expect(recordedQueries()[0].op).toBe("insert");
    setDbResults(new Error("duplicate"));
    await expect(repo.insert({ attachmentId: "a" } as never)).rejects.toThrow("duplicate");
  });

  it("searches the nearest vectors", async () => {
    mocks.nearestImageRows.mockResolvedValue([{ attachmentId: "a", distance: 0.1 }]);
    expect(await repo.nearest([1], since, 3, "K-1")).toEqual([
      { attachmentId: "a", distance: 0.1 },
    ]);
    expect(mocks.nearestImageRows).toHaveBeenCalledWith([1], since, 3, "K-1");
  });
});

describe("ImageChunkRepository", () => {
  const repo = new ImageChunkRepository();

  it("returns the vectors of an image", async () => {
    setDbResults([{ embedding: [1] }, { embedding: [2] }]);
    expect(await repo.embeddingsOf("a")).toEqual([[1], [2]]);
  });

  it("inserts the chunks", async () => {
    await repo.insertAll([{ attachmentId: "a" } as never]);
    expect(recordedQueries()[0].op).toBe("insert");
  });

  it("searches the nearest vectors", async () => {
    mocks.nearestChunkRows.mockResolvedValue([]);
    await repo.nearest([1], since, 3);
    expect(mocks.nearestChunkRows).toHaveBeenCalledWith([1], since, 3, undefined);
  });
});

describe("IndexTaskRepository", () => {
  const repo = new IndexTaskRepository();

  it("counts the tasks that can be tried and the ones given up", async () => {
    setDbResults([{ count: 4 }], [{ count: "2" }]);
    expect(await repo.countPending()).toBe(4);
    expect(await repo.countFailed()).toBe(2);
  });

  it("inserts tasks with INSERT IGNORE", async () => {
    await repo.insertIgnore([{ attachmentId: "a" } as never]);
    expect(recordedQueries()[0].steps.map((s) => s.name)).toEqual(["insert", "ignore", "values"]);
  });

  it("takes the next batch, newest first", async () => {
    setDbResults([{ attachmentId: "a" }]);
    expect(await repo.nextBatch(10)).toEqual([{ attachmentId: "a" }]);
    expect(recordedQueries()[0].steps.map((s) => s.name)).toContain("orderBy");
  });

  it("deletes and counts attempts of the given tasks only", async () => {
    await repo.deleteByAttachmentIds([]);
    await repo.incrementAttempts([]);
    expect(recordedQueries()).toHaveLength(0);
    await repo.deleteByAttachmentIds(["a"]);
    await repo.incrementAttempts(["a"]);
    expect(recordedQueries().map((q) => q.op)).toEqual(["delete", "update"]);
  });
});
