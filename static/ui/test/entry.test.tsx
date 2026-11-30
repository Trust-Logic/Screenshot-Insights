import React from "react";
import { waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
  view: { getContext: vi.fn(), theme: { enable: vi.fn() } },
}));
vi.mock("@forge/bridge", () => bridge);
vi.mock("../src/App", () => ({ App: () => <div>issue panel</div> }));
vi.mock("../src/SearchPage", () => ({ SearchPage: () => <div>search page</div> }));
vi.mock("../src/AdminPage", () => ({ AdminPage: () => <div>admin page</div> }));

const start = async () => {
  vi.resetModules();
  document.body.innerHTML = '<div id="root"></div>';
  await import("../src/index");
};
const shown = () => document.getElementById("root")?.textContent;

beforeEach(() => {
  bridge.view.theme.enable.mockReset().mockResolvedValue(undefined);
  bridge.view.getContext.mockReset();
});

describe("the entry point: one UI for three modules", () => {
  it.each([
    ["jira:issuePanel", "issue panel"],
    ["jira:globalPage", "search page"],
    ["jira:adminPage", "admin page"],
  ])("shows the right page for %s", async (type, text) => {
    bridge.view.getContext.mockResolvedValue({ extension: { type } });
    await start();
    await waitFor(() => expect(shown()).toBe(text));
  });

  it("shows the issue panel for an unknown module", async () => {
    bridge.view.getContext.mockResolvedValue({ extension: { type: "something:else" } });
    await start();
    await waitFor(() => expect(shown()).toBe("issue panel"));
  });

  it("shows the issue panel when the context cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    bridge.view.getContext.mockRejectedValue(new Error("no context"));
    await start();
    await waitFor(() => expect(shown()).toBe("issue panel"));
  });

  it("still shows the page when the theme cannot be enabled", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    bridge.view.theme.enable.mockRejectedValue(new Error("no theme"));
    bridge.view.getContext.mockResolvedValue({ extension: { type: "jira:adminPage" } });
    await start();
    await waitFor(() => expect(shown()).toBe("admin page"));
  });

  it("enables the Atlassian theme before it draws", async () => {
    bridge.view.getContext.mockResolvedValue({ extension: { type: "jira:issuePanel" } });
    await start();
    await waitFor(() => expect(bridge.view.theme.enable).toHaveBeenCalledOnce());
  });
});
