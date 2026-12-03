// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import { SearchImageController, SearchTextController } from "../../../../src/controllers";

const search = { searchByText: vi.fn(), searchByImage: vi.fn() };

beforeEach(() => {
  search.searchByText.mockReset().mockResolvedValue({ results: [] });
  search.searchByImage.mockReset().mockResolvedValue({ results: [] });
});

describe("SearchTextController", () => {
  const controller = new SearchTextController(search as never);

  it("is the searchText function", () => {
    expect(controller.functionName()).toBe("searchText");
  });

  it("searches by the words", async () => {
    await controller.response({ payload: { query: "invoice" } } as never);
    expect(search.searchByText).toHaveBeenCalledWith("invoice");
  });

  it("cuts the query to 200 characters", async () => {
    await controller.response({ payload: { query: "a".repeat(500) } } as never);
    expect(search.searchByText).toHaveBeenCalledWith("a".repeat(200));
  });

  it("searches for nothing when there is no query", async () => {
    await controller.response({ payload: {} } as never);
    expect(search.searchByText).toHaveBeenCalledWith("");
  });
});

describe("SearchImageController", () => {
  const controller = new SearchImageController(search as never);

  it("is the searchImage function", () => {
    expect(controller.functionName()).toBe("searchImage");
  });

  it("searches by the image", async () => {
    const imageBase64 = Buffer.from("png-bytes").toString("base64");
    await controller.response({ payload: { imageBase64 } } as never);
    expect(search.searchByImage).toHaveBeenCalledWith(Buffer.from("png-bytes"));
  });

  it("refuses an empty image and an image over 6 MB", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(controller.response({ payload: { imageBase64: "" } } as never)).rejects.toThrow(
      "up to 6 MB",
    );
    const big = Buffer.alloc(6 * 1024 * 1024 + 1).toString("base64");
    await expect(controller.response({ payload: { imageBase64: big } } as never)).rejects.toThrow(
      "up to 6 MB",
    );
    expect(search.searchByImage).not.toHaveBeenCalled();
  });
});
