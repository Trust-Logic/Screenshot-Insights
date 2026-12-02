import React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
  invoke: vi.fn(),
  router: { navigate: vi.fn() },
  realtime: { subscribeGlobal: vi.fn() },
  rovo: { isEnabled: vi.fn(), open: vi.fn() },
  view: { getContext: vi.fn() },
}));
vi.mock("@forge/bridge", () => bridge);

import { SimilarImages } from "../src/SimilarImages";

const match = (over: Record<string, unknown> = {}) => ({
  attachmentId: "a1",
  filename: "mine.png",
  matchAttachmentId: "b1",
  matchFilename: "theirs.png",
  issueKey: "KEY-2",
  summary: "Checkout fails",
  status: "In Progress",
  similarity: 0.93,
  wordOverlap: 0.9,
  verdict: "same",
  sameError: false,
  removed: [],
  added: [],
  alreadyLinked: false,
  ...over,
});
const result = (over: Record<string, unknown> = {}) => ({
  imageCount: 1,
  pending: 0,
  matches: [match()],
  ...over,
});

type Listener = (payload: unknown, error?: Error) => void;
let similar: () => unknown;
let listener: Listener;
let unsubscribe: ReturnType<typeof vi.fn>;
const calls = (name: string) => bridge.invoke.mock.calls.filter((c) => c[0] === name);

beforeEach(() => {
  similar = () => result();
  unsubscribe = vi.fn().mockResolvedValue(undefined);
  bridge.router.navigate.mockReset();
  bridge.rovo.isEnabled.mockReset().mockResolvedValue(false);
  bridge.rovo.open.mockReset().mockResolvedValue(undefined);
  bridge.view.getContext.mockReset().mockResolvedValue({ extension: { issue: { key: "KEY-1" } } });
  bridge.invoke.mockReset().mockImplementation(async (name: string) => {
    if (name === "findSimilar") return similar();
    if (name === "getRealtimeToken") {
      return { channel: "issue-index-KEY-1", token: "TOKEN", expiresAt: Date.now() + 600_000 };
    }
    return undefined;
  });
  bridge.realtime.subscribeGlobal.mockReset().mockImplementation(async (_c, cb: Listener) => {
    listener = cb;
    return { unsubscribe };
  });
});
// the page is subscribed once it asked Forge for the subscription
const subscribed = () => waitFor(() => expect(bridge.realtime.subscribeGlobal).toHaveBeenCalled());
// the event of the indexer: it carries no data, only the type
const issueEvent = () => act(() => listener({ type: "issue" }));
afterEach(() => vi.useRealTimers());

