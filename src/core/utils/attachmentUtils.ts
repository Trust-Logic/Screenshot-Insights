// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { MAX_ATTACHMENT_BYTES } from "../../constants";
import type { JiraAttachment } from "../../jira";

/**
 * What the OCR reads: PNG and JPEG images (documents, scans, photos, screenshots), and PDF (drawn
 * page by page, see ai-lib/src/pdf.ts, and read the same way).
 */
const DOCUMENT_TYPES = new Set(["image/png", "image/jpeg", "application/pdf"]);

export const documentAttachments = (attachments: JiraAttachment[]) =>
  attachments.filter((a) => DOCUMENT_TYPES.has(a.mimeType));

/** Keeps the attachments created on or after `since`. */
export function createdSince<T extends { created: string }>(items: T[], since: Date): T[] {
  return items.filter((item) => new Date(item.created) >= since);
}

/** The attachments that are read: a supported type, small enough, created inside the window. */
export const readableAttachments = (attachments: JiraAttachment[], since: Date) =>
  createdSince(
    documentAttachments(attachments).filter((a) => a.size <= MAX_ATTACHMENT_BYTES),
    since,
  );
