// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { PDFiumLibrary } from "@hyzyla/pdfium/inline";
import { crc32, deflateSync } from "node:zlib";

/** Only the first pages are read: a long PDF must not use up the time and memory of one function. */
export const MAX_PDF_PAGES = 5;
/** Resolution of the page images for the OCR (a page of 72 points is 1 inch). */
const DPI = 150;
/** A page of a huge format (a poster) is scaled down to this many pixels on its longer side. */
const MAX_SIDE_PIXELS = 2400;

/** A PDF starts with "%PDF-" (the viewers also accept it after a little junk, up to 1024 bytes). */
export const isPdf = (data: Uint8Array): boolean =>
  Buffer.from(data.subarray(0, 1024)).includes("%PDF-");

const chunk = (type: string, body: Buffer): Buffer => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
};

/** A PNG (8-bit RGBA) of raw pixels: the OCR reads PNG, and nothing else is needed to make one. */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height); // every row starts with its filter byte: 0, none
  for (let y = 0; y < height; y++) {
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8 bits, colour type 6 (RGBA), deflate, adaptive filter, no interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

let library: Promise<PDFiumLibrary> | null = null;
/** The WebAssembly engine is started once and reused (its binary is inside the bundle). */
const pdfium = () => {
  library ??= PDFiumLibrary.init({ disableBase64Warning: true }).catch((err: unknown) => {
    library = null;
    throw err;
  });
  return library;
};

/**
 * The first MAX_PDF_PAGES pages of a PDF as PNG images (white background, 150 dpi), for the OCR. A
 * PDF that cannot be opened (damaged, or protected by a password) gives an error.
 */
export async function pdfPagesToPng(data: Uint8Array): Promise<Buffer[]> {
  const document = await (await pdfium()).loadDocument(data);
  try {
    const pages: Buffer[] = [];
    const count = Math.min(document.getPageCount(), MAX_PDF_PAGES);
    for (let index = 0; index < count; index++) {
      const page = document.getPage(index);
      try {
        const { originalWidth, originalHeight } = page.getOriginalSize();
        const scale = Math.min(DPI / 72, MAX_SIDE_PIXELS / Math.max(originalWidth, originalHeight));
        const image = await page.render({
          scale,
          render: async ({ width, height, data: pixels }) => encodePng(width, height, pixels),
        });
        pages.push(Buffer.from(image.data));
      } finally {
        page.close();
      }
    }
    return pages;
  } finally {
    document.destroy();
  }
}
