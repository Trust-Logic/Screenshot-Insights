// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

export interface JiraAttachment {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  created: string;
}

/** `user`: the viewing user (permissions apply); `app`: the app itself, for background indexing. */
export type Actor = "user" | "app";

export interface IssueWithAttachments {
  key: string;
  attachments: JiraAttachment[];
}

export interface IssueHit {
  key: string;
  summary: string;
  status: string;
}
