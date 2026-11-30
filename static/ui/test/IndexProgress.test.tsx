import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  lastError: null,
  at: "2026-11-30T12:00:00.000Z",
  ...over,
});
const idle = () => progress({ status: "idle" });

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
// the page is subscribed once it asked Forge for the subscription
const subscribed = () => waitFor(() => expect(bridge.realtime.subscribeGlobal).toHaveBeenCalled());
// the event of the jobs: it carries no data, only the type
const adminEvent = () => act(() => listener({ type: "admin" }));
const settle = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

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
    bridge.invoke.mockImplementation(async () => {
      throw new Error("Only Jira administrators can change these settings");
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
    message: "An SQL query failed",
    ...over,
  });

  it("shows the last error of a background job in red, with the reason", async () => {
    snapshot = progress({ lastError: failure() });
    render(<IndexProgress />);
    expect(await screen.findByText("Last error")).toBeInTheDocument();
    expect(screen.getByText(/An indexing batch failed on/)).toBeInTheDocument();
    expect(screen.getByText(/An SQL query failed/)).toBeInTheDocument();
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
    render(<IndexProgress />);
    await screen.findByText(/40 indexed/);
    expect(screen.queryByText("Last error")).not.toBeInTheDocument();
  });

  it("shows an error that arrives with an event, and removes it after the next success", async () => {
    render(<IndexProgress />);
    await subscribed();
    snapshot = progress({ status: "stalled", lastError: failure() });
    adminEvent();
    expect(await screen.findByText("Last error")).toBeInTheDocument();
    snapshot = progress({ status: "indexing", lastError: null, at: "2026-11-30T12:01:00.000Z" });
    adminEvent();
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

  it("goes back to normal when the next state says it is indexing again", async () => {
    snapshot = progress({ status: "stalled" });
    render(<IndexProgress />);
    await screen.findByText("Indexing has stopped");
    await subscribed();
    snapshot = progress({ status: "indexing", at: "2026-11-30T12:01:00.000Z" });
    adminEvent();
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
      return snapshot;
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
      return snapshot;
    });
    render(<IndexProgress />);
    await user.click(await screen.findByRole("button", { name: "Index now" }));
    await screen.findByText("queue busy");
    fail = false;
    await user.click(screen.getByRole("button", { name: "Index now" }));
    expect(await screen.findByText("Indexing started")).toBeInTheDocument();
    expect(screen.queryByText("queue busy")).not.toBeInTheDocument();
  });

  it("is not offered when the progress could not be loaded", async () => {
    bridge.invoke.mockImplementation(async () => {
      throw new Error("denied");
    });
    render(<IndexProgress />);
    await screen.findByText("Could not load the indexing progress");
    expect(screen.queryByRole("button", { name: "Index now" })).not.toBeInTheDocument();
  });
});