describe("SimilarImages: what is shown", () => {
  it("shows nothing for an issue without screenshots", async () => {
    similar = () => result({ imageCount: 0, matches: [] });
    const { container } = render(<SimilarImages />);
    await waitFor(() => expect(calls("findSimilar")).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByText("Looking for similar documents…")).not.toBeInTheDocument(),
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("is loading until the first answer", () => {
    bridge.invoke.mockImplementation(() => new Promise(() => undefined));
    render(<SimilarImages />);
    expect(screen.getByText("Looking for similar documents…")).toBeInTheDocument();
  });

  it("shows a match: where, what it is called, its status and how close it is", async () => {
    render(<SimilarImages />);
    expect(await screen.findByText("Same page in KEY-2 (93% match)")).toBeInTheDocument();
    expect(screen.getByText(/Checkout fails — theirs\.png/)).toBeInTheDocument();
    expect(screen.getByText("In Progress")).toBeInTheDocument();
  });

  it("calls a match with the same error text by that", async () => {
    similar = () => result({ matches: [match({ sameError: true, verdict: "similar" })] });
    render(<SimilarImages />);
    expect(await screen.findByText("Same error text in KEY-2 (93% match)")).toBeInTheDocument();
  });

  it("calls a weaker match a similar page", async () => {
    similar = () => result({ matches: [match({ verdict: "similar", similarity: 0.88 })] });
    render(<SimilarImages />);
    expect(await screen.findByText("Similar page in KEY-2 (88% match)")).toBeInTheDocument();
  });

  it("lists the words that differ, removed and added", async () => {
    similar = () => result({ matches: [match({ removed: ["billing"], added: ["payments"] })] });
    render(<SimilarImages />);
    expect(await screen.findByText("Changed words: −billing +payments")).toBeInTheDocument();
  });

  it("lists at most 16 changed words", async () => {
    const removed = Array.from({ length: 20 }, (_, i) => `w${i}`);
    similar = () => result({ matches: [match({ removed })] });
    render(<SimilarImages />);
    const text = (await screen.findByText(/Changed words:/)).textContent ?? "";
    expect(text.split(" ").filter((w) => w.startsWith("−"))).toHaveLength(16);
  });

  it("shows no changed words when nothing differs", async () => {
    render(<SimilarImages />);
    await screen.findByText(/Same page in KEY-2/);
    expect(screen.queryByText(/Changed words/)).not.toBeInTheDocument();
  });

  it("says so when there is nothing similar", async () => {
    similar = () => result({ matches: [] });
    render(<SimilarImages />);
    expect(await screen.findByText("No similar documents")).toBeInTheDocument();
  });

  it("shows an error when the lookup fails", async () => {
    bridge.invoke.mockImplementation(async () => {
      throw new Error("boom");
    });
    render(<SimilarImages />);
    expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
    expect(screen.getByText("boom")).toBeInTheDocument();
  });
});

describe("SimilarImages: actions", () => {
  it("opens the other issue", async () => {
    const user = userEvent.setup();
    render(<SimilarImages />);
    await user.click(await screen.findByRole("button", { name: "Open KEY-2" }));
    expect(bridge.router.navigate).toHaveBeenCalledWith("/browse/KEY-2");
  });

  it("links the issues and looks again", async () => {
    const user = userEvent.setup();
    render(<SimilarImages />);
    await user.click(await screen.findByRole("button", { name: "Link as related" }));
    expect(bridge.invoke).toHaveBeenCalledWith("linkIssue", { issueKey: "KEY-2" });
    await waitFor(() => expect(calls("findSimilar")).toHaveLength(2));
  });

  it("shows the link is there once it exists", async () => {
    similar = () => result({ matches: [match({ alreadyLinked: true })] });
    render(<SimilarImages />);
    expect(await screen.findByText("Already linked to this issue")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Link as related" })).not.toBeInTheDocument();
  });

  it("shows why linking failed and keeps the match", async () => {
    const user = userEvent.setup();
    bridge.invoke.mockImplementation(async (name: string) => {
      if (name === "findSimilar") return similar();
      if (name === "linkIssue") throw new Error("Could not link the issues (403)");
      return undefined;
    });
    render(<SimilarImages />);
    await user.click(await screen.findByRole("button", { name: "Link as related" }));
    expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
    expect(screen.getByText("Could not link the issues (403)")).toBeInTheDocument();
    expect(screen.getByText(/Same page in KEY-2/)).toBeInTheDocument();
  });
});

describe("SimilarImages: screenshots that are not indexed yet", () => {
  it("tells that new screenshots are being read, and starts the indexing once", async () => {
    similar = () => result({ pending: 2, matches: [] });
    render(<SimilarImages />);
    expect(await screen.findByText("Reading new documents and screenshots…")).toBeInTheDocument();
    expect(screen.getByText(/2 image\(s\) of this issue are being read/)).toBeInTheDocument();
    await waitFor(() => expect(calls("scanIssue")).toHaveLength(1));
    expect(screen.queryByText("No similar documents")).not.toBeInTheDocument();
  });

  it("does not start the indexing when nothing is pending", async () => {
    render(<SimilarImages />);
    await screen.findByText(/Same page/);
    expect(calls("scanIssue")).toHaveLength(0);
  });

  it("scans again on request", async () => {
    const user = userEvent.setup();
    similar = () => result({ pending: 1, matches: [] });
    render(<SimilarImages />);
    await waitFor(() => expect(calls("scanIssue")).toHaveLength(1));
    await user.click(await screen.findByRole("button", { name: "Scan now" }));
    await waitFor(() => expect(calls("scanIssue")).toHaveLength(2));
  });

  it("shows an error when the scan fails", async () => {
    const user = userEvent.setup();
    similar = () => result({ pending: 1, matches: [] });
    render(<SimilarImages />);
    await waitFor(() => expect(calls("scanIssue")).toHaveLength(1));
    bridge.invoke.mockImplementation(async (name: string) => {
      if (name === "scanIssue") throw new Error("queue unavailable");
      return similar();
    });
    await user.click(await screen.findByRole("button", { name: "Scan now" }));
    expect(await screen.findByText("queue unavailable")).toBeInTheDocument();
  });
});

describe("SimilarImages: the event of this issue (no polling)", () => {
  it("subscribes to the channel of this issue with the token it was given", async () => {
    render(<SimilarImages />);
    await subscribed();
    expect(calls("getRealtimeToken")).toHaveLength(1);
    expect(bridge.realtime.subscribeGlobal).toHaveBeenCalledWith(
      "issue-index-KEY-1",
      expect.any(Function),
      { token: "TOKEN" },
    );
  });

  it("looks again when the event says the screenshots are indexed, and shows the match", async () => {
    similar = () => result({ pending: 1, matches: [] });
    render(<SimilarImages />);
    expect(await screen.findByText("Reading new documents and screenshots…")).toBeInTheDocument();
    await subscribed();

    similar = () => result({ pending: 0 });
    issueEvent();
    expect(await screen.findByText(/Same page in KEY-2/)).toBeInTheDocument();
    expect(screen.queryByText("Reading new documents and screenshots…")).not.toBeInTheDocument();
    expect(calls("findSimilar")).toHaveLength(2);
  });

  it("shows a match that appeared later, when a related screenshot was indexed in another issue", async () => {
    // the indexer sends the event to this issue because the new screenshot matches one of ours
    similar = () => result({ matches: [] });
    render(<SimilarImages />);
    expect(await screen.findByText("No similar documents")).toBeInTheDocument();
    await subscribed();

    similar = () => result();
    issueEvent();
    expect(await screen.findByText(/Same page in KEY-2/)).toBeInTheDocument();
    expect(screen.queryByText("No similar documents")).not.toBeInTheDocument();
  });

  it("looks at once, with no delay", async () => {
    vi.useFakeTimers();
    render(<SimilarImages />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    issueEvent();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(calls("findSimilar")).toHaveLength(2);
  });

  it("asks once for every event", async () => {
    render(<SimilarImages />);
    await screen.findByText(/Same page in KEY-2/);
    await subscribed();
    issueEvent();
    issueEvent();
    await waitFor(() => expect(calls("findSimilar")).toHaveLength(3));
  });

  it("starts the indexing only once, even if the screenshots stay pending across events", async () => {
    similar = () => result({ pending: 1, matches: [] });
    render(<SimilarImages />);
    await waitFor(() => expect(calls("scanIssue")).toHaveLength(1));
    await subscribed();
    issueEvent();
    issueEvent();
    await waitFor(() => expect(calls("findSimilar")).toHaveLength(3));
    expect(calls("scanIssue")).toHaveLength(1);
  });

  it.each([
    ["Forge's SUBSCRIPTION_STARTED", "SUBSCRIPTION_STARTED"],
    ["an event of another type", { type: "admin" }],
    ["text that is not JSON", "hello"],
    ["null", null],
  ])("does not look again for %s", async (_name, payload) => {
    render(<SimilarImages />);
    await screen.findByText(/Same page in KEY-2/);
    await subscribed();
    expect(() => act(() => listener(payload))).not.toThrow();
    expect(calls("findSimilar")).toHaveLength(1);
  });

  it("never looks by itself: one question at the start, then only events, however long it waits", async () => {
    vi.useFakeTimers();
    similar = () => result({ pending: 1, matches: [] });
    render(<SimilarImages />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    });
    expect(calls("findSimilar")).toHaveLength(1);
  });

  it("works without the realtime events when no token can be had", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    bridge.invoke.mockImplementation(async (name: string) => {
      if (name === "findSimilar") return similar();
      if (name === "getRealtimeToken") throw new Error("You cannot see this issue");
      return undefined;
    });
    render(<SimilarImages />);
    expect(await screen.findByText(/Same page in KEY-2/)).toBeInTheDocument();
    expect(bridge.realtime.subscribeGlobal).not.toHaveBeenCalled();
  });

  it("ends the subscription when the panel is closed", async () => {
    const { unmount } = render(<SimilarImages />);
    await screen.findByText(/Same page in KEY-2/);
    await subscribed();
    unmount();
    await waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(1));
  });
});

describe("SimilarImages: Ask Rovo", () => {
  const ask = () => screen.findByRole("button", { name: "Ask Rovo" });

  it("has no button when Rovo is not enabled", async () => {
    render(<SimilarImages />);
    await screen.findByText("Same page in KEY-2 (93% match)");
    expect(screen.queryByRole("button", { name: "Ask Rovo" })).not.toBeInTheDocument();
  });

  it("asks the agent about this issue", async () => {
    bridge.rovo.isEnabled.mockResolvedValue(true);
    render(<SimilarImages />);
    await userEvent.click(await ask());
    expect(bridge.rovo.open).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "Find issues with documents or screenshots similar to those of KEY-1",
      }),
    );
  });

  it("asks about 'this issue' when the context has no key", async () => {
    bridge.rovo.isEnabled.mockResolvedValue(true);
    bridge.view.getContext.mockResolvedValue({});
    render(<SimilarImages />);
    await userEvent.click(await ask());
    expect(bridge.rovo.open).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "Find issues with documents or screenshots similar to those of this issue",
      }),
    );
  });

  it("asks about 'this issue' when the context cannot be read", async () => {
    bridge.rovo.isEnabled.mockResolvedValue(true);
    bridge.view.getContext.mockRejectedValue(new Error("no context"));
    render(<SimilarImages />);
    await userEvent.click(await ask());
    expect(bridge.rovo.open).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: expect.stringContaining("this issue") }),
    );
  });

  it("is also there when nothing similar was found", async () => {
    bridge.rovo.isEnabled.mockResolvedValue(true);
    similar = () => result({ matches: [] });
    render(<SimilarImages />);
    await screen.findByText("No similar documents");
    expect(await ask()).toBeInTheDocument();
  });

  it("is not there for an issue without screenshots", async () => {
    bridge.rovo.isEnabled.mockResolvedValue(true);
    similar = () => result({ imageCount: 0, matches: [] });
    const { container } = render(<SimilarImages />);
    await waitFor(() => expect(calls("findSimilar")).toHaveLength(1));
    expect(container).toBeEmptyDOMElement();
  });
});
