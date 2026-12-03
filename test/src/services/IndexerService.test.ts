// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordedQueries, setDbResults, stepArgs } from "../../helpers/db";

const mocks = vi.hoisted(() => ({
  recognizeTexts: vi.fn(),
  getVector: vi.fn(),
  downloadAttachment: vi.fn(),
  fetchAttachments: vi.fn(),
  notifyIssuePanels: vi.fn(),
}));
vi.mock("../../../src/database/DbUtils", async () => ({
  FORGE_SQL_ORM: (await import("../../helpers/db")).forgeSQL,
}));

import { ImageChunkRepository } from "../../../src/database/ImageChunkRepository";
import { ImageIndexRepository } from "../../../src/database/ImageIndexRepository";
import { IndexTaskRepository } from "../../../src/database/IndexTaskRepository";
import { IndexerService, IndexFile } from "../../../src/services/IndexerService";

const service = new IndexerService(
  { recognizeTexts: mocks.recognizeTexts, getVector: mocks.getVector } as never,
  {
    downloadAttachment: mocks.downloadAttachment,
    fetchAttachments: mocks.fetchAttachments,
  } as never,
  new ImageIndexRepository(),
  new ImageChunkRepository(),
  new IndexTaskRepository(),
  { getWindowCutoff: async () => new Date("2026-08-30T00:00:00Z") } as never,
  { notifyIssuePanels: mocks.notifyIssuePanels } as never,
);
const indexFiles = (files: IndexFile[], deadline?: number) => service.indexFiles(files, deadline);
const indexIssue = (key: string) => service.indexIssue(key);

const TEXT = "Error 500 something went wrong while loading dashboard project settings for billing";
const file = (id: string): IndexFile => ({
  attachmentId: id,
  issueKey: "KEY-1",
  filename: `${id}.png`,
  created: new Date("2026-10-01T00:00:00Z"),
});
const insertQueries = () => recordedQueries().filter((q) => q.op === "insert");

