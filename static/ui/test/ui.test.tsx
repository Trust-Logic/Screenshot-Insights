import React from "react";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@forge/bridge", () => bridge);

import { call } from "../src/api";
import { InstallingNote, Muted, Note, ResultBox } from "../src/ui";

describe("Note", () => {
  it("shows a message with its title", () => {
    render(
      <Note tone="error" title="Something went wrong">
        Details here
      </Note>,
    );
    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    expect(screen.getByText("Details here")).toBeInTheDocument();
  });

  it("shows just a spinner and the title while loading without details", () => {
    render(<Note loading title="Loading…" />);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });

  it("keeps the message and adds a spinner while loading with details", () => {
    render(
      <Note loading title="Reading…">
        Details
      </Note>,
    );
    expect(screen.getByText("Reading…")).toBeInTheDocument();
    expect(screen.getByText("Details")).toBeInTheDocument();
  });
});

describe("ResultBox", () => {
  it("shows the title and the content", () => {
    render(
      <ResultBox title="KEY-1 · Checkout fails" good>
        <span>content</span>
      </ResultBox>,
    );
    expect(screen.getByText("KEY-1 · Checkout fails")).toBeInTheDocument();
    expect(screen.getByText("content")).toBeInTheDocument();
  });

  it("works for a result that is not a confident match", () => {
    render(
      <ResultBox title="weak">
        <span>x</span>
      </ResultBox>,
    );
    expect(screen.getByText("weak")).toBeInTheDocument();
  });
});

describe("Muted", () => {
  it("renders its text", () => {
    render(<Muted>quiet</Muted>);
    expect(screen.getByText("quiet")).toBeInTheDocument();
  });
});

describe("InstallingNote", () => {
  afterEach(() => {
    vi.useRealTimers();
    bridge.invoke.mockReset();
  });

  it("shows nothing when the app is installed", () => {
    render(<InstallingNote />);
    expect(screen.queryByText("The app is being installed")).not.toBeInTheDocument();
  });

  it("shows a spinner with the note while a call waits for the install, and hides it after", async () => {
    vi.useFakeTimers();
    bridge.invoke
      .mockResolvedValueOnce({ installing: true })
      .mockResolvedValueOnce({ settings: 1 });
    render(<InstallingNote />);
    let result: Promise<unknown>;
    await act(async () => {
      result = call("getSettings");
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(screen.getByText("The app is being installed")).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(await result!).toEqual({ settings: 1 });
    expect(screen.queryByText("The app is being installed")).not.toBeInTheDocument();
  });
});
