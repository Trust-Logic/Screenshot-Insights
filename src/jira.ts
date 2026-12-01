// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import api, { route } from "@forge/api";

export interface JiraAttachment {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  created: string;
}

/** `user`: the viewing user (permissions apply); `app`: the app itself, for background indexing. */
export type Actor = "user" | "app";

const client = (actor: Actor) => (actor === "app" ? api.asApp() : api.asUser());

export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

export async function fetchAttachments(issueKey: string, actor: Actor): Promise<JiraAttachment[]> {
  const response = await client(actor).requestJira(
    route`/rest/api/3/issue/${issueKey}?fields=attachment`,
  );
  if (!response.ok) {
    throw new Error(`Failed to load issue attachments: ${response.status}`);
  }
  const body = (await response.json()) as { fields?: { attachment?: JiraAttachment[] } };
  return body.fields?.attachment ?? [];
}

export async function fetchIssueSummary(
  issueKey: string,
): Promise<{ summary: string; status: string } | null> {
  const response = await api
    .asUser()
    .requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,status`);
  if (!response.ok) {
    return null; // no access to that issue: never reveal its images
  }
  const body = (await response.json()) as {
    fields?: { summary?: string; status?: { name?: string } };
  };
  return { summary: body.fields?.summary ?? issueKey, status: body.fields?.status?.name ?? "" };
}

export const pngAttachments = (attachments: JiraAttachment[]) =>
  attachments.filter((a) => a.mimeType === "image/png");

export async function downloadAttachment(id: string, actor: Actor): Promise<Buffer> {
  const response = await client(actor).requestJira(route`/rest/api/3/attachment/content/${id}`);
  if (!response.ok) {
    throw new Error(`Failed to download attachment ${id}: ${response.status}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_ATTACHMENT_BYTES) {
    throw new Error(`Attachment ${id} is larger than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`);
  }
  return buffer;
}

export interface IssueWithAttachments {
  key: string;
  attachments: JiraAttachment[];
}

/**
 * One page of the issues that were updated since `since` and have attachments (as the app). An
 * attachment is never newer than its issue's last update, so this covers every attachment of the
 * window. `nextPageToken` is undefined on the last page.
 */
export async function searchIssuesWithAttachments(
  since: Date,
  pageToken?: string,
): Promise<{ issues: IssueWithAttachments[]; nextPageToken?: string }> {
  const day = since.toISOString().slice(0, 10);
  const jql = `updated >= "${day}" AND attachments IS NOT EMPTY ORDER BY updated DESC`;
  const url = pageToken
    ? route`/rest/api/3/search/jql?jql=${jql}&fields=attachment&maxResults=100&nextPageToken=${pageToken}`
    : route`/rest/api/3/search/jql?jql=${jql}&fields=attachment&maxResults=100`;
  const response = await client("app").requestJira(url);
  if (!response.ok) {
    throw new Error(`Failed to search issues: ${response.status}`);
  }
  const body = (await response.json()) as {
    issues?: { key: string; fields?: { attachment?: JiraAttachment[] } }[];
    nextPageToken?: string;
  };
  return {
    issues: (body.issues ?? []).map((i) => ({
      key: i.key,
      attachments: i.fields?.attachment ?? [],
    })),
    nextPageToken: body.nextPageToken,
  };
}

/** The address of the Jira site (for links in answers), without a trailing slash; "" if unknown. */
export async function fetchBaseUrl(): Promise<string> {
  try {
    const response = await api.asUser().requestJira(route`/rest/api/3/serverInfo`);
    if (!response.ok) return "";
    const body = (await response.json()) as { baseUrl?: string };
    return (body.baseUrl ?? "").replace(/\/+$/, "");
  } catch {
    return "";
  }
}
