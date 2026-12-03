import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ asApp: vi.fn(), asUser: vi.fn(), requestJira: vi.fn() }));
vi.mock("@forge/api", async (importActual) => {
  const actual = await importActual<typeof import("@forge/api")>();
  api.asApp.mockImplementation(() => ({ requestJira: api.requestJira }));
  api.asUser.mockImplementation(() => ({ requestJira: api.requestJira }));
  return { ...actual, default: { asApp: api.asApp, asUser: api.asUser } };
});

import { MAX_ATTACHMENT_BYTES } from "../../../src/constants";
import { JiraService } from "../../../src/jira";
import type { JiraAttachment } from "../../../src/jira";

const jira = new JiraService();

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const fail = (status: number) => ({ ok: false, status });
const requested = (call = 0) =>
  String((api.requestJira.mock.calls[call][0] as { value: string }).value);

const attachment = (over: Partial<JiraAttachment>): JiraAttachment => ({
  id: "1",
  filename: "a.png",
  mimeType: "image/png",
  size: 1000,
  created: "2026-10-01T00:00:00.000+0000",
  ...over,
});

beforeEach(() => {
  api.requestJira.mockReset();
  api.asApp.mockClear();
  api.asUser.mockClear();
});

describe("JiraService.fetchAttachments", () => {
  it("returns the attachments of the issue, as the chosen actor", async () => {
    api.requestJira.mockResolvedValue(ok({ fields: { attachment: [attachment({})] } }));
    expect(await jira.fetchAttachments("KEY-1", "app")).toHaveLength(1);
    expect(api.asApp).toHaveBeenCalled();
    expect(requested()).toContain("/rest/api/3/issue/KEY-1?fields=attachment");

    await jira.fetchAttachments("KEY-1", "user");
    expect(api.asUser).toHaveBeenCalled();
  });

  it("returns an empty list when the issue has no attachment field", async () => {
    api.requestJira.mockResolvedValue(ok({ fields: {} }));
    expect(await jira.fetchAttachments("KEY-1", "app")).toEqual([]);
  });

  it("throws when Jira refuses", async () => {
    api.requestJira.mockResolvedValue(fail(404));
    await expect(jira.fetchAttachments("KEY-1", "app")).rejects.toThrow("404");
  });
});

describe("fetchIssueSummary", () => {
  it("returns the summary and the status name", async () => {
    api.requestJira.mockResolvedValue(
      ok({ fields: { summary: "Checkout fails", status: { name: "In Progress" } } }),
    );
    expect(await jira.fetchIssueSummary("KEY-1")).toEqual({
      summary: "Checkout fails",
      status: "In Progress",
    });
    expect(api.asUser).toHaveBeenCalled();
  });

  it("falls back to the key when there is no summary", async () => {
    api.requestJira.mockResolvedValue(ok({ fields: {} }));
    expect(await jira.fetchIssueSummary("KEY-1")).toEqual({ summary: "KEY-1", status: "" });
  });

  it("returns null when the user cannot see the issue", async () => {
    api.requestJira.mockResolvedValue(fail(403));
    expect(await jira.fetchIssueSummary("KEY-1")).toBeNull();
  });
});

describe("downloadAttachment", () => {
  it("returns the file content", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    api.requestJira.mockResolvedValue({ ok: true, arrayBuffer: async () => bytes.buffer });
    const buffer = await jira.downloadAttachment("10", "app");
    expect([...buffer]).toEqual([1, 2, 3]);
    expect(requested()).toContain("/rest/api/3/attachment/content/10");
  });

  it("throws when the download fails", async () => {
    api.requestJira.mockResolvedValue(fail(500));
    await expect(jira.downloadAttachment("10", "app")).rejects.toThrow(
      "Failed to download attachment 10",
    );
  });

  it("refuses a file that is too large", async () => {
    api.requestJira.mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(MAX_ATTACHMENT_BYTES + 1),
    });
    await expect(jira.downloadAttachment("10", "app")).rejects.toThrow("larger than 8 MB");
  });
});

describe("searchIssuesWithAttachments", () => {
  const issue = { key: "KEY-1", fields: { attachment: [attachment({})] } };

  it("searches as the app with the window start in the JQL", async () => {
    api.requestJira.mockResolvedValue(ok({ issues: [issue, { key: "KEY-2", fields: {} }] }));
    const page = await jira.searchIssuesWithAttachments(new Date("2026-08-30T10:00:00Z"));
    const url = decodeURIComponent(requested());
    expect(api.asApp).toHaveBeenCalled();
    expect(url).toContain("/rest/api/3/search/jql");
    expect(url).toContain('updated >= "2026-08-30" AND attachments IS NOT EMPTY');
    expect(url).toContain("fields=attachment");
    expect(url).not.toContain("nextPageToken");
    expect(page.issues.map((i) => [i.key, i.attachments.length])).toEqual([
      ["KEY-1", 1],
      ["KEY-2", 0],
    ]);
    expect(page.nextPageToken).toBeUndefined();
  });

  it("passes the page token and returns the next one", async () => {
    api.requestJira.mockResolvedValue(ok({ issues: [], nextPageToken: "NEXT" }));
    const page = await jira.searchIssuesWithAttachments(new Date("2026-08-30T10:00:00Z"), "TOKEN");
    expect(decodeURIComponent(requested())).toContain("nextPageToken=TOKEN");
    expect(page.nextPageToken).toBe("NEXT");
  });

  it("throws when the search fails", async () => {
    api.requestJira.mockResolvedValue(fail(400));
    await expect(jira.searchIssuesWithAttachments(new Date())).rejects.toThrow(
      "Failed to search issues: 400",
    );
  });
});

