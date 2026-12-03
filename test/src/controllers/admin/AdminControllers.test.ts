// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AdminRealtimeTokenController,
  GetProgressController,
  GetSettingsController,
  SaveSettingsController,
  StartIndexingController,
} from "../../../../src/controllers";

const jira = { isJiraAdmin: vi.fn() };
const settings = { getSettings: vi.fn(), setWindowMonths: vi.fn() };
const progress = { getProgress: vi.fn(), signSubscribeToken: vi.fn() };
const sync = { startDiscovery: vi.fn() };

const NOT_ADMIN = "Only Jira administrators can change these settings";

beforeEach(() => {
  for (const fake of [jira, settings, progress, sync]) {
    for (const fn of Object.values(fake)) fn.mockReset();
  }
  jira.isJiraAdmin.mockResolvedValue(true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("GetSettingsController", () => {
  const controller = new GetSettingsController(settings as never);

  it("shows the settings to anyone: the window and its options", async () => {
    settings.getSettings.mockResolvedValue({ windowMonths: 6, windowOptions: [3, 6, 9] });
    expect(controller.functionName()).toBe("getSettings");
    expect(await controller.response()).toEqual({ windowMonths: 6, windowOptions: [3, 6, 9] });
    expect(jira.isJiraAdmin).not.toHaveBeenCalled();
  });
});

describe("SaveSettingsController", () => {
  const controller = new SaveSettingsController(jira as never, settings as never);
  const request = (windowMonths: unknown) => ({ payload: { windowMonths } }) as never;

  it("saves a valid window for an administrator", async () => {
    expect(controller.functionName()).toBe("saveSettings");
    expect(await controller.response(request(9))).toEqual({ windowMonths: 9 });
    expect(settings.setWindowMonths).toHaveBeenCalledWith(9);
  });

  it("does not save for a user who is not an administrator", async () => {
    jira.isJiraAdmin.mockResolvedValue(false);
    await expect(controller.response(request(9))).rejects.toThrow(NOT_ADMIN);
    expect(settings.setWindowMonths).not.toHaveBeenCalled();
  });

  it.each([1, 12, "abc", undefined])("refuses the window %s", async (value) => {
    await expect(controller.response(request(value))).rejects.toThrow(
      "Choose one of 3, 6, 9 months",
    );
    expect(settings.setWindowMonths).not.toHaveBeenCalled();
  });
});

describe("GetProgressController", () => {
  const controller = new GetProgressController(jira as never, progress as never);

  it("gives the progress to administrators", async () => {
    progress.getProgress.mockResolvedValue({ indexed: 3 });
    expect(controller.functionName()).toBe("getProgress");
    expect(await controller.response()).toEqual({ indexed: 3 });
  });

  it("gives it to nobody else", async () => {
    jira.isJiraAdmin.mockResolvedValue(false);
    await expect(controller.response()).rejects.toThrow(NOT_ADMIN);
    expect(progress.getProgress).not.toHaveBeenCalled();
  });
});

describe("AdminRealtimeTokenController", () => {
  const controller = new AdminRealtimeTokenController(jira as never, progress as never);

  it("gives the realtime token to administrators", async () => {
    progress.signSubscribeToken.mockResolvedValue({ channel: "c", token: "t" });
    expect(controller.functionName()).toBe("getRealtimeToken");
    expect(await controller.response()).toEqual({ channel: "c", token: "t" });
  });

  it("gives it to nobody else", async () => {
    jira.isJiraAdmin.mockResolvedValue(false);
    await expect(controller.response()).rejects.toThrow(NOT_ADMIN);
    expect(progress.signSubscribeToken).not.toHaveBeenCalled();
  });
});

describe("StartIndexingController", () => {
  const controller = new StartIndexingController(jira as never, sync as never);

  it("starts the scan for an administrator, without waiting for the hourly trigger", async () => {
    expect(controller.functionName()).toBe("startIndexing");
    expect(await controller.response()).toEqual({ started: true });
    expect(sync.startDiscovery).toHaveBeenCalledOnce();
  });

  it("does not start it for a user who is not an administrator", async () => {
    jira.isJiraAdmin.mockResolvedValue(false);
    await expect(controller.response()).rejects.toThrow(NOT_ADMIN);
    expect(sync.startDiscovery).not.toHaveBeenCalled();
  });

  it("does not trust a failed permission check", async () => {
    jira.isJiraAdmin.mockRejectedValue(new Error("Jira is down"));
    await expect(controller.response()).rejects.toThrow("Jira is down");
    expect(sync.startDiscovery).not.toHaveBeenCalled();
  });
});