describe("IndexProgress: the admin event", () => {
  it("subscribes to the channel with the token the administrator was given", async () => {
    render(<IndexProgress />);
    await subscribed();
    expect(calls("getRealtimeToken")).toBe(1);
    expect(bridge.realtime.subscribeGlobal).toHaveBeenCalledWith(
      "index-progress",
      expect.any(Function),
      { token: "TOKEN" },
    );
  });

  it("asks for the state when an admin event arrives, and shows it", async () => {
    render(<IndexProgress />);
    await screen.findByText(/40 indexed/);
    await subscribed();
    const before = calls("getProgress");
    snapshot = progress({ indexed: 49, pending: 1, failed: 0, at: "2026-11-30T12:05:00.000Z" });
    adminEvent();
    expect(await screen.findByText(/49 indexed · 1 waiting · 0 failed · 98%/)).toBeInTheDocument();
    expect(calls("getProgress")).toBe(before + 1);
  });

  it("takes nothing from the event itself: the numbers come from the resolver", async () => {
    render(<IndexProgress />);
    await screen.findByText(/40 indexed/);
    await subscribed();
    act(() => listener({ type: "admin", indexed: 999, pending: 999, failed: 999, status: "idle" }));
    await waitFor(() => expect(calls("getProgress")).toBeGreaterThanOrEqual(2));
    expect(screen.getByText(/40 indexed · 8 waiting · 2 failed/)).toBeInTheDocument();
    expect(screen.queryByText(/999/)).not.toBeInTheDocument();
  });

  it("accepts the event sent as JSON text", async () => {
    render(<IndexProgress />);
    await screen.findByText(/40 indexed/);
    await subscribed();
    snapshot = progress({
      indexed: 50,
      pending: 0,
      failed: 0,
      status: "idle",
      at: "2026-11-30T12:05:00.000Z",
    });
    act(() => listener(JSON.stringify({ type: "admin" })));
    expect(await screen.findByText(/50 indexed · 0 waiting · 0 failed · 100%/)).toBeInTheDocument();
    expect(screen.getByText("Up to date")).toBeInTheDocument();
  });

  it.each([
    ["Forge's SUBSCRIPTION_STARTED", "SUBSCRIPTION_STARTED"],
    ["text that is not JSON", "hello"],
    ["an event of another type", { type: "other" }],
    ["an object without a type", { hello: "world" }],
    ["JSON text of another type", JSON.stringify({ type: "other" })],
    ["a number", 42],
    ["null", null],
  ])("does not ask for the state for %s, and does not throw", async (_name, payload) => {
    render(<IndexProgress />);
    await screen.findByText(/40 indexed/);
    await subscribed();
    const before = calls("getProgress");
    expect(() => act(() => listener(payload))).not.toThrow();
    expect(calls("getProgress")).toBe(before);
    expect(screen.getByText(/40 indexed · 8 waiting · 2 failed/)).toBeInTheDocument();
  });

  it("says Connected, not Live, until an admin event has really arrived", async () => {
    snapshot = idle();
    render(<IndexProgress />);
    await subscribed();
    expect(await screen.findByText("Connected")).toBeInTheDocument();
    expect(screen.queryByText("Live")).not.toBeInTheDocument();
    adminEvent();
    expect(await screen.findByText("Live")).toBeInTheDocument();
  });

  it("takes Forge's SUBSCRIPTION_STARTED as a working connection, but not yet as Live", async () => {
    snapshot = idle();
    render(<IndexProgress />);
    await screen.findByText(/40 indexed/);
    await subscribed();
    act(() => listener({}, new Error("lost")));
    await screen.findByText("Not connected");
    act(() => listener("SUBSCRIPTION_STARTED"));
    expect(await screen.findByText("Connected")).toBeInTheDocument();
    expect(screen.queryByText("Live")).not.toBeInTheDocument();
  });

  it("says Not connected when the subscription reports an error, and logs the error", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(<IndexProgress />);
    await subscribed();
    act(() => listener({}, new Error("connection lost")));
    expect(await screen.findByText("Not connected")).toBeInTheDocument();
    expect(error).toHaveBeenCalledWith("The progress subscription failed:", expect.any(Error));
  });

  it("goes live again after the next admin event", async () => {
    render(<IndexProgress />);
    await subscribed();
    act(() => listener({}, new Error("lost")));
    await screen.findByText("Not connected");
    adminEvent();
    expect(await screen.findByText("Live")).toBeInTheDocument();
  });

  it("keeps the snapshot and says Not connected when no token can be had", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    bridge.invoke.mockImplementation(async (name: string) => {
      if (name === "getProgress") return snapshot;
      throw new Error("Only Jira administrators can change these settings");
    });
    render(<IndexProgress />);
    expect(await screen.findByText("Not connected")).toBeInTheDocument();
    expect(screen.getByText(/40 indexed/)).toBeInTheDocument();
    expect(bridge.realtime.subscribeGlobal).not.toHaveBeenCalled();
  });

  it("keeps the snapshot and says Not connected when the subscription cannot be made", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    bridge.realtime.subscribeGlobal.mockRejectedValue(new Error("no realtime"));
    render(<IndexProgress />);
    expect(await screen.findByText("Not connected")).toBeInTheDocument();
    expect(screen.getByText(/40 indexed/)).toBeInTheDocument();
  });
});

