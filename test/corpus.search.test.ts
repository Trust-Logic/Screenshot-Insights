// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { recordedQueries, setDbResults } from "./helpers/db";
import { RealAi, startRealAi } from "./helpers/realAi";

const mocks = vi.hoisted(() => ({
  ai: undefined as unknown as {
    recognizeTexts: (images: Buffer[]) => Promise<string[]>;
    getVector: (text: string) => Promise<number[]>;
    rerank: (query: string, texts: string[]) => Promise<number[]>;
  },
  index: [] as Array<{ attachmentId: string; embedding: number[] }>,
  chunks: [] as Array<{ attachmentId: string; embedding: number[] }>,
  files: new Map<string, string>(),
  issues: new Map<string, string>(),
  hidden: new Set<string>(),
}));
vi.mock("../src/database/DbObserver", () => ({
  withDbMetrics: (_name: string, run: () => unknown) => run(),
}));
vi.mock("../src/database/DbUtils", async () => ({
  FORGE_SQL_ORM: (await import("./helpers/db")).forgeSQL,
}));
vi.mock("../src/jira/JiraService", () => ({
  JiraService: class {
    downloadAttachment = async (attachmentId: string) =>
      readFileSync(resolve(import.meta.dirname, "fixtures/corpus", mocks.files.get(attachmentId)!));
    // an issue the user cannot open is not returned, and asking for it alone gives null
    fetchIssueSummary = async (key: string) =>
      mocks.hidden.has(key) ? null : { summary: mocks.issues.get(key), status: "Open" };
    fetchIssuesByKeys = async (keys: string[]) =>
      keys
        .filter((key) => !mocks.hidden.has(key))
        .map((key) => ({ key, summary: mocks.issues.get(key)!, status: "Open" }));
    searchIssuesByText = async () => [];
    fetchAttachments = async () => [];
  },
}));
// the vector search of TiDB, over the vectors the indexer produced
const cosineDistance = (a: number[], b: number[]) => 1 - a.reduce((sum, x, i) => sum + x * b[i], 0);
const nearest = (rows: Array<{ attachmentId: string; embedding: number[] }>, vector: number[]) =>
  rows
    .map((r) => ({ attachmentId: r.attachmentId, distance: cosineDistance(r.embedding, vector) }))
    .sort((a, b) => a.distance - b.distance);
vi.mock("../src/database/VectorQueries", () => ({
  nearestImageRows: async (vector: number[], _since: Date, limit: number) =>
    nearest(mocks.index, vector).slice(0, limit),
  nearestChunkRows: async (vector: number[], _since: Date, limit: number) =>
    nearest(mocks.chunks, vector).slice(0, limit),
}));

import { imageChunk, imageIndex } from "../src/database/entities";
import { ImageChunkRepository } from "../src/database/ImageChunkRepository";
import { ImageIndexRepository } from "../src/database/ImageIndexRepository";
import { IndexTaskRepository } from "../src/database/IndexTaskRepository";
import { JiraService } from "../src/jira/JiraService";
import { IndexerService } from "../src/services/IndexerService";
import { SearchService } from "../src/services/SearchService";

const cutoff = async () => new Date("2026-01-01T00:00:00Z");
const jira = new JiraService();
const aiFacade = {
  recognizeTexts: (images: Buffer[]) => mocks.ai.recognizeTexts(images),
  getVector: (text: string) => mocks.ai.getVector(text),
  rerank: (query: string, texts: string[]) => mocks.ai.rerank(query, texts),
};
const imageRepo = new ImageIndexRepository();
const chunkRepo = new ImageChunkRepository();
const indexer = new IndexerService(
  aiFacade as never,
  jira,
  imageRepo,
  chunkRepo,
  new IndexTaskRepository(),
  { getWindowCutoff: cutoff } as never,
  { notifyIssuePanels: async () => undefined } as never,
);
const searcher = new SearchService(
  aiFacade as never,
  jira,
  imageRepo,
  chunkRepo,
  { findCandidates: async () => [] } as never,
  { getWindowCutoff: cutoff } as never,
);
const indexFiles = indexer.indexFiles.bind(indexer);
const searchByText = searcher.searchByText.bind(searcher);

interface Doc {
  id: string;
  file: string;
  issueKey: string;
  summary: string;
  kind: "page" | "screen";
  roughScan: boolean;
  text: string;
}
const corpus = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "fixtures/corpus/corpus.json"), "utf8"),
) as Doc[];

