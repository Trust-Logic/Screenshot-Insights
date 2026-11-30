import React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
  invoke: vi.fn(),
  realtime: { subscribeGlobal: vi.fn() },
}));
vi.mock("@forge/bridge", () => bridge);

import { IndexProgress } from "../src/IndexProgress";

type Listener = (payload: unknown, error?: Error) => void;
const progress = (over: Record<string, unknown> = {}) => ({
  indexed: 40,
  pending: 8,
  failed: 2,
  status: "indexing",
  at: "2026-11-30T12:00:00.000Z",
  ...over,
});

let listener: Listener;
let unsubscribe: ReturnType<typeof vi.fn>;
let snapshot: Record<string, unknown>;
let tokenResult: () => unknown;

beforeEach(() => {
  snapshot = progress();
  tokenResult = () => ({
    channel: "index-progress",
    token: "TOKEN",
    expiresAt: Date.now() + 600_000,
  });
  unsubscribe = vi.fn().mockResolvedValue(undefined);
  bridge.invoke.mockReset().mockImplementation(async (name: string) => {
    if (name === "getProgress") return snapshot;
    if (name === "getRealtimeToken") return tokenResult();
    if (name === "startIndexing") return { started: true };
    throw new Error(`unexpected ${name}`);
  });
  bridge.realtime.subscribeGlobal.mockReset().mockImplementation(async (_channel, cb: Listener) => {
    listener = cb;
    return { unsubscribe };
  });
});
afterEach(() => vi.useRealTimers());

const calls = (name: string) => bridge.invoke.mock.calls.filter((c) => c[0] === name).length;
const live = () => screen.findByText("Live");

describe("IndexProgress: the first snapshot", () => {
  it("shows the counts and the percentage straight from the tables", async () => {
    render(<IndexProgress />);
    expect(await screen.findByText(/40 indexed · 8 waiting · 2 failed · 84%/)).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
  });

  it("is loading until the snapshot arrives", () => {
    bridge.invoke.mockImplementation(() => new Promise(() => undefined));
    render(<IndexProgress />);
    expect(screen.getByText("Loading the indexing progress…")).toBeInTheDocument();
  });

  it.each([
    ["scanning", "Scanning issues"],
    ["indexing", "Indexing"],
    ["idle", "Up to date"],
  ])("names the status %s", async (status, label) => {
    snapshot = progress({ status });
    render(<IndexProgress />);
    expect(await screen.findByText(label)).toBeInTheDocument();
  });

  it("shows no percentage when there is nothing to index", async () => {
    snapshot = progress({ indexed: 0, pending: 0, failed: 0, status: "idle" });
    render(<IndexProgress />);
    expect(await screen.findByText(/0 indexed · 0 waiting · 0 failed/)).toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });

  it("shows an error when the snapshot cannot be loaded", async () => {
    bridge.invoke.mockImplementation(async (name: string) => {
      if (name === "getProgress")
        throw new Error("Only Jira administrators can change these settings");
      return tokenResult();
    });
    render(<IndexProgress />);
    expect(await screen.findByText("Could not load the indexing progress")).toBeInTheDocument();
    expect(screen.getByText(/Only Jira administrators/)).toBeInTheDocument();
  });
});