describe("IndexProgress: no polling, only the events", () => {
  const quiet = async () => {
    vi.useFakeTimers();
    render(<IndexProgress />);
    await settle(0);
    expect(calls("getProgress")).toBe(1);
  };

  it("asks for the state once at first, and then never by itself, whatever the status", async () => {
    // a running job: the old polling would have asked every 5 s
    await quiet();
    await settle(10 * 60_000);
    expect(calls("getProgress")).toBe(1);
  });

  it("does not ask by itself when the page is not connected either", async () => {
    snapshot = idle();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    bridge.realtime.subscribeGlobal.mockRejectedValue(new Error("no realtime"));
    await quiet();
    expect(screen.getByText("Not connected")).toBeInTheDocument();
    await settle(10 * 60_000);
    expect(calls("getProgress")).toBe(1);
  });

  it("does not ask by itself after Index now: the events of the job do it", async () => {
    snapshot = idle();
    await quiet();
    fireEvent.click(screen.getByRole("button", { name: "Index now" }));
    await settle(0);
    expect(calls("startIndexing")).toBe(1);
    await settle(10 * 60_000);
    expect(calls("getProgress")).toBe(1);
  });

  it("asks once for every event that arrives during the progress", async () => {
    await quiet();
    for (const indexed of [41, 42, 43]) {
      snapshot = progress({ indexed, at: `2026-11-30T12:0${indexed - 40}:00.000Z` });
      adminEvent();
      await settle(0);
    }
    expect(calls("getProgress")).toBe(4);
    expect(screen.getByText(/43 indexed/)).toBeInTheDocument();
  });

  it("does not let an older snapshot replace a newer one", async () => {
    vi.useRealTimers();
    snapshot = progress({ indexed: 49, pending: 1, at: "2026-11-30T12:05:00.000Z" });
    render(<IndexProgress />);
    await screen.findByText(/49 indexed · 1 waiting/);
    await subscribed();
    // the next answer is older (a slow request that finished late)
    snapshot = progress({ indexed: 40, pending: 8, at: "2026-11-30T12:00:00.000Z" });
    adminEvent();
    await waitFor(() => expect(calls("getProgress")).toBeGreaterThanOrEqual(2));
    expect(screen.getByText(/49 indexed · 1 waiting/)).toBeInTheDocument();
  });
});

describe("IndexProgress: the token", () => {
  const renewalAfter = async (expiresAt: unknown, waitMs: number) => {
    vi.useFakeTimers();
    tokenResult = () => ({ channel: "index-progress", token: "TOKEN", expiresAt });
    render(<IndexProgress />);
    await settle(0);
    await settle(waitMs);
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
    await settle(2000);
    expect(calls("getRealtimeToken")).toBe(2);
  });

  it("is renewed with the same kind of subscription, so the events keep coming", async () => {
    await renewalAfter(Date.now() + 180_000, 121_000);
    const second = bridge.realtime.subscribeGlobal.mock.calls[1];
    expect(second[0]).toBe("index-progress");
    expect(second[2]).toEqual({ token: "TOKEN" });
    act(() => listener({ type: "admin" }));
    await settle(0);
    expect(calls("getProgress")).toBe(2);
  });
});

describe("IndexProgress: leaving the page", () => {
  it("ends the subscription when the page is closed", async () => {
    const { unmount } = render(<IndexProgress />);
    await subscribed();
    await screen.findByText(/40 indexed/);
    await waitFor(() => expect(bridge.realtime.subscribeGlobal).toHaveBeenCalled());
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
    await subscribed();
    unmount();
    await act(async () => finish({ unsubscribe }));
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
