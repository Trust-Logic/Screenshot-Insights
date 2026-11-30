import React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), router: { navigate: vi.fn() } }));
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

let similar: () => unknown;
const calls = (name: string) => bridge.invoke.mock.calls.filter((c) => c[0] === name);

beforeEach(() => {
  similar = () => result();
  bridge.router.navigate.mockReset();
  bridge.invoke.mockReset().mockImplementation(async (name: string) => {
    if (name === "findSimilar") return similar();
    return undefined;
  });
});
afterEach(() => vi.useRealTimers());

describe("SimilarImages: what is shown", () => {
  it("shows nothing for an issue without screenshots", async () => {
    similar = () => result({ imageCount: 0, matches: [] });
    const { container } = render(<SimilarImages />);
    await waitFor(() => expect(calls("findSimilar")).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByText("Looking for similar screenshots…")).not.toBeInTheDocument(),
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("is loading until the first answer", () => {
    bridge.invoke.mockImplementation(() => new Promise(() => undefined));
    render(<SimilarImages />);
    expect(screen.getByText("Looking for similar screenshots…")).toBeInTheDocument();
  });

  it("shows a match: where, what it is called, its status and how close it is", async () => {
    render(<SimilarImages />);
    expect(await screen.findByText("Same screen in KEY-2 (93% match)")).toBeInTheDocument();
    expect(screen.getByText(/Checkout fails — theirs\.png/)).toBeInTheDocument();
    expect(screen.getByText("In Progress")).toBeInTheDocument();
  });

  it("calls a match with the same error text by that", async () => {
    similar = () => result({ matches: [match({ sameError: true, verdict: "similar" })] });
    render(<SimilarImages />);
    expect(await screen.findByText("Same error text in KEY-2 (93% match)")).toBeInTheDocument();
  });

  it("calls a weaker match a similar screen", async () => {
    similar = () => result({ matches: [match({ verdict: "similar", similarity: 0.88 })] });
    render(<SimilarImages />);
    expect(await screen.findByText("Similar screen in KEY-2 (88% match)")).toBeInTheDocument();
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
    await screen.findByText(/Same screen in KEY-2/);
    expect(screen.queryByText(/Changed words/)).not.toBeInTheDocument();
  });

  it("says so when there is nothing similar", async () => {
    similar = () => result({ matches: [] });
    render(<SimilarImages />);
    expect(await screen.findByText("No similar screenshots")).toBeInTheDocument();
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
    expect(screen.getByText(/Same screen in KEY-2/)).toBeInTheDocument();
  });
});

describe("SimilarImages: screenshots that are not indexed yet", () => {
  it("tells that new screenshots are being read, and starts the indexing once", async () => {
    similar = () => result({ pending: 2, matches: [] });
    render(<SimilarImages />);
    expect(await screen.findByText("Reading new screenshots…")).toBeInTheDocument();
    expect(screen.getByText(/2 image\(s\) of this issue are being read/)).toBeInTheDocument();
    await waitFor(() => expect(calls("scanIssue")).toHaveLength(1));
    expect(screen.queryByText("No similar screenshots")).not.toBeInTheDocument();
  });

  it("does not start the indexing when nothing is pending", async () => {
    render(<SimilarImages />);
    await screen.findByText(/Same screen/);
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

  it("keeps looking for a few minutes, because indexing happens in the background", async () => {
    vi.useFakeTimers();
    similar = () => result({ pending: 1, matches: [] });
    render(<SimilarImages />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(calls("findSimilar")).toHaveLength(1);

    similar = () => result({ pending: 0 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
    });
    expect(calls("findSimilar")).toHaveLength(2);
    expect(screen.getByText(/Same screen in KEY-2/)).toBeInTheDocument();
    // the indexing was started on the first look only
    expect(calls("scanIssue")).toHaveLength(1);
  });

  it("starts the indexing only once, even if the screenshots stay pending for several looks", async () => {
    vi.useFakeTimers();
    similar = () => result({ pending: 1, matches: [] });
    render(<SimilarImages />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000 * 3);
    });
    expect(calls("findSimilar").length).toBeGreaterThanOrEqual(4);
    expect(calls("scanIssue")).toHaveLength(1);
  });

  it("stops looking after five minutes", async () => {
    vi.useFakeTimers();
    render(<SimilarImages />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 8000);
    });
    const before = calls("findSimilar").length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(calls("findSimilar")).toHaveLength(before);
  });
});
