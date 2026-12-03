// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import api, { route } from "@forge/api";
import { injectable } from "inversify";
import { MAX_ATTACHMENT_BYTES } from "../constants";
import { Actor, IssueHit, IssueWithAttachments, JiraAttachment } from "./types";

const client = (actor: Actor) => (actor === "app" ? api.asApp() : api.asUser());

const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const MAX_JQL_HITS = 100;

/** Every call to Jira REST API of the app is here: the rest of the app never talks to Jira directly. */
@injectable()
export class JiraService {
  async fetchAttachments(issueKey: string, actor: Actor): Promise<JiraAttachment[]> {
    const response = await client(actor).requestJira(
      route`/rest/api/3/issue/${issueKey}?fields=attachment`,
    );
    if (!response.ok) {
      throw new Error(`Failed to load issue attachments: ${response.status}`);
    }
    const body = (await response.json()) as { fields?: { attachment?: JiraAttachment[] } };
    return body.fields?.attachment ?? [];
  }

  /** The summary and the status of an issue as the user; null if the user cannot see it. */
  async fetchIssueSummary(issueKey: string): Promise<{ summary: string; status: string } | null> {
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

  async downloadAttachment(id: string, actor: Actor): Promise<Buffer> {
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

  /**
   * One page of the issues that were updated since `since` and have attachments (as the app). An
   * attachment is never newer than its issue's last update, so this covers every attachment of the
   * window. `nextPageToken` is undefined on the last page.
   */
  async searchIssuesWithAttachments(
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

  /** One page of a JQL search as the user: Jira leaves out the issues the user cannot see. */
  private async searchAsUser(jql: string): Promise<IssueHit[]> {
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
  async searchIssuesByText(words: string[]): Promise<IssueHit[]> {
    // JQL text search has reserved characters: keep letters and digits only
    const terms = words.map((w) => w.replace(/[^\p{L}\p{N}]/gu, "")).filter(Boolean);
    if (terms.length === 0) return [];
    const phrase = `"${terms.join(" ")}"`;
    return this.searchAsUser(`summary ~ ${phrase} OR description ~ ${phrase}`);
  }

  /** The data of the given issues in one request (`key in (…)`), as the user: only the visible ones. */
  async fetchIssuesByKeys(keys: string[]): Promise<IssueHit[]> {
    const valid = [...new Set(keys.filter((k) => ISSUE_KEY.test(k)))].slice(0, MAX_JQL_HITS);
    if (valid.length === 0) return [];
    return this.searchAsUser(`key in (${valid.join(",")})`);
  }

  /** The address of the Jira site (for links in answers), without a trailing slash; "" if unknown. */
  async fetchBaseUrl(): Promise<string> {
    try {
      const response = await api.asUser().requestJira(route`/rest/api/3/serverInfo`);
      if (!response.ok) return "";
      const body = (await response.json()) as { baseUrl?: string };
      let url = body.baseUrl ?? "";
      while (url.endsWith("/")) url = url.slice(0, -1);
      return url;
    } catch {
      return "";
    }
  }

  /** True when the current user is a Jira administrator. */
  async isJiraAdmin(): Promise<boolean> {
    const response = await api
      .asUser()
      .requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
    const body = response.ok
      ? ((await response.json()) as { permissions?: { ADMINISTER?: { havePermission?: boolean } } })
      : undefined;
    return Boolean(body?.permissions?.ADMINISTER?.havePermission);
  }
}