interface Stored {
  attachmentId: string;
  issueKey: string;
  filename: string;
  fullText: string;
  tokens: string;
}
let ai: RealAi;
const stored: Stored[] = [];

/** The words of the query, as the search page sends them (see queryWords in SearchService). */
const wordsOf = (query: string) =>
  [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 8);

/** `searchText` over the index built by the real indexer: only the SQL itself is replaced. */
async function search(query: string) {
  const words = wordsOf(query);
  const like = stored.filter((r) => words.every((w) => r.fullText.toLowerCase().includes(w)));
  setDbResults(
    like.map((r) => ({ attachmentId: r.attachmentId })),
    stored.map((r) => ({ ...r, text: r.fullText })),
  );
  const { results } = await searchByText(query);
  return results;
}

beforeAll(async () => {
  ai = await startRealAi();
  mocks.ai = ai;
  for (const d of corpus) {
    mocks.files.set(d.id, d.file);
    mocks.issues.set(d.issueKey, d.summary);
  }
  setDbResults();
  const done = await indexFiles(
    corpus.map((d) => ({
      attachmentId: d.id,
      issueKey: d.issueKey,
      filename: d.file,
      created: new Date("2026-11-20T00:00:00Z"),
    })),
  );
  expect(done.failed).toEqual([]);
  for (const query of recordedQueries().filter((q) => q.op === "insert")) {
    const into = query.steps[0].args[0];
    const rows = query.steps.find((s) => s.name === "values")!.args[0] as Record<string, unknown>[];
    if (into === imageIndex) {
      for (const r of rows) {
        stored.push(r as unknown as Stored);
        mocks.index.push({
          attachmentId: r.attachmentId as string,
          embedding: r.embedding as number[],
        });
      }
    } else if (into === imageChunk) {
      for (const r of rows) {
        mocks.chunks.push({
          attachmentId: r.attachmentId as string,
          embedding: r.embedding as number[],
        });
      }
    }
  }
}, 600_000);
afterAll(() => ai?.close());

const ids = (results: Array<{ attachmentId: string }>) => results.map((r) => r.attachmentId);
const words = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9]+/g));

