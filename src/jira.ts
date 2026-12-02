// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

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

/**
 * What the OCR reads: PNG and JPEG images (documents, scans, photos, screenshots), and PDF (drawn page by page, see
 * ai-lib/src/pdf.ts, and read the same way).
 */
const DOCUMENT_TYPES = new Set(["image/png", "image/jpeg", "application/pdf"]);

export const documentAttachments = (attachments: JiraAttachment[]) =>
  attachments.filter((a) => DOCUMENT_TYPES.has(a.mimeType));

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

export interface IssueHit {
  key: string;
  summary: string;
  status: string;
}

const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const MAX_JQL_HITS = 100;

/** One page of a JQL search as the user: Jira leaves out the issues the user cannot see. */
async function searchAsUser(jql: string): Promise<IssueHit[]> {
  const response = await api
    .asUser()
    .requestJira(
      route`/rest/api/3/search/jql?jql=${jql}&fields=summary,status&maxResults=${String(MAX_JQL_HITS)}`,
    );
  if (!response.ok) throw new Error(`Failed to search issues: ${response.status}`);
  const body = (await response.json()) as {
    issues?: { key: string; fields?: { summary?: string; status?: { name?: string } } }[];
  };
  return (body.issues ?? []).map((i) => ({
    key: i.key,
    summary: i.fields?.summary ?? i.key,
    status: i.fields?.status?.name ?? "",
  }));
}

/** Issues whose summary or description contain all the words (JQL as the user). */
export async function searchIssuesByText(words: string[]): Promise<IssueHit[]> {
  // JQL text search has reserved characters: keep letters and digits only
  const terms = words.map((w) => w.replace(/[^\p{L}\p{N}]/gu, "")).filter(Boolean);
  if (terms.length === 0) return [];
  const phrase = `"${terms.join(" ")}"`;
  return searchAsUser(`summary ~ ${phrase} OR description ~ ${phrase}`);
}

/** The data of the given issues in one request (`key in (…)`), as the user: only the visible ones. */
export async function fetchIssuesByKeys(keys: string[]): Promise<IssueHit[]> {
  const valid = [...new Set(keys.filter((k) => ISSUE_KEY.test(k)))].slice(0, MAX_JQL_HITS);
  if (valid.length === 0) return [];
  return searchAsUser(`key in (${valid.join(",")})`);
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
