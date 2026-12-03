import { describe, expect, it } from "vitest";
import { MAX_ATTACHMENT_BYTES } from "../../../../src/constants";
import { createdSince, documentAttachments, readableAttachments } from "../../../../src/core/utils";
import type { JiraAttachment } from "../../../../src/jira";

const attachment = (over: Partial<JiraAttachment>): JiraAttachment => ({
  id: "1",
  filename: "a.png",
  mimeType: "image/png",
  size: 1000,
  created: "2026-10-01T00:00:00.000+0000",
  ...over,
});

describe("documentAttachments", () => {
  it("keeps PNG and JPEG images and PDF files (screenshots, scans, documents) only", () => {
    const list = [
      attachment({ id: "1" }),
      attachment({ id: "2", mimeType: "image/jpeg" }),
      attachment({ id: "3", mimeType: "application/pdf" }),
      attachment({ id: "4", mimeType: "image/gif" }),
    ];
    expect(documentAttachments(list).map((a) => a.id)).toEqual(["1", "2", "3"]);
  });
});

describe("createdSince", () => {
  it("keeps the attachments created on or after the date", () => {
    const list = [
      attachment({ id: "old", created: "2026-01-01T00:00:00.000+0000" }),
      attachment({ id: "new", created: "2026-10-01T00:00:00.000+0000" }),
    ];
    expect(createdSince(list, new Date("2026-06-01T00:00:00Z")).map((a) => a.id)).toEqual(["new"]);
  });
});

describe("readableAttachments", () => {
  it("keeps a supported type, small enough, created inside the window", () => {
    const list = [
      attachment({ id: "ok" }),
      attachment({ id: "gif", mimeType: "image/gif" }),
      attachment({ id: "big", size: MAX_ATTACHMENT_BYTES + 1 }),
      attachment({ id: "old", created: "2026-01-01T00:00:00.000+0000" }),
    ];
    expect(readableAttachments(list, new Date("2026-06-01T00:00:00Z")).map((a) => a.id)).toEqual([
      "ok",
    ]);
  });
});
