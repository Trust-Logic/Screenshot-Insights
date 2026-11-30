import { beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@forge/bridge", () => bridge);

import { call } from "../src/api";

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
