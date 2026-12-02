import { renderHook, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@forge/bridge", () => bridge);

import { call, useInstalling } from "../src/api";

beforeEach(() => {
  bridge.invoke.mockReset();
});

describe("call", () => {
  it("invokes the resolver with its payload and returns the result", async () => {
    bridge.invoke.mockResolvedValue({ ok: 1 });
    expect(await call("findSimilar", { a: 1 })).toEqual({ ok: 1 });
    expect(bridge.invoke).toHaveBeenCalledWith("findSimilar", { a: 1 });
  });

  it("works without a payload", async () => {
    bridge.invoke.mockResolvedValue("x");
    expect(await call("scanIssue")).toBe("x");
    expect(bridge.invoke).toHaveBeenCalledWith("scanIssue", undefined);
  });

  it("passes the error of the resolver on", async () => {
    bridge.invoke.mockImplementation(() => Promise.reject(new Error("denied")));
    await expect(call("saveSettings")).rejects.toThrow("denied");
  });
});

describe("call while the app is being installed", () => {
  afterEach(() => vi.useRealTimers());

  it("waits and asks again until the app answers, and answers with that result", async () => {
    vi.useFakeTimers();
    bridge.invoke
      .mockResolvedValueOnce({ installing: true })
      .mockResolvedValueOnce({ installing: true })
      .mockResolvedValueOnce({ matches: [] });
    const result = call("findSimilar");
    await vi.advanceTimersByTimeAsync(4000);
    await vi.advanceTimersByTimeAsync(4000);
    expect(await result).toEqual({ matches: [] });
    expect(bridge.invoke).toHaveBeenCalledTimes(3);
  });

  it("does not wait when the app is installed: one request", async () => {
    bridge.invoke.mockResolvedValue({ installing: false, value: 1 });
    expect(await call("findSimilar")).toEqual({ installing: false, value: 1 });
    expect(bridge.invoke).toHaveBeenCalledTimes(1);
  });

  it("tells that the app is installing, for the pages, and stops telling when it is done", async () => {
    vi.useFakeTimers();
    bridge.invoke.mockResolvedValueOnce({ installing: true }).mockResolvedValueOnce("ok");
    const { result } = renderHook(() => useInstalling());
    expect(result.current).toBe(false);
    let answer: Promise<unknown>;
    await act(async () => {
      answer = call("x");
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    await answer!;
    expect(result.current).toBe(false);
  });

  it("gives up after about two minutes with a message to reload", async () => {
    vi.useFakeTimers();
    bridge.invoke.mockResolvedValue({ installing: true });
    const result = call("findSimilar").catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(4000 * 30);
    expect(((await result) as Error).message).toContain("still being installed");
    expect(bridge.invoke).toHaveBeenCalledTimes(30);
  });

  it("stops telling that the app is installing when a call fails", async () => {
    vi.useFakeTimers();
    bridge.invoke
      .mockResolvedValueOnce({ installing: true })
      .mockImplementationOnce(() => Promise.reject(new Error("denied")));
    const { result } = renderHook(() => useInstalling());
    const outcome = call("x").catch((e: Error) => e);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(((await outcome) as Error).message).toBe("denied");
    expect(result.current).toBe(false);
  });
});

describe("several calls at the same time", () => {
  afterEach(() => vi.useRealTimers());

  it("keeps telling that the app is installing while one of them still waits", async () => {
    vi.useFakeTimers();
    // one call is answered at once, the other has to wait for the install
    bridge.invoke.mockImplementation(async (name: string) => {
      if (name === "other") return "ready";
      return bridge.invoke.mock.calls.filter((c) => c[0] === "slow").length > 1
        ? "done"
        : { installing: true };
    });
    const { result } = renderHook(() => useInstalling());
    let slow: Promise<unknown>;
    await act(async () => {
      slow = call("slow");
      await vi.advanceTimersByTimeAsync(10);
      await call("other");
    });
    expect(result.current).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(await slow!).toBe("done");
    expect(result.current).toBe(false);
  });
});