describe("20 documents through the real OCR, MiniLM, rerank and the app's search code", () => {
  describe("indexing (indexFiles)", () => {
    it("indexes all 20 documents, each with the vectors of its text and quarters", () => {
      expect(stored.map((r) => r.attachmentId).sort()).toEqual(corpus.map((d) => d.id).sort());
      for (const d of corpus) {
        const parts = mocks.chunks.filter((c) => c.attachmentId === d.id);
        expect(parts.length, d.id).toBeGreaterThanOrEqual(1);
        expect(parts[0].embedding).toHaveLength(384);
      }
    });

    it.each(corpus.map((d) => [d.id, d] as const))("reads %s", (_id, d) => {
      const read = words(stored.find((r) => r.attachmentId === d.id)!.fullText);
      const written = [...words(d.text)];
      const recall = written.filter((w) => read.has(w)).length / written.length;
      // clean pages are read almost completely, rough scans and code-like screens a little less
      expect(recall).toBeGreaterThanOrEqual(d.kind === "page" && !d.roughScan ? 0.95 : 0.85);
    });
  });

  describe("PDF files in the corpus", () => {
    const pdfs = corpus.filter((d) => d.file.endsWith(".pdf"));

    it("has PDF files: vector text and a scan with no text layer", () => {
      expect(pdfs.map((d) => d.id).sort()).toEqual([
        "contract-lease",
        "invoice-design",
        "lab-report",
      ]);
      for (const d of pdfs) {
        const file = readFileSync(resolve(import.meta.dirname, "fixtures/corpus", d.file));
        expect(file.subarray(0, 5).toString()).toBe("%PDF-");
      }
    });

    it.each([
      ["invoice design logo landing page", "invoice-design"],
      ["monthly rent security deposit", "contract-lease"],
      ["cholesterol hemoglobin glucose", "lab-report"],
    ])("finds the PDF by the words written in it: %s", async (query, expected) => {
      const results = await search(query);
      expect(results[0].attachmentId).toBe(expected);
      expect(results[0].textMatch).toBe(true);
    });
  });

  describe("words that are written on the page", () => {
    it.each([
      ["502 Bad Gateway", "error-502"],
      ["NullPointerException payment service", "error-stacktrace"],
      ["database connection timeout", "error-timeout"],
      ["total amount due cloud hosting", "invoice-hosting"],
      ["confidential information third parties", "nda"],
    ])("%s finds %s first, as a text match", async (query, expected) => {
      const results = await search(query);
      expect(results[0].attachmentId).toBe(expected);
      expect(results[0].textMatch).toBe(true);
      expect(results[0].snippet.length).toBeGreaterThan(0);
    });

    it("finds a rough scan (skewed, blurred, noisy) by its words", async () => {
      expect(ids(await search("1840 kWh"))).toEqual(["utility-bill"]);
      expect(ids(await search("Gate B14"))).toEqual(["boarding-pass"]);
    });

    it("gives the issue of the document with its summary", async () => {
      const [first] = await search("502 Bad Gateway");
      expect(first).toMatchObject({ issueKey: "KEY-17", summary: "Site is down", status: "Open" });
    });
  });

  describe("meaning, with other words than the page has", () => {
    it.each([
      ["how much electricity did we use", "utility-bill"],
      ["blood test cholesterol", "lab-report"],
      ["salary and start date for the new employee", "job-offer"],
      ["hotel reservation", "hotel-booking"],
      ["medicine to take with food", "prescription"],
      ["invoice for design work", "invoice-design"],
      ["rent deposit for the office", "contract-lease"],
      ["Have we already paid for cloud hosting?", "invoice-hosting"],
    ])("%s finds %s first", async (query, expected) => {
      const results = await search(query);
      expect(results[0].attachmentId).toBe(expected);
    });

    it("reads a question put as a sentence like the words of the question", async () => {
      const [first] = await search("Have we already paid for cloud hosting?");
      expect(first.attachmentId).toBe("invoice-hosting");
      expect(first.textMatch).toBe(false);
    });
  });

  describe("rerank: only what fits is shown", () => {
    it.each([
      ["cloud hosting payment", ["invoice-hosting"]],
      ["Have we already paid for cloud hosting?", ["invoice-hosting"]],
      ["502 Bad Gateway", ["error-502"]],
      ["how much electricity did we use", ["utility-bill"]],
      ["blood test cholesterol", ["lab-report"]],
      ["salary and start date for the new employee", ["job-offer"]],
      ["hotel reservation", ["hotel-booking"]],
      ["medicine to take with food", ["prescription"]],
      ["database connection timeout", ["error-timeout"]],
      ["bank balance and transactions", ["bank-statement"]],
    ])("%s shows exactly %j", async (query, expected) => {
      expect(ids(await search(query))).toEqual(expected);
    });

    it("shows nothing for a query that no document is about", async () => {
      expect(await search("pizza recipe")).toEqual([]);
      expect(await search("how to bake sourdough bread")).toEqual([]);
    });

    it("keeps the neighbours that really touch the question, below the best one", async () => {
      // the hotel is in Dublin too; the invoice is billed to a company in Dublin
      const results = ids(await search("flight to Dublin"));
      expect(results[0]).toBe("boarding-pass");
      expect(results.indexOf("hotel-booking")).toBeGreaterThan(0);
      expect(results).not.toContain("error-502");
      expect(results).not.toContain("lab-report");
    });

    it("keeps a document about the same subject: the NDA and the contract talk about confidentiality", async () => {
      const results = ids(await search("non-disclosure agreement confidentiality"));
      expect(results[0]).toBe("nda");
      expect(results).not.toContain("invoice-hosting");
      expect(results).not.toContain("job-offer");
    });

    it("drops noise that the vector search alone would show", async () => {
      const query = "did we pay the hosting bill";
      const withRerank = ids(await search(query));
      const original = mocks.ai;
      // every text a fair fit: the same search without the cross-encoder
      mocks.ai = { ...ai, rerank: async (_q: string, texts: string[]) => texts.map(() => 0) };
      const without = ids(await search(query));
      mocks.ai = original;
      expect(withRerank).toContain("invoice-hosting");
      expect(without.length).toBeGreaterThan(withRerank.length);
    });
  });

  describe("permissions", () => {
    it("never shows a document of an issue the user cannot open", async () => {
      mocks.hidden.add("KEY-1");
      try {
        expect(await search("cloud hosting payment")).toEqual([]);
        expect(ids(await search("502 Bad Gateway"))).toEqual(["error-502"]);
      } finally {
        mocks.hidden.clear();
      }
    });
  });
});
