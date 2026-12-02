import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  env: {} as Record<string, unknown>,
  pipeline: vi.fn(),
  tokenizerLoad: vi.fn(),
  pdfPagesToPng: vi.fn(),
  tokenizer: vi.fn(),
  modelLoad: vi.fn(),
  model: vi.fn(),
  extractor: vi.fn(),
  createWorker: vi.fn(),
  recognize: vi.fn(),
  terminate: vi.fn(),
}));
vi.mock("@huggingface/transformers", () => ({
  env: mocks.env,
  pipeline: mocks.pipeline,
  AutoTokenizer: { from_pretrained: mocks.tokenizerLoad },
  AutoModelForSequenceClassification: { from_pretrained: mocks.modelLoad },
}));
vi.mock("tesseract.js", () => ({ createWorker: mocks.createWorker }));
vi.mock("../ai-lib/src/pdf", () => ({
  isPdf: (data: Buffer) => data.toString().startsWith("%PDF"),
  pdfPagesToPng: mocks.pdfPagesToPng,
}));

import { initAI } from "../ai-lib/src/index";

const BASE = "/function";

beforeEach(() => {
  for (const key of Object.keys(mocks.env)) delete mocks.env[key];
  mocks.extractor.mockReset().mockResolvedValue({ data: new Float32Array([0.5, 0.25]) });
  mocks.pipeline.mockReset().mockResolvedValue(mocks.extractor);
  // the cross-encoder: the "logit" of a text is its length, so the scores show which text is which
  mocks.tokenizer
    .mockReset()
    .mockImplementation(async (queries: string[], o: { text_pair: string[] }) => ({
      queries,
      texts: o.text_pair,
    }));
  mocks.tokenizerLoad.mockReset().mockResolvedValue(mocks.tokenizer);
  mocks.model.mockReset().mockImplementation(async (inputs: { texts: string[] }) => ({
    logits: { data: Float32Array.from(inputs.texts.map((t) => t.length)) },
  }));
  mocks.modelLoad.mockReset().mockResolvedValue(mocks.model);
  mocks.pdfPagesToPng
    .mockReset()
    .mockImplementation(async (pdf: Buffer) => [
      Buffer.from(`${pdf.toString()}-page1`),
      Buffer.from(`${pdf.toString()}-page2`),
    ]);
  mocks.recognize.mockReset().mockImplementation(async (image: Buffer) => ({
    data: { text: `text of ${image.toString()}` },
  }));
  mocks.terminate.mockReset().mockResolvedValue(undefined);
  mocks.createWorker.mockReset().mockResolvedValue({
    recognize: mocks.recognize,
    terminate: mocks.terminate,
  });
});

