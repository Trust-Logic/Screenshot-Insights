// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { describe, expect, it, vi } from "vitest";
import { admin, global, issue } from "../../../src/resolvers";

const names = (register: (resolver: never) => void): string[] => {
  const define = vi.fn();
  register({ define } as never);
  return define.mock.calls.map(([name]) => name);
};

describe("resolvers", () => {
  it("the issue panel resolver defines findSimilar, getRealtimeToken and scanIssue", () => {
    expect(names(issue)).toEqual(["findSimilar", "getRealtimeToken", "scanIssue"]);
  });

  it("the global page resolver defines searchText and searchImage", () => {
    expect(names(global)).toEqual(["searchText", "searchImage"]);
  });

  it("the admin page resolver defines the settings, the progress and the scan", () => {
    expect(names(admin)).toEqual([
      "getSettings",
      "saveSettings",
      "getProgress",
      "getRealtimeToken",
      "startIndexing",
    ]);
  });
});
