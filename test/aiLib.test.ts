import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  env: {} as Record<string, unknown>,
  pipeline: vi.fn(),
  extractor: vi.fn(),
  createWorker: vi.fn(),
  recognize: vi.fn(),
  terminate: vi.fn(),
}));
vi.mock("@huggingface/transformers", () => ({ env: mocks.env, pipeline: mocks.pipeline }));
vi.mock("tesseract.js", () => ({ createWorker: mocks.createWorker }));

import { initAI } from "../ai-lib/src/index";

const BASE = "/function";

beforeEach(() => {
  for (const key of Object.keys(mocks.env)) delete mocks.env[key];
  mocks.extractor.mockReset().mockResolvedValue({ data: new Float32Array([0.5, 0.25]) });
  mocks.pipeline.mockReset().mockResolvedValue(mocks.extractor);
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