describe("IndexProgress: errors and a stalled job", () => {
  const failure = (over: Record<string, unknown> = {}) => ({
    job: "batch",
    at: "2026-11-30T19:37:48.000Z",
    message: "SQL_EXECUTION_ERROR: Unknown SQL execution error (syntax error near '?')",
    ...over,
  });

  it("shows the last error of a background job in red, with the reason", async () => {
    snapshot = progress({ lastError: failure() });
    render(<IndexProgress />);
    expect(await screen.findByText("Last error")).toBeInTheDocument();
    expect(screen.getByText(/An indexing batch failed on/)).toBeInTheDocument();
    expect(screen.getByText(/syntax error near '\?'/)).toBeInTheDocument();
  });

  it("names the scan when the scan failed", async () => {
    snapshot = progress({
      lastError: failure({ job: "scan", message: "Failed to search issues: 400" }),
    });
    render(<IndexProgress />);
    expect(await screen.findByText(/The scan failed on/)).toBeInTheDocument();
    expect(screen.getByText(/Failed to search issues: 400/)).toBeInTheDocument();
  });

  it("shows no error when none was recorded", async () => {
    snapshot = progress({ lastError: null });
    render(<IndexProgress />);
    await screen.findByText(/40 indexed/);
    expect(screen.queryByText("Last error")).not.toBeInTheDocument();
  });

  it("shows no error for a snapshot from an older version without the field", async () => {
    render(<IndexProgress />);
    await screen.findByText(/40 indexed/);
    expect(screen.queryByText("Last error")).not.toBeInTheDocument();
  });

  it("shows an error that arrives as a live event, and removes it after the next success", async () => {
    render(<IndexProgress />);
    await live();
    act(() => listener(progress({ status: "stalled", lastError: failure() })));
    expect(await screen.findByText("Last error")).toBeInTheDocument();
    act(() => listener(progress({ status: "indexing", lastError: null })));
    await waitFor(() => expect(screen.queryByText("Last error")).not.toBeInTheDocument());
  });

  it("keeps an unreadable time as it is", async () => {
    snapshot = progress({ lastError: failure({ at: "yesterday" }) });
    render(<IndexProgress />);
    expect(await screen.findByText(/failed on yesterday:/)).toBeInTheDocument();
  });

  it("says the indexing has stopped, and what to do, instead of a forever 'Indexing'", async () => {
    snapshot = progress({ status: "stalled", pending: 5 });
    render(<IndexProgress />);
    expect(await screen.findByText("Stalled")).toBeInTheDocument();
    expect(screen.getByText("Indexing has stopped")).toBeInTheDocument();
    expect(
      screen.getByText(/5 screenshot\(s\) are waiting, but no indexing batch is running/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Press Index now to continue/)).toBeInTheDocument();
    expect(screen.queryByText("Indexing")).not.toBeInTheDocument();
  });

  it("does not warn about a stop while the job is running", async () => {
    render(<IndexProgress />);
    await screen.findByText(/40 indexed/);
    expect(screen.queryByText("Indexing has stopped")).not.toBeInTheDocument();
  });

  it("goes back to normal when a live event says it is indexing again", async () => {
    snapshot = progress({ status: "stalled" });
    render(<IndexProgress />);
    await screen.findByText("Indexing has stopped");
    act(() => listener(progress({ status: "indexing" })));
    await waitFor(() => expect(screen.queryByText("Indexing has stopped")).not.toBeInTheDocument());
    expect(screen.getByText("Indexing")).toBeInTheDocument();
  });
});

describe("IndexProgress: Index now", () => {
  it("starts the scan at once and says so", async () => {
    const user = userEvent.setup();
    render(<IndexProgress />);
    await user.click(await screen.findByRole("button", { name: "Index now" }));
    expect(bridge.invoke).toHaveBeenCalledWith("startIndexing", undefined);
    expect(await screen.findByText("Indexing started")).toBeInTheDocument();
    expect(screen.queryByText("Could not start the indexing")).not.toBeInTheDocument();
  });

  it("shows why the scan could not be started", async () => {
    const user = userEvent.setup();
    bridge.invoke.mockImplementation(async (name: string) => {
      if (name === "startIndexing")
        throw new Error("Only Jira administrators can change these settings");
      if (name === "getProgress") return snapshot;
      return tokenResult();
    });
    render(<IndexProgress />);
    await user.click(await screen.findByRole("button", { name: "Index now" }));
    expect(await screen.findByText("Could not start the indexing")).toBeInTheDocument();
    expect(screen.getByText(/Only Jira administrators/)).toBeInTheDocument();
    expect(screen.queryByText("Indexing started")).not.toBeInTheDocument();
  });

  it("clears the earlier message when it is started again", async () => {
    const user = userEvent.setup();
    let fail = true;
    bridge.invoke.mockImplementation(async (name: string) => {
      if (name === "startIndexing" && fail) throw new Error("queue busy");
      if (name === "getProgress") return snapshot;
      return tokenResult();
    });
    render(<IndexProgress />);
    await user.click(await screen.findByRole("button", { name: "Index now" }));
    await screen.findByText("queue busy");
    fail = false;
    await user.click(screen.getByRole("button", { name: "Index now" }));
    expect(await screen.findByText("Indexing started")).toBeInTheDocument();
    expect(screen.queryByText("queue busy")).not.toBeInTheDocument();
  });

  it("keeps the progress live after the scan was started", async () => {
    const user = userEvent.setup();
    render(<IndexProgress />);
    await live();
    await user.click(screen.getByRole("button", { name: "Index now" }));
    await screen.findByText("Indexing started");
    act(() => listener(progress({ indexed: 41, pending: 7, failed: 2, status: "scanning" })));
    expect(await screen.findByText("Scanning issues")).toBeInTheDocument();
    expect(screen.getByText(/41 indexed · 7 waiting/)).toBeInTheDocument();
  });

  it("is not offered when the progress could not be loaded", async () => {
    bridge.invoke.mockImplementation(async (name: string) => {
      if (name === "getProgress") throw new Error("denied");
      return tokenResult();
    });
    render(<IndexProgress />);
    await screen.findByText("Could not load the indexing progress");
    expect(screen.queryByRole("button", { name: "Index now" })).not.toBeInTheDocument();
  });
});

