import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ publishGlobal: vi.fn(), signRealtimeToken: vi.fn() }));
vi.mock("@forge/realtime", () => mocks);

import { IssueEventsService } from "../../../src/services/IssueEventsService";

const service = new IssueEventsService();
const publishIssueIndexed = (key: string) => service.publishIssueIndexed(key);
const signIssueSubscribeToken = (key: string) => service.signIssueSubscribeToken(key);

beforeEach(() => {
  mocks.publishGlobal.mockReset().mockResolvedValue({ eventId: "evt-1" });
  mocks.signRealtimeToken.mockReset().mockResolvedValue({ token: "TOKEN", expiresAt: 123 });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("publishIssueIndexed", () => {
  it("tells the channel of that issue, with no data, using a publish-only token for that issue", async () => {
    await publishIssueIndexed("KEY-7");
    expect(mocks.signRealtimeToken).toHaveBeenCalledWith(
      "issue-index-KEY-7",
      { scope: "issue", issueKey: "KEY-7" },
      ["publish"],
    );
    expect(mocks.publishGlobal.mock.calls[0]).toEqual([
      "issue-index-KEY-7",
      { type: "issue" },
      { token: "TOKEN" },
    ]);
  });

  it("uses a channel of its own for every issue", async () => {
    await publishIssueIndexed("KEY-1");
    await publishIssueIndexed("KEY-2");
    expect(mocks.publishGlobal.mock.calls.map((c) => c[0])).toEqual([
      "issue-index-KEY-1",
      "issue-index-KEY-2",
    ]);
  });

  it("signs the publisher's and the subscriber's token with exactly the same claims", async () => {
    // Forge delivers an event only when the claims of both tokens match exactly
    await publishIssueIndexed("KEY-7");
    await signIssueSubscribeToken("KEY-7");
    const [publishCall, subscribeCall] = mocks.signRealtimeToken.mock.calls;
    expect(publishCall[0]).toBe(subscribeCall[0]);
    expect(publishCall[1]).toEqual(subscribeCall[1]);
    expect(publishCall[2]).toEqual(["publish"]);
    expect(subscribeCall[2]).toEqual(["subscribe"]);
  });

  it("ties the claims to the issue: the token of one issue cannot receive another's events", async () => {
    await signIssueSubscribeToken("KEY-1");
    await publishIssueIndexed("KEY-2");
    const [subscribeCall, publishCall] = mocks.signRealtimeToken.mock.calls;
    expect(subscribeCall[1]).not.toEqual(publishCall[1]);
    expect(subscribeCall[0]).not.toBe(publishCall[0]);
  });

  it("does not use the channel or the claims of the admin page", async () => {
    await publishIssueIndexed("KEY-7");
    const [channel, claims] = mocks.signRealtimeToken.mock.calls[0];
    expect(channel).not.toBe("index-progress");
    expect(claims).not.toEqual({ scope: "admin" });
  });

  it("does not publish without a token, because nobody could receive it, and logs why as JSON", async () => {
    mocks.signRealtimeToken.mockResolvedValue({ token: null, errors: [{ message: "denied" }] });
    await publishIssueIndexed("KEY-7");
    expect(mocks.publishGlobal).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(
      "Could not sign the publish token:",
      '[{"message":"denied"}]',
    );
  });

  it("logs the event id", async () => {
    await publishIssueIndexed("KEY-7");
    expect(console.log).toHaveBeenCalledWith("Notified the panel of KEY-7 (event evt-1)");
  });

  it("logs, without a warning, that nobody was listening when the event has no id", async () => {
    mocks.publishGlobal.mockResolvedValue({ eventId: null, eventTimestamp: null });
    await publishIssueIndexed("KEY-7");
    expect(console.log).toHaveBeenCalledWith("Notified the panel of KEY-7: nobody was listening");
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("logs the reason as JSON when Forge refuses the event", async () => {
    mocks.publishGlobal.mockResolvedValue({ errors: [{ message: "Unauthorized" }] });
    await publishIssueIndexed("KEY-7");
    expect(console.warn).toHaveBeenCalledWith(
      "Could not notify the panel of KEY-7:",
      '[{"message":"Unauthorized"}]',
    );
  });

  it("never throws, whatever fails", async () => {
    mocks.publishGlobal.mockRejectedValue(new Error("network down"));
    await expect(publishIssueIndexed("KEY-7")).resolves.toBeUndefined();
    mocks.signRealtimeToken.mockRejectedValue(new Error("realtime down"));
    await expect(publishIssueIndexed("KEY-7")).resolves.toBeUndefined();
  });
});

describe("signIssueSubscribeToken", () => {
  it("returns the channel of the issue and a subscribe-only token for it", async () => {
    expect(await signIssueSubscribeToken("KEY-7")).toEqual({
      channel: "issue-index-KEY-7",
      token: "TOKEN",
      expiresAt: 123,
    });
    expect(mocks.signRealtimeToken).toHaveBeenCalledWith(
      "issue-index-KEY-7",
      { scope: "issue", issueKey: "KEY-7" },
      ["subscribe"],
    );
  });

  it("throws when no token can be signed", async () => {
    mocks.signRealtimeToken.mockResolvedValue({ token: null, errors: [{ message: "denied" }] });
    await expect(signIssueSubscribeToken("KEY-7")).rejects.toThrow(
      "Could not create a realtime token",
    );
  });
});
