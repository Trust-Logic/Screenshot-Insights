// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  chunkTexts,
  compareIndexed,
  cosine,
  embeddingInput,
  extractErrorTokens,
  isRelevantMatch,
  tokenize,
} from "../src/core/utils/textDiff";

/**
 * Documents (scans and photos of pages, not only screenshots) through the real OCR and the real
 * MiniLM model, and then through the same match rules the app uses. The sidecar is built for this
 * machine by the global setup (test/helpers/buildSidecar.ts), so the test always runs. The images
 * are in test/fixtures/documents (scripts/make-test-documents.sh renders them).
 */
const fixture = (name: string) => resolve(import.meta.dirname, "fixtures/documents", name);

interface Doc {
  raw: string;
  tokens: string;
  errorTokens: string;
  vectors: number[][];
}

const FILES = ["invoice.png", "invoice.jpg", "invoice-scan.jpg", "contract.jpg"];
const QUERIES = ["payment overdue fee", "pizza recipe"];

const docs = new Map<string, Doc>();
const queryVectors = new Map<string, number[]>();
const doc = (name: string): Doc => docs.get(name)!;

/** The real sidecar runs in its own Node process (see test/helpers/sidecar.mjs). */
function sidecar(request: {
  ocr?: string[];
  embed?: string[];
  rerank?: { query: string; texts: string[] }[];
}) {
  const out = execFileSync("node", [resolve(import.meta.dirname, "helpers/sidecar.mjs")], {
    input: JSON.stringify(request),
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  const json = out.slice(out.lastIndexOf("@@RESULT@@") + "@@RESULT@@".length);
  return JSON.parse(json) as { ocr: string[]; embed: number[][]; rerank: number[][] };
}

/** The same steps as indexing: OCR, cleaned tokens, and the whole text plus its quarters embedded. */
function indexAll() {
  const { ocr } = sidecar({ ocr: FILES.map(fixture) });
  const prepared = FILES.map((name, i) => {
    const tokens = tokenize(ocr[i]).join(" ");
    return { name, raw: ocr[i], tokens, chunks: chunkTexts(tokens) };
  });
  const texts = [...prepared.flatMap((p) => p.chunks), ...QUERIES.map((q) => embeddingInput(q))];
  const { embed } = sidecar({ embed: texts });
  let at = 0;
  for (const p of prepared) {
    const vectors = embed.slice(at, at + p.chunks.length);
    at += p.chunks.length;
    docs.set(p.name, {
      raw: p.raw,
      tokens: p.tokens,
      errorTokens: extractErrorTokens(p.raw).join(" "),
      vectors,
    });
  }
  QUERIES.forEach((q, i) => queryVectors.set(q, embed[at + i]));
}

/** Like the text search: every word of the query occurs in the stored words (SQL LIKE). */
const likeMatches = (name: string, query: string) =>
  query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => doc(name).tokens.includes(word));

/** Like the text search: the best similarity between the query and the whole text or a quarter. */
const semantic = (name: string, query: string) =>
  Math.max(...doc(name).vectors.map((v) => cosine(queryVectors.get(query)!, v)));

/** Like the image search and the panel: the same comparison of two indexed images. */
function compare(a: string, b: string) {
  const whole = cosine(doc(a).vectors[0], doc(b).vectors[0]);
  const best = Math.max(
    ...doc(a).vectors.flatMap((va) => doc(b).vectors.map((vb) => cosine(va, vb))),
  );
  return compareIndexed(doc(a), doc(b), whole, false, best);
}

describe("documents through the real OCR and embeddings", () => {
  beforeAll(indexAll, 180_000);

  describe("OCR", () => {
    it.each(["invoice.png", "invoice.jpg"])("reads a clean page (%s) completely", (name) => {
      const written = new Set(
        tokenize(readFileSync(fixture("invoice.svg"), "utf8").replace(/<[^>]+>/g, " ")),
      );
      const read = new Set(doc(name).tokens.split(" "));
      expect([...written].filter((w) => !read.has(w))).toEqual([]);
    });

    it("reads a skewed, blurred and noisy scan well enough (at least 90 percent of the words)", () => {
      const written = new Set(
        tokenize(readFileSync(fixture("invoice.svg"), "utf8").replace(/<[^>]+>/g, " ")),
      );
      const read = new Set(doc("invoice-scan.jpg").tokens.split(" "));
      const found = [...written].filter((w) => read.has(w)).length;
      expect(found / written.size).toBeGreaterThanOrEqual(0.9);
    });

    it("keeps the facts of the page: an amount, a reference and a name", () => {
      for (const name of ["invoice.png", "invoice.jpg", "invoice-scan.jpg"]) {
        for (const word of ["1250.00", "inv-2026-0417", "northwind"]) {
          expect(doc(name).tokens, `${word} in ${name}`).toContain(word);
        }
      }
    });
  });

  describe("search by words", () => {
    it.each(["total amount due", "1250.00 usd", "late payment interest", "invoice inv-2026-0417"])(
      "finds the invoice (a clean page, a JPEG and a scan) by its exact words: %s",
      (query) => {
        for (const name of ["invoice.png", "invoice.jpg", "invoice-scan.jpg"]) {
          expect(likeMatches(name, query), name).toBe(true);
        }
        expect(likeMatches("contract.jpg", query)).toBe(false);
      },
    );

    it("finds the contract by its words and not the invoice", () => {
      expect(likeMatches("contract.jpg", "terminate agreement notice")).toBe(true);
      expect(likeMatches("invoice.png", "terminate agreement notice")).toBe(false);
    });
  });

  describe("search by meaning", () => {
    it("finds the invoice for words that are not in it, above the contract", () => {
      const invoice = semantic("invoice.png", "payment overdue fee");
      const scan = semantic("invoice-scan.jpg", "payment overdue fee");
      const contract = semantic("contract.jpg", "payment overdue fee");
      expect(invoice).toBeGreaterThanOrEqual(0.4);
      expect(scan).toBeGreaterThanOrEqual(0.4);
      expect(invoice).toBeGreaterThan(contract + 0.1);
    });

    it("finds nothing for an unrelated query (below the semantic floor of the search)", () => {
      for (const name of ["invoice.png", "invoice-scan.jpg", "contract.jpg"]) {
        expect(semantic(name, "pizza recipe"), name).toBeLessThan(0.3);
      }
    });
  });

  describe("PDF (the pages are drawn and read like images)", () => {
    const PDFS = ["invoice.pdf", "invoice-scan.pdf", "two-pages.pdf", "seven-pages.pdf"];
    const read = new Map<string, string>();
    beforeAll(() => {
      const { ocr } = sidecar({ ocr: PDFS.map(fixture) });
      PDFS.forEach((name, i) => read.set(name, ocr[i]));
    }, 180_000);
    const writtenInvoice = () => [
      ...new Set(tokenize(readFileSync(fixture("invoice.svg"), "utf8").replace(/<[^>]+>/g, " "))),
    ];
    const recall = (name: string) => {
      const found = new Set(tokenize(read.get(name)!));
      const written = writtenInvoice();
      return written.filter((w) => found.has(w)).length / written.length;
    };

    it("reads a PDF with vector text completely", () => {
      expect(recall("invoice.pdf")).toBeGreaterThanOrEqual(0.95);
      expect(read.get("invoice.pdf")).toContain("Total amount due: 1250.00 USD");
    });

    it("reads a PDF whose page is only a rough scan (an image, no text at all)", () => {
      expect(recall("invoice-scan.pdf")).toBeGreaterThanOrEqual(0.9);
    });

    it("reads every page of a PDF and keeps the pages apart", () => {
      const text = read.get("two-pages.pdf")!;
      expect(text).toContain("Total amount due");
      expect(text).toContain("SERVICE AGREEMENT");
      expect(text.indexOf("Total amount due")).toBeLessThan(text.indexOf("SERVICE AGREEMENT"));
    });

    it("reads the first five pages of a long PDF and no more", () => {
      const text = read.get("seven-pages.pdf")!;
      for (const word of ["Alpha", "Bravo", "Charlie", "Delta", "Echo"]) {
        expect(text).toContain(`Chapter ${word} begins here`);
      }
      for (const word of ["Foxtrot", "Golf"]) expect(text).not.toContain(word);
    });

    it("gives the same words as the image of the same page", () => {
      const fromPdf = new Set(tokenize(read.get("invoice.pdf")!));
      const fromImage = new Set(tokenize(doc("invoice.png").raw));
      const shared = [...fromPdf].filter((w) => fromImage.has(w)).length;
      expect(shared / fromImage.size).toBeGreaterThanOrEqual(0.9);
    });
  });

  describe("rerank (cross-encoder)", () => {
    // the same floor as MIN_RERANK in src/search.ts
    const FLOOR = -8;
    const asked = [
      "cloud hosting payment",
      "Have we already paid for cloud hosting?",
      "total amount due",
      "software maintenance services",
      "contract terms",
      "502 Bad Gateway",
    ];
    const scores = new Map<string, { invoice: number; contract: number }>();
    beforeAll(() => {
      const texts = [doc("invoice.jpg").raw, doc("contract.jpg").raw];
      const { rerank } = sidecar({ rerank: asked.map((query) => ({ query, texts })) });
      asked.forEach((q, i) => scores.set(q, { invoice: rerank[i][0], contract: rerank[i][1] }));
    }, 180_000);
    const of = (q: string) => scores.get(q)!;

    it("reads the invoice as a fit and the contract as noise for the words of the invoice", () => {
      expect(of("cloud hosting payment").invoice).toBeGreaterThan(FLOOR);
      expect(of("cloud hosting payment").contract).toBeLessThan(FLOOR);
      expect(of("total amount due").invoice).toBeGreaterThan(FLOOR);
      expect(of("total amount due").contract).toBeLessThan(FLOOR);
    });

    it("keeps the invoice for a question put as a sentence, above the floor", () => {
      expect(of("Have we already paid for cloud hosting?").invoice).toBeGreaterThan(FLOOR);
      expect(of("Have we already paid for cloud hosting?").contract).toBeLessThan(FLOOR);
    });

    it("reads the contract as a fit and the invoice as noise for the words of the contract", () => {
      expect(of("software maintenance services").contract).toBeGreaterThan(FLOOR);
      expect(of("software maintenance services").invoice).toBeLessThan(FLOOR);
      expect(of("contract terms").contract).toBeGreaterThan(FLOOR);
      expect(of("contract terms").invoice).toBeLessThan(FLOOR);
    });

    it("finds nothing for words that are on neither page", () => {
      expect(of("502 Bad Gateway").invoice).toBeLessThan(FLOOR);
      expect(of("502 Bad Gateway").contract).toBeLessThan(FLOOR);
    });
  });

  describe("search by image and the panel", () => {
    it("takes a scan for the same page as the clean one, and shows it", () => {
      const match = compare("invoice-scan.jpg", "invoice.png");
      expect(match.verdict).toBe("same");
      expect(isRelevantMatch(match)).toBe(true);
    });

    it("takes a JPEG for the same page as the PNG", () => {
      const match = compare("invoice.jpg", "invoice.png");
      expect(match.verdict).toBe("same");
      expect(match.wordOverlap).toBe(1);
    });

    it("does not match a different document", () => {
      const match = compare("invoice-scan.jpg", "contract.jpg");
      expect(match.verdict).toBe("different");
      expect(isRelevantMatch(match)).toBe(false);
    });
  });
});
