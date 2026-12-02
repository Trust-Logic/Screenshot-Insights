import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
  invoke: vi.fn(),
  rovo: { isEnabled: vi.fn(), open: vi.fn() },
}));
vi.mock("@forge/bridge", () => bridge);
vi.mock("../src/IndexProgress", () => ({ IndexProgress: () => <div>progress panel</div> }));

import { AdminPage } from "../src/AdminPage";

let saved: number;
beforeEach(() => {
  saved = 3;
  bridge.rovo.isEnabled.mockReset().mockResolvedValue(false);
  bridge.rovo.open.mockReset().mockResolvedValue(undefined);
  bridge.invoke
    .mockReset()
    .mockImplementation(async (name: string, payload?: { windowMonths: number }) => {
      if (name === "getSettings") return { windowMonths: saved, windowOptions: [3, 6, 9] };
      if (name === "saveSettings") return { windowMonths: payload?.windowMonths };
      throw new Error(`unexpected ${name}`);
    });
});

const save = () => screen.getByRole("button", { name: "Save" });

describe("AdminPage", () => {
  it("opens Rovo with an empty prompt when Rovo is enabled", async () => {
    bridge.rovo.isEnabled.mockResolvedValue(true);
    render(<AdminPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Ask Rovo" }));
    expect(bridge.rovo.open).toHaveBeenCalledWith({
      type: "forge",
      agentKey: "screenshot-insights-agent",
      agentName: "Similar Issue Finder",
    });
  });

  it("has no Ask Rovo button when Rovo is not enabled", async () => {
    render(<AdminPage />);
    await screen.findByLabelText("3 months");
    expect(screen.queryByRole("button", { name: "Ask Rovo" })).not.toBeInTheDocument();
  });

  it("shows the look-back choices with the current one selected", async () => {
    render(<AdminPage />);
    expect(await screen.findByLabelText("3 months")).toBeChecked();
    expect(screen.getByLabelText("6 months")).not.toBeChecked();
    expect(screen.getByLabelText("9 months")).not.toBeChecked();
  });

  it("selects the stored value, not always the first", async () => {
    saved = 9;
    render(<AdminPage />);
    expect(await screen.findByLabelText("9 months")).toBeChecked();
  });

  it("shows the indexing progress", async () => {
    render(<AdminPage />);
    expect(await screen.findByText("progress panel")).toBeInTheDocument();
  });

  it("is loading until the settings arrive", () => {
    bridge.invoke.mockImplementation(() => new Promise(() => undefined));
    render(<AdminPage />);
    expect(screen.getByText("Loading settings…")).toBeInTheDocument();
  });

  it("cannot be saved while nothing changed", async () => {
    render(<AdminPage />);
    await screen.findByLabelText("3 months");
    expect(save()).toBeDisabled();
  });

  it("saves the chosen period and confirms it", async () => {
    const user = userEvent.setup();
    render(<AdminPage />);
    await user.click(await screen.findByLabelText("6 months"));
    expect(save()).toBeEnabled();
    await user.click(save());
    expect(bridge.invoke).toHaveBeenCalledWith("saveSettings", { windowMonths: 6 });
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    // the saved value is the new baseline: nothing left to save
    await waitFor(() => expect(save()).toBeDisabled());
  });

  it("hides the confirmation when the choice changes again", async () => {
    const user = userEvent.setup();
    render(<AdminPage />);
    await user.click(await screen.findByLabelText("6 months"));
    await user.click(save());
    await screen.findByText("Saved");
    await user.click(screen.getByLabelText("9 months"));
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
  });

  it("shows why saving failed", async () => {
    const user = userEvent.setup();
    bridge.invoke.mockImplementation(async (name: string) => {
      if (name === "getSettings") return { windowMonths: 3, windowOptions: [3, 6, 9] };
      throw new Error("Only Jira administrators can change these settings");
    });
    render(<AdminPage />);
    await user.click(await screen.findByLabelText("9 months"));
    await user.click(save());
    expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
    expect(screen.getByText(/Only Jira administrators/)).toBeInTheDocument();
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
  });

  it("shows an error when the settings cannot be loaded", async () => {
    bridge.invoke.mockImplementation(async () => {
      throw new Error("boom");
    });
    render(<AdminPage />);
    expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
    expect(screen.getByText("boom")).toBeInTheDocument();
    expect(screen.queryByLabelText("3 months")).not.toBeInTheDocument();
  });
});