describe("IndexProgress: live events", () => {
  it("subscribes to the channel with the token the administrator was given", async () => {
    render(<IndexProgress />);
    await live();
    expect(bridge.realtime.subscribeGlobal).toHaveBeenCalledWith(
      "index-progress",
      expect.any(Function),
      { token: "TOKEN" },
    );
  });

  it("updates the counts when an event arrives", async () => {
    render(<IndexProgress />);
    await live();
    act(() => listener(progress({ indexed: 49, pending: 1, failed: 0, status: "indexing" })));
    expect(await screen.findByText(/49 indexed · 1 waiting · 0 failed · 98%/)).toBeInTheDocument();
  });

  it("accepts an event sent as JSON text", async () => {
    render(<IndexProgress />);
    await live();
    act(() =>
      listener(JSON.stringify(progress({ indexed: 50, pending: 0, failed: 0, status: "idle" }))),
    );
    expect(await screen.findByText(/50 indexed · 0 waiting · 0 failed · 100%/)).toBeInTheDocument();
    expect(screen.getByText("Up to date")).toBeInTheDocument();
  });

  it("is not thrown by Forge's control message SUBSCRIPTION_STARTED, and takes it as a working connection", async () => {
    snapshot = progress();
    render(<IndexProgress />);
    await live();
    act(() => listener("Updating"));
    expect(() => act(() => listener("SUBSCRIPTION_STARTED"))).not.toThrow();
    expect(screen.getByText(/40 indexed · 8 waiting · 2 failed/)).toBeInTheDocument();
    expect(screen.getByText("Live")).toBeInTheDocument();
  });

  it("shows Live as soon as Forge says the subscription started, before any snapshot", async () => {
    bridge.realtime.subscribeGlobal.mockImplementation(async (_channel, cb: Listener) => {
      listener = cb;
      return { unsubscribe };
    });
    render(<IndexProgress />);
    await screen.findByText(/40 indexed/);
    act(() => listener({}, new Error("lost")));
    await screen.findByText("Updating every 30 s");
    act(() => listener("SUBSCRIPTION_STARTED"));
    expect(await live()).toBeInTheDocument();
  });

  it.each([
    ["text that is not JSON", "hello"],
    ["JSON that is not a snapshot", JSON.stringify({ hello: "world" })],
    ["an object without the counts", { status: "idle" }],
    ["a snapshot with a count that is not a number", progress({ indexed: "many" })],
    ["a number", 42],
    ["null", null],
  ])("ignores %s without changing the progress", async (_name, payload) => {
    render(<IndexProgress />);
    await live();
    expect(() => act(() => listener(payload))).not.toThrow();
    expect(screen.getByText(/40 indexed · 8 waiting · 2 failed/)).toBeInTheDocument();
  });

  it("falls back to polling when the subscription reports an error, and logs the error", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(<IndexProgress />);
    await live();
    act(() => listener({}, new Error("connection lost")));
    expect(await screen.findByText("Updating every 30 s")).toBeInTheDocument();
    expect(error).toHaveBeenCalledWith("The progress subscription failed:", expect.any(Error));
  });

  it("goes live again after the next event", async () => {
    render(<IndexProgress />);
    await live();
    act(() => listener({}, new Error("lost")));
    await screen.findByText("Updating every 30 s");
    act(() => listener(progress()));
    expect(await live()).toBeInTheDocument();
  });

  it("polls the snapshot every 30 s without a live connection", async () => {
    bridge.realtime.subscribeGlobal.mockRejectedValue(new Error("no realtime"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.useFakeTimers();
    render(<IndexProgress />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("Updating every 30 s")).toBeInTheDocument();
    expect(calls("getProgress")).toBe(1);

    snapshot = progress({ indexed: 45, pending: 3, failed: 2 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(calls("getProgress")).toBe(2);
    expect(screen.getByText(/45 indexed · 3 waiting/)).toBeInTheDocument();
  });

  it("does not poll while the connection is live", async () => {
    vi.useFakeTimers();
    render(<IndexProgress />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("Live")).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_000);
    });
    expect(calls("getProgress")).toBe(1);
  });

  it("keeps the snapshot and polls when no token can be had", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    bridge.invoke.mockImplementation(async (name: string) => {
      if (name === "getProgress") return snapshot;
      throw new Error("Only Jira administrators can change these settings");
    });
    render(<IndexProgress />);
    expect(await screen.findByText("Updating every 30 s")).toBeInTheDocument();
    expect(screen.getByText(/40 indexed/)).toBeInTheDocument();
    expect(bridge.realtime.subscribeGlobal).not.toHaveBeenCalled();
  });
});

