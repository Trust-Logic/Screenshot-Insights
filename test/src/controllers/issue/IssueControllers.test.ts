// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  FindSimilarController,
  IssueRealtimeTokenController,
  ScanIssueController,
} from "../../../../src/controllers";

const similar = { findSimilarMatches: vi.fn() };
const jira = { fetchIssueSummary: vi.fn() };
const events = { signIssueSubscribeToken: vi.fn() };
const sync = { enqueueIssue: vi.fn() };

const panel = (key = "KEY-1") => ({ context: { extension: { issue: { key } } }, payload: {} });
const outsidePanel = { context: {}, payload: {} };

beforeEach(() => {
  for (const fake of [similar, jira, events, sync]) {
    for (const fn of Object.values(fake)) fn.mockReset();
  }
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("FindSimilarController", () => {
  const controller = new FindSimilarController(similar as never);

  it("is the findSimilar function", () => {
    expect(controller.functionName()).toBe("findSimilar");
  });

  it("finds the similar images of the issue of the panel", async () => {
    const result = { imageCount: 1, pending: 0, matches: [] };
    similar.findSimilarMatches.mockResolvedValue(result);
    expect(await controller.response(panel("KEY-9") as never)).toBe(result);
    expect(similar.findSimilarMatches).toHaveBeenCalledWith("KEY-9");
  });

  it("only works from an issue panel", async () => {
    await expect(controller.response(outsidePanel as never)).rejects.toThrow("issue panel");
    expect(similar.findSimilarMatches).not.toHaveBeenCalled();
  });

  it("logs a failure and throws it again", async () => {
    similar.findSimilarMatches.mockRejectedValue(new Error("db down"));
    await expect(controller.response(panel() as never)).rejects.toThrow("db down");
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("db down"));
  });
});

describe("IssueRealtimeTokenController", () => {
  const controller = new IssueRealtimeTokenController(jira as never, events as never);

  it("is the getRealtimeToken function", () => {
    expect(controller.functionName()).toBe("getRealtimeToken");
  });

  it("gives the token of this issue to a user who can see it", async () => {
    jira.fetchIssueSummary.mockResolvedValue({ summary: "S", status: "Open" });
    events.signIssueSubscribeToken.mockResolvedValue({ channel: "c", token: "t" });
    expect(await controller.response(panel("KEY-3") as never)).toEqual({
      channel: "c",
      token: "t",
    });
    expect(jira.fetchIssueSummary).toHaveBeenCalledWith("KEY-3");
    expect(events.signIssueSubscribeToken).toHaveBeenCalledWith("KEY-3");
  });

  it("gives no token to a user who cannot see the issue", async () => {
    jira.fetchIssueSummary.mockResolvedValue(null);
    await expect(controller.response(panel() as never)).rejects.toThrow("cannot see this issue");
    expect(events.signIssueSubscribeToken).not.toHaveBeenCalled();
  });

  it("only works from an issue panel", async () => {
    await expect(controller.response(outsidePanel as never)).rejects.toThrow("issue panel");
  });
});

describe("ScanIssueController", () => {
  const controller = new ScanIssueController(sync as never);

  it("is the scanIssue function", () => {
    expect(controller.functionName()).toBe("scanIssue");
  });

  it("queues the issue of the panel for indexing", async () => {
    await controller.response(panel("KEY-5") as never);
    expect(sync.enqueueIssue).toHaveBeenCalledWith("KEY-5");
  });

  it("only works from an issue panel", async () => {
    await expect(controller.response(outsidePanel as never)).rejects.toThrow("issue panel");
    expect(sync.enqueueIssue).not.toHaveBeenCalled();
  });
});
