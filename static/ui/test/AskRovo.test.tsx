import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ rovo: { isEnabled: vi.fn(), open: vi.fn() } }));
vi.mock("@forge/bridge", () => bridge);

import { AskRovo } from "../src/AskRovo";

beforeEach(() => {
  bridge.rovo.isEnabled.mockReset().mockResolvedValue(true);
  bridge.rovo.open.mockReset().mockResolvedValue(undefined);
});

const asked = () => waitFor(() => expect(bridge.rovo.isEnabled).toHaveBeenCalled());

describe("AskRovo", () => {
  it("shows the button when Rovo is enabled", async () => {
    render(<AskRovo getPrompt={() => "q"} />);
    expect(await screen.findByRole("button", { name: "Ask Rovo" })).toBeInTheDocument();
  });

  it.each([false, undefined, "yes"])("shows nothing when Rovo answers %s", async (answer) => {
    bridge.rovo.isEnabled.mockResolvedValue(answer);
    const { container } = render(<AskRovo getPrompt={() => "q"} />);
    await asked();
    expect(container).toBeEmptyDOMElement();
  });

  it("shows nothing where Rovo cannot be asked at all", async () => {
    bridge.rovo.isEnabled.mockRejectedValue(new Error("unsupported product"));
    const { container } = render(<AskRovo getPrompt={() => "q"} />);
    await asked();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(container).toBeEmptyDOMElement();
  });

  it("opens the chat with the agent of the manifest and the question", async () => {
    render(<AskRovo getPrompt={() => "Which issues look like this?"} />);
    await userEvent.click(await screen.findByRole("button", { name: "Ask Rovo" }));
    expect(bridge.rovo.open).toHaveBeenCalledWith({
      type: "forge",
      agentKey: "screenshot-insights-agent",
      agentName: "Similar Issue Finder",
      prompt: "Which issues look like this?",
    });
  });

  it("waits for a question that is built asynchronously", async () => {
    render(<AskRovo getPrompt={async () => "late question"} />);
    await userEvent.click(await screen.findByRole("button", { name: "Ask Rovo" }));
    expect(bridge.rovo.open).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: "late question" }),
    );
  });

  it("says when the chat could not be opened", async () => {
    bridge.rovo.open.mockRejectedValue(new Error("Unable to open Rovo Chat"));
    render(<AskRovo getPrompt={() => "q"} />);
    await userEvent.click(await screen.findByRole("button", { name: "Ask Rovo" }));
    expect(await screen.findByText(/Could not open Rovo: Unable to open Rovo Chat/)).toBeVisible();
  });

  it("forgets the error on the next try", async () => {
    bridge.rovo.open.mockRejectedValueOnce(new Error("boom"));
    render(<AskRovo getPrompt={() => "q"} />);
    const button = await screen.findByRole("button", { name: "Ask Rovo" });
    await userEvent.click(button);
    await screen.findByText(/boom/);
    await userEvent.click(button);
    await waitFor(() => expect(screen.queryByText(/boom/)).not.toBeInTheDocument());
  });

  it("does not set state after it was unmounted", async () => {
    let answer!: (value: boolean) => void;
    bridge.rovo.isEnabled.mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { unmount } = render(<AskRovo getPrompt={() => "q"} />);
    unmount();
    answer(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(error).not.toHaveBeenCalled();
  });
});