describe("IndexProgress: the token", () => {
  const renewalAfter = async (expiresAt: unknown, waitMs: number) => {
    vi.useFakeTimers();
    tokenResult = () => ({ channel: "index-progress", token: "TOKEN", expiresAt });
    render(<IndexProgress />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(waitMs);
    });
  };

  it("is renewed a minute before it expires: the old subscription ends, a new token is asked for", async () => {
    await renewalAfter(Date.now() + 180_000, 121_000);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(calls("getRealtimeToken")).toBe(2);
    expect(bridge.realtime.subscribeGlobal).toHaveBeenCalledTimes(2);
  });

  it("is not renewed before that", async () => {
    await renewalAfter(Date.now() + 180_000, 100_000);
    expect(calls("getRealtimeToken")).toBe(1);
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it("understands an expiry given in epoch seconds", async () => {
    await renewalAfter(Math.floor(Date.now() / 1000) + 180, 121_000);
    expect(calls("getRealtimeToken")).toBe(2);
  });

  it("understands an expiry given as an ISO date", async () => {
    await renewalAfter(new Date(Date.now() + 180_000).toISOString(), 121_000);
    expect(calls("getRealtimeToken")).toBe(2);
  });

  it("is renewed after ten minutes when the expiry cannot be read", async () => {
    await renewalAfter("not a date", 9 * 60_000 - 1000);
    expect(calls("getRealtimeToken")).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(calls("getRealtimeToken")).toBe(2);
  });
});

describe("IndexProgress: leaving the page", () => {
  it("ends the subscription when the page is closed", async () => {
    const { unmount } = render(<IndexProgress />);
    await live();
    unmount();
    await waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(1));
  });

  it("does not subscribe when the page was closed before the token arrived", async () => {
    let release: (value: unknown) => void = () => undefined;
    bridge.invoke.mockImplementation(async (name: string) => {
      if (name === "getProgress") return snapshot;
      return new Promise((resolve) => (release = resolve));
    });
    const { unmount } = render(<IndexProgress />);
    await screen.findByText(/40 indexed/);
    unmount();
    await act(async () =>
      release({ channel: "index-progress", token: "T", expiresAt: Date.now() + 600_000 }),
    );
    expect(bridge.realtime.subscribeGlobal).not.toHaveBeenCalled();
  });

  it("ends a subscription that finished connecting after the page was closed", async () => {
    let finish: (sub: { unsubscribe: () => Promise<void> }) => void = () => undefined;
    bridge.realtime.subscribeGlobal.mockImplementation(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const { unmount } = render(<IndexProgress />);
    await screen.findByText(/40 indexed/);
    await waitFor(() => expect(bridge.realtime.subscribeGlobal).toHaveBeenCalled());
    unmount();
    await act(async () => finish({ unsubscribe }));
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