describe("initAI", () => {
  it("uses only the local model: no network at runtime", async () => {
    await initAI(BASE);
    expect(mocks.env).toMatchObject({
      allowLocalModels: true,
      allowRemoteModels: false,
      localModelPath: path.join(BASE, "models/"),
    });
  });

  it("loads the quantised MiniLM feature extractor on the CPU", async () => {
    await initAI(BASE);
    expect(mocks.pipeline).toHaveBeenCalledWith("feature-extraction", "all-MiniLM-L6-v2", {
      device: "cpu",
      dtype: "q8",
    });
  });

  it("does not start OCR until it is asked to", async () => {
    await initAI(BASE);
    expect(mocks.createWorker).not.toHaveBeenCalled();
  });

  describe("getVector", () => {
    it("returns the mean-pooled, normalised embedding as a plain array", async () => {
      const ai = await initAI(BASE);
      expect(await ai.getVector("hello world")).toEqual([0.5, 0.25]);
      expect(mocks.extractor).toHaveBeenCalledWith("hello world", {
        pooling: "mean",
        normalize: true,
      });
    });
  });

  describe("rerank", () => {
    it("does not load the cross-encoder until it is asked to", async () => {
      await initAI(BASE);
      expect(mocks.tokenizerLoad).not.toHaveBeenCalled();
      expect(mocks.modelLoad).not.toHaveBeenCalled();
    });

    it("loads the quantised local cross-encoder on the CPU, once", async () => {
      const ai = await initAI(BASE);
      await ai.rerank("q", ["a"]);
      await ai.rerank("q", ["b"]);
      expect(mocks.tokenizerLoad).toHaveBeenCalledTimes(1);
      expect(mocks.tokenizerLoad).toHaveBeenCalledWith("ms-marco-MiniLM-L6-v2");
      expect(mocks.modelLoad).toHaveBeenCalledTimes(1);
      expect(mocks.modelLoad).toHaveBeenCalledWith("ms-marco-MiniLM-L6-v2", {
        device: "cpu",
        dtype: "q8",
      });
    });

    it("scores each text against the query, in the order of the texts", async () => {
      const ai = await initAI(BASE);
      expect(await ai.rerank("question", ["aaa", "b", "cc"])).toEqual([3, 1, 2]);
      expect(mocks.tokenizer).toHaveBeenCalledWith(["question", "question", "question"], {
        text_pair: ["aaa", "b", "cc"],
        padding: true,
        truncation: true,
      });
    });

    it("works in batches of eight and keeps the order across them", async () => {
      const ai = await initAI(BASE);
      const texts = Array.from({ length: 19 }, (_, i) => "x".repeat(i + 1));
      expect(await ai.rerank("q", texts)).toEqual(texts.map((t) => t.length));
      expect(mocks.model).toHaveBeenCalledTimes(3);
    });

    it("answers an empty list without loading the model", async () => {
      const ai = await initAI(BASE);
      expect(await ai.rerank("q", [])).toEqual([]);
      expect(mocks.modelLoad).not.toHaveBeenCalled();
    });

    it("tries to load the model again after a failure", async () => {
      mocks.modelLoad.mockRejectedValueOnce(new Error("no model file"));
      const ai = await initAI(BASE);
      await expect(ai.rerank("q", ["a"])).rejects.toThrow("no model file");
      expect(await ai.rerank("q", ["a"])).toEqual([1]);
    });
  });

  describe("recognizeTexts with PDF", () => {
    it("draws the pages of a PDF, reads each and joins them with a blank line", async () => {
      const ai = await initAI(BASE);
      const texts = await ai.recognizeTexts([Buffer.from("%PDF-1.7 a")]);
      expect(texts).toEqual(["text of %PDF-1.7 a-page1\n\ntext of %PDF-1.7 a-page2"]);
      expect(mocks.recognize).toHaveBeenCalledTimes(2);
    });

    it("reads images and PDFs of one call with one OCR worker, in the order of the files", async () => {
      const ai = await initAI(BASE);
      const texts = await ai.recognizeTexts([
        Buffer.from("one"),
        Buffer.from("%PDF-1.4 two"),
        Buffer.from("three"),
      ]);
      expect(texts).toEqual([
        "text of one",
        "text of %PDF-1.4 two-page1\n\ntext of %PDF-1.4 two-page2",
        "text of three",
      ]);
      expect(mocks.createWorker).toHaveBeenCalledTimes(1);
      expect(mocks.pdfPagesToPng).toHaveBeenCalledTimes(1);
    });

    it("gives an empty text for a PDF that cannot be opened, and goes on with the other files", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      mocks.pdfPagesToPng.mockRejectedValue(new Error("password required"));
      const ai = await initAI(BASE);
      const texts = await ai.recognizeTexts([Buffer.from("%PDF-1.7 locked"), Buffer.from("two")]);
      expect(texts).toEqual(["", "text of two"]);
      expect(warn).toHaveBeenCalled();
      expect(mocks.terminate).toHaveBeenCalledTimes(1);
    });

    it("does not touch the PDF engine for an image", async () => {
      const ai = await initAI(BASE);
      await ai.recognizeTexts([Buffer.from("one")]);
      expect(mocks.pdfPagesToPng).not.toHaveBeenCalled();
    });
  });

  describe("recognizeTexts", () => {
    it("reads each image in order and returns the texts", async () => {
      const ai = await initAI(BASE);
      const texts = await ai.recognizeTexts([Buffer.from("one"), Buffer.from("two")]);
      expect(texts).toEqual(["text of one", "text of two"]);
      expect(mocks.recognize).toHaveBeenCalledTimes(2);
    });

    it("starts an English worker from the bundled files, with no cache and no download", async () => {
      const ai = await initAI(BASE);
      await ai.recognizeTexts([Buffer.from("one")]);
      expect(mocks.createWorker).toHaveBeenCalledWith("eng", 1, {
        workerPath: path.join(BASE, "ai-lib/dist/dist/ocr-worker.cjs"),
        langPath: path.join(BASE, "ocr-data"),
        gzip: false,
        cacheMethod: "none",
      });
    });

    it("ends the worker after the call, so its memory is free for the next step", async () => {
      const ai = await initAI(BASE);
      await ai.recognizeTexts([Buffer.from("one")]);
      expect(mocks.terminate).toHaveBeenCalledOnce();
    });

    it("ends the worker even when reading an image fails", async () => {
      mocks.recognize.mockRejectedValue(new Error("bad image"));
      const ai = await initAI(BASE);
      await expect(ai.recognizeTexts([Buffer.from("one")])).rejects.toThrow("bad image");
      expect(mocks.terminate).toHaveBeenCalledOnce();
    });

    it("starts a fresh worker for every call", async () => {
      const ai = await initAI(BASE);
      await ai.recognizeTexts([Buffer.from("one")]);
      await ai.recognizeTexts([Buffer.from("two")]);
      expect(mocks.createWorker).toHaveBeenCalledTimes(2);
      expect(mocks.terminate).toHaveBeenCalledTimes(2);
    });

    it("returns no text and still cleans up for no images", async () => {
      const ai = await initAI(BASE);
      expect(await ai.recognizeTexts([])).toEqual([]);
      expect(mocks.terminate).toHaveBeenCalledOnce();
    });
  });
});