beforeEach(() => {
  mocks.recognizeTexts
    .mockReset()
    .mockImplementation(async (images: Buffer[]) => images.map(() => TEXT));
  mocks.getVector.mockReset().mockResolvedValue([0.1, 0.2]);
  mocks.downloadAttachment.mockReset().mockResolvedValue(Buffer.from("png"));
  mocks.fetchAttachments.mockReset();
  mocks.notifyIssuePanels.mockReset().mockResolvedValue(undefined);
  setDbResults();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("indexFiles", () => {
  it("indexes an image: OCR text, error words and the vectors of the whole text and its quarters", async () => {
    const result = await indexFiles([file("a1")]);
    expect(result).toEqual({ done: ["a1"], failed: [] });

    const [row] = stepArgs(insertQueries()[0], "values")![0] as Record<string, unknown>[];
    expect(row).toMatchObject({
      attachmentId: "a1",
      issueKey: "KEY-1",
      filename: "a1.png",
      createdAt: new Date("2026-10-01T00:00:00Z"),
      embedding: [0.1, 0.2],
    });
    expect(String(row.errorTokens)).toContain("500");
    expect(String(row.tokens)).toContain("dashboard");

    // the whole-text vector plus four quarters
    expect(mocks.getVector).toHaveBeenCalledTimes(1 + 4);
    const chunkRows = stepArgs(insertQueries()[1], "values")![0] as {
      part: number;
      createdAt: Date;
    }[];
    expect(chunkRows.map((c) => c.part)).toEqual([0, 1, 2, 3, 4]);
    expect(chunkRows.every((c) => c.createdAt.getTime() === file("a1").created.getTime())).toBe(
      true,
    );
  });

  it("reports an image that cannot be downloaded as failed and indexes the rest", async () => {
    mocks.downloadAttachment.mockImplementation(async (id: string) => {
      if (id === "bad") throw new Error("404");
      return Buffer.from("png");
    });
    const result = await indexFiles([file("bad"), file("ok")]);
    expect(result).toEqual({ done: ["ok"], failed: ["bad"] });
    expect(mocks.recognizeTexts.mock.calls[0][0]).toHaveLength(1);
  });

  it("reports the whole group as failed when OCR fails", async () => {
    mocks.recognizeTexts.mockRejectedValue(new Error("worker crashed"));
    const result = await indexFiles([file("a"), file("b")]);
    expect(result).toEqual({ done: [], failed: ["a", "b"] });
    expect(insertQueries()).toHaveLength(0);
  });

  it("counts an image as done when a concurrent run indexed it first (unique key)", async () => {
    setDbResults(new Error("Duplicate entry"));
    const result = await indexFiles([file("a1")]);
    expect(result).toEqual({ done: ["a1"], failed: [] });
    // no chunks are written for the duplicate
    expect(insertQueries()).toHaveLength(1);
  });

  it("still counts the image as done when the chunks cannot be stored", async () => {
    setDbResults([], new Error("Duplicate chunk"));
    expect((await indexFiles([file("a1")])).done).toEqual(["a1"]);
  });

  it("reads the images in groups of five", async () => {
    const files = Array.from({ length: 7 }, (_, i) => file(`f${i}`));
    const result = await indexFiles(files);
    expect(result.done).toHaveLength(7);
    expect(mocks.recognizeTexts.mock.calls.map((c) => (c[0] as Buffer[]).length)).toEqual([5, 2]);
  });

  it("leaves the images it had no time for out of both lists", async () => {
    const files = Array.from({ length: 7 }, (_, i) => file(`f${i}`));
    const result = await indexFiles(files, Date.now() - 1);
    expect(result).toEqual({ done: [], failed: [] });
    expect(mocks.downloadAttachment).not.toHaveBeenCalled();
  });

  it("does nothing for an empty list", async () => {
    expect(await indexFiles([])).toEqual({ done: [], failed: [] });
  });
});

describe("indexIssue", () => {
  const attachment = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    filename: `${id}.png`,
    mimeType: "image/png",
    size: 1000,
    created: "2026-10-01T00:00:00.000+0000",
    ...over,
  });

  it("indexes only the images and PDF files of the window that are small enough and not indexed yet", async () => {
    mocks.fetchAttachments.mockResolvedValue([
      attachment("known"),
      attachment("fresh"),
      attachment("scan", { mimeType: "image/jpeg" }),
      attachment("document", { mimeType: "application/pdf" }),
      attachment("movie", { mimeType: "video/mp4" }),
      attachment("huge", { size: 9 * 1024 * 1024 }),
      attachment("old", { created: "2026-01-01T00:00:00.000+0000" }),
    ]);
    setDbResults([{ attachmentId: "known" }]);
    expect(await indexIssue("KEY-1")).toBe(3);
    expect(mocks.downloadAttachment).toHaveBeenCalledTimes(3);
    expect(mocks.downloadAttachment).toHaveBeenCalledWith("fresh", "app");
    expect(mocks.downloadAttachment).toHaveBeenCalledWith("scan", "app");
    expect(mocks.downloadAttachment).toHaveBeenCalledWith("document", "app");
  });

  it("removes the task the hourly scan made for a screenshot that the issue event has indexed", async () => {
    mocks.fetchAttachments.mockResolvedValue([attachment("fresh")]);
    // known ids (none), the image row, the chunk rows, then the task row is deleted
    setDbResults([]);
    expect(await indexIssue("KEY-1")).toBe(1);
    expect(recordedQueries().map((q) => q.op)).toEqual(["select", "insert", "insert", "delete"]);
  });

  it("tells the panels of the issues about the images it indexed, after their tasks are gone", async () => {
    mocks.fetchAttachments.mockResolvedValue([attachment("fresh"), attachment("known")]);
    setDbResults([{ attachmentId: "known" }]);
    expect(await indexIssue("KEY-1")).toBe(1);
    expect(mocks.notifyIssuePanels).toHaveBeenCalledOnce();
    expect(mocks.notifyIssuePanels).toHaveBeenCalledWith(["fresh"]);
  });

  it("does not tell the panels when no image was indexed", async () => {
    mocks.fetchAttachments.mockResolvedValue([attachment("known")]);
    setDbResults([{ attachmentId: "known" }]);
    await indexIssue("KEY-1");
    expect(mocks.notifyIssuePanels).not.toHaveBeenCalled();
  });

  it("does not tell the panels about an image that could not be read", async () => {
    mocks.fetchAttachments.mockResolvedValue([attachment("broken")]);
    mocks.downloadAttachment.mockRejectedValue(new Error("404"));
    setDbResults([]);
    await indexIssue("KEY-1");
    expect(mocks.notifyIssuePanels).not.toHaveBeenCalled();
  });

  it("leaves the tasks alone when no image was indexed", async () => {
    mocks.fetchAttachments.mockResolvedValue([attachment("known")]);
    setDbResults([{ attachmentId: "known" }]);
    expect(await indexIssue("KEY-1")).toBe(0);
    expect(recordedQueries().some((q) => q.op === "delete")).toBe(false);
  });

  it("does not delete the task of an image that could not be read", async () => {
    mocks.fetchAttachments.mockResolvedValue([attachment("broken")]);
    mocks.downloadAttachment.mockRejectedValue(new Error("404"));
    setDbResults([]);
    expect(await indexIssue("KEY-1")).toBe(0);
    expect(recordedQueries().some((q) => q.op === "delete")).toBe(false);
  });

  it("returns 0 without touching the index when there is no image in the window", async () => {
    mocks.fetchAttachments.mockResolvedValue([
      attachment("old", { created: "2026-01-01T00:00:00.000+0000" }),
    ]);
    expect(await indexIssue("KEY-1")).toBe(0);
    expect(recordedQueries()).toHaveLength(0);
  });

  it("returns 0 when every image is already indexed", async () => {
    mocks.fetchAttachments.mockResolvedValue([attachment("known")]);
    setDbResults([{ attachmentId: "known" }]);
    expect(await indexIssue("KEY-1")).toBe(0);
    expect(mocks.downloadAttachment).not.toHaveBeenCalled();
  });
});