describe("fetchBaseUrl", () => {
  it("returns the site address without a trailing slash, as the user", async () => {
    api.requestJira.mockResolvedValue(ok({ baseUrl: "https://site.atlassian.net/" }));
    expect(await jira.fetchBaseUrl()).toBe("https://site.atlassian.net");
    expect(api.asUser).toHaveBeenCalled();
    expect(requested()).toBe("/rest/api/3/serverInfo");
  });

  it("returns an empty text when the address is not in the answer", async () => {
    api.requestJira.mockResolvedValue(ok({}));
    expect(await jira.fetchBaseUrl()).toBe("");
  });

  it("returns an empty text when Jira refuses", async () => {
    api.requestJira.mockResolvedValue(fail(403));
    expect(await jira.fetchBaseUrl()).toBe("");
  });

  it("returns an empty text when the request fails", async () => {
    api.requestJira.mockRejectedValue(new Error("network"));
    expect(await jira.fetchBaseUrl()).toBe("");
  });
});

const jiraIssue = (key: string) => ({
  key,
  fields: { summary: `${key} summary`, status: { name: "Open" } },
});

describe("searchIssuesByText", () => {
  it("searches the summary and the description as the user, with the words as one phrase", async () => {
    api.requestJira.mockResolvedValue(ok({ issues: [jiraIssue("KEY-1")] }));
    expect(await jira.searchIssuesByText(["checkout", "error"])).toEqual([
      { key: "KEY-1", summary: "KEY-1 summary", status: "Open" },
    ]);
    expect(api.asUser).toHaveBeenCalled();
    expect(decodeURIComponent(requested())).toContain(
      'summary ~ "checkout error" OR description ~ "checkout error"',
    );
    expect(requested()).toContain("maxResults=100");
  });

  it("keeps letters and digits of the words only, so JQL cannot be injected", async () => {
    api.requestJira.mockResolvedValue(ok({ issues: [] }));
    await jira.searchIssuesByText(['err"or)', "50\\2", "***", "ошибка"]);
    expect(decodeURIComponent(requested())).toContain('~ "error 502 ошибка"');
  });

  it("does not search when no word is left", async () => {
    expect(await jira.searchIssuesByText(["***", "()"])).toEqual([]);
    expect(await jira.searchIssuesByText([])).toEqual([]);
    expect(api.requestJira).not.toHaveBeenCalled();
  });

  it("falls back to the key and an empty status", async () => {
    api.requestJira.mockResolvedValue(ok({ issues: [{ key: "KEY-1" }] }));
    expect(await jira.searchIssuesByText(["x"])).toEqual([
      { key: "KEY-1", summary: "KEY-1", status: "" },
    ]);
  });

  it("throws when Jira refuses", async () => {
    api.requestJira.mockResolvedValue(fail(400));
    await expect(jira.searchIssuesByText(["x"])).rejects.toThrow("Failed to search issues: 400");
  });
});

describe("fetchIssuesByKeys", () => {
  it("asks for the issues with key in, as the user", async () => {
    api.requestJira.mockResolvedValue(ok({ issues: [jiraIssue("KEY-1")] }));
    expect(await jira.fetchIssuesByKeys(["KEY-1", "KEY-22", "KEY-1"])).toHaveLength(1);
    expect(api.asUser).toHaveBeenCalled();
    expect(decodeURIComponent(requested())).toContain("jql=key in (KEY-1,KEY-22)");
  });

  it("drops what is not an issue key, and does not search when nothing is left", async () => {
    api.requestJira.mockResolvedValue(ok({ issues: [] }));
    await jira.fetchIssuesByKeys(["KEY-1", 'x") OR (1=1']);
    expect(decodeURIComponent(requested())).toContain("key in (KEY-1)");
    api.requestJira.mockClear();
    expect(await jira.fetchIssuesByKeys(["bad key"])).toEqual([]);
    expect(await jira.fetchIssuesByKeys([])).toEqual([]);
    expect(api.requestJira).not.toHaveBeenCalled();
  });

  it("throws when Jira refuses", async () => {
    api.requestJira.mockResolvedValue(fail(403));
    await expect(jira.fetchIssuesByKeys(["KEY-1"])).rejects.toThrow("Failed to search issues: 403");
  });
});

describe("isJiraAdmin", () => {
  it("is true for a user with the ADMINISTER permission, asked as the user", async () => {
    api.requestJira.mockResolvedValue(
      ok({ permissions: { ADMINISTER: { havePermission: true } } }),
    );
    expect(await jira.isJiraAdmin()).toBe(true);
    expect(api.asUser).toHaveBeenCalled();
    expect(requested()).toContain("permissions=ADMINISTER");
  });

  it("is false without the permission, or when Jira refuses", async () => {
    api.requestJira.mockResolvedValue(
      ok({ permissions: { ADMINISTER: { havePermission: false } } }),
    );
    expect(await jira.isJiraAdmin()).toBe(false);
    api.requestJira.mockResolvedValue(fail(403));
    expect(await jira.isJiraAdmin()).toBe(false);
  });
});
