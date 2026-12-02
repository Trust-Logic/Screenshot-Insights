// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { crc32, inflateSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  init: vi.fn(),
  loadDocument: vi.fn(),
  render: vi.fn(),
  closePage: vi.fn(),
  destroy: vi.fn(),
  pages: 3,
  size: { originalWidth: 595, originalHeight: 842 } as {
    originalWidth: number;
    originalHeight: number;
  },
}));
vi.mock("@hyzyla/pdfium/inline", () => ({ PDFiumLibrary: { init: mocks.init } }));

import { encodePng, isPdf, MAX_PDF_PAGES, pdfPagesToPng } from "../ai-lib/src/pdf";

const fakeDocument = () => ({
  getPageCount: () => mocks.pages,
  getPage: (index: number) => ({
    getOriginalSize: () => mocks.size,
    render: async (options: {
      scale: number;
      render: (b: { width: number; height: number; data: Uint8Array }) => Promise<Uint8Array>;
    }) => {
      mocks.render(index, options.scale);
      // a 2x1 bitmap: one red and one blue pixel
      const data = await options.render({
        width: 2,
        height: 1,
        data: new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]),
      });
      return { data };
    },
    close: mocks.closePage,
  }),
  destroy: mocks.destroy,
});

beforeEach(() => {
  mocks.pages = 3;
  mocks.size = { originalWidth: 595, originalHeight: 842 };
  mocks.render.mockReset();
  mocks.closePage.mockReset();
  mocks.destroy.mockReset();
  mocks.loadDocument.mockReset().mockImplementation(async () => fakeDocument());
  mocks.init.mockReset().mockResolvedValue({ loadDocument: mocks.loadDocument });
});

describe("isPdf", () => {
  it("knows a PDF by its header, also after a little junk", () => {
    expect(isPdf(Buffer.from("%PDF-1.7\n..."))).toBe(true);
    expect(isPdf(Buffer.from("\n\n  junk\n%PDF-1.4\n..."))).toBe(true);
  });

  it("does not take an image or a text for a PDF", () => {
    expect(isPdf(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(false);
    expect(isPdf(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(false);
    expect(isPdf(Buffer.alloc(0))).toBe(false);
    expect(isPdf(Buffer.concat([Buffer.alloc(2000), Buffer.from("%PDF-1.7")]))).toBe(false);
  });
});

describe("encodePng", () => {
  const chunks = (png: Buffer) => {
    const found: Array<{ type: string; body: Buffer; crc: number }> = [];
    let at = 8;
    while (at < png.length) {
      const length = png.readUInt32BE(at);
      found.push({
        type: png.toString("ascii", at + 4, at + 8),
        body: png.subarray(at + 8, at + 8 + length),
        crc: png.readUInt32BE(at + 8 + length),
      });
      at += 12 + length;
    }
    return found;
  };
  const pixels = new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255, 9, 9, 9, 0]);

  it("makes a PNG: the signature, a header of the right size, the data and the end", () => {
    const png = encodePng(2, 2, pixels);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const [header, data, end] = chunks(png);
    expect([header.type, data.type, end.type]).toEqual(["IHDR", "IDAT", "IEND"]);
    expect(header.body.readUInt32BE(0)).toBe(2);
    expect(header.body.readUInt32BE(4)).toBe(2);
    expect([...header.body.subarray(8)]).toEqual([8, 6, 0, 0, 0]);
    expect(end.body.length).toBe(0);
  });

  it("has a correct checksum in every chunk", () => {
    for (const { type, body, crc } of chunks(encodePng(2, 2, pixels))) {
      expect(crc32(Buffer.concat([Buffer.from(type, "ascii"), body]))).toBe(crc);
    }
  });

  it("keeps every pixel: a filter byte 0, then the row", () => {
    const [, data] = chunks(encodePng(2, 2, pixels));
    const raw = inflateSync(data.body);
    expect([...raw]).toEqual([0, ...pixels.subarray(0, 8), 0, ...pixels.subarray(8)]);
  });

  it("takes a view of a bigger buffer by its offset", () => {
    const big = new Uint8Array(32);
    big.set(pixels, 8);
    const [, data] = chunks(encodePng(2, 2, big.subarray(8, 24)));
    expect([...inflateSync(data.body)].slice(1, 9)).toEqual([...pixels.subarray(0, 8)]);
  });
});

describe("pdfPagesToPng", () => {
  const pdf = Buffer.from("%PDF-1.7");

  it("draws every page as a PNG at 150 dpi", async () => {
    const pages = await pdfPagesToPng(pdf);
    expect(pages).toHaveLength(3);
    for (const page of pages) expect(page.subarray(1, 4).toString()).toBe("PNG");
    expect(mocks.render.mock.calls.map((c) => c[0])).toEqual([0, 1, 2]);
    expect(mocks.render.mock.calls[0][1]).toBeCloseTo(150 / 72);
    expect(mocks.loadDocument).toHaveBeenCalledWith(pdf);
  });

  it(`reads only the first ${MAX_PDF_PAGES} pages of a long PDF`, async () => {
    mocks.pages = 40;
    expect(await pdfPagesToPng(pdf)).toHaveLength(MAX_PDF_PAGES);
    expect(mocks.render).toHaveBeenCalledTimes(MAX_PDF_PAGES);
  });

  it("scales a page of a huge format down, so the image stays within 2400 pixels", async () => {
    mocks.size = { originalWidth: 3000, originalHeight: 4800 }; // a poster
    await pdfPagesToPng(pdf);
    expect(mocks.render.mock.calls[0][1]).toBeCloseTo(2400 / 4800);
  });

  it("frees every page and the document", async () => {
    await pdfPagesToPng(pdf);
    expect(mocks.closePage).toHaveBeenCalledTimes(3);
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });

  it("frees the document when a page fails, and passes the error on", async () => {
    mocks.render.mockImplementation((index: number) => {
      if (index === 1) throw new Error("broken page");
    });
    await expect(pdfPagesToPng(pdf)).rejects.toThrow("broken page");
    expect(mocks.closePage).toHaveBeenCalledTimes(2);
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });

  it("passes on the error of a PDF that cannot be opened (damaged or with a password)", async () => {
    mocks.loadDocument.mockRejectedValue(new Error("password required"));
    await expect(pdfPagesToPng(pdf)).rejects.toThrow("password required");
  });

  it("starts the engine once, and again after a failed start", async () => {
    vi.resetModules();
    const fresh = await import("../ai-lib/src/pdf");
    mocks.init.mockRejectedValueOnce(new Error("no wasm"));
    await expect(fresh.pdfPagesToPng(pdf)).rejects.toThrow("no wasm");
    await fresh.pdfPagesToPng(pdf);
    await fresh.pdfPagesToPng(pdf);
    expect(mocks.init).toHaveBeenCalledTimes(2);
  });
});
