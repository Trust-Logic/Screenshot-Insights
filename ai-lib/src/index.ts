// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import { env, pipeline } from "@huggingface/transformers";
import { createWorker, Worker } from "tesseract.js";
import path from "node:path";

const MODEL_NAME = "all-MiniLM-L6-v2";

export interface Ai {
  /**
   * Text (English) of each PNG/JPEG image. The OCR worker thread lives only for this call, so its
   * memory is released before the next OpenCV call in the same container.
   */
  recognizeTexts(images: Buffer[]): Promise<string[]>;
  /** Normalised MiniLM sentence embedding. */
  getVector(text: string): Promise<number[]>;
}

/**
 * Sidecar bundle: loaded at runtime by the Forge function (see src/ai.ts) because the Forge
 * bundler cannot package the native ONNX runtime, the OCR worker script or the models.
 */
export const initAI = async (basePath: string): Promise<Ai> => {
  env.allowLocalModels = true;
  env.allowRemoteModels = false;
  env.localModelPath = path.join(basePath, "models/");

  const extractor = await pipeline("feature-extraction", MODEL_NAME, {
    device: "cpu",
    dtype: "q8", // models/all-MiniLM-L6-v2/onnx/model_quantized.onnx
  });

  return {
    async recognizeTexts(images: Buffer[]): Promise<string[]> {
      const worker: Worker = await createWorker("eng", 1, {
        workerPath: path.join(basePath, "ai-lib/dist/dist/ocr-worker.cjs"),
        langPath: path.join(basePath, "ocr-data"),
        gzip: false,
        cacheMethod: "none",
      });
      try {
        const texts: string[] = [];
        for (const image of images) {
          texts.push((await worker.recognize(image)).data.text);
        }
        return texts;
      } finally {
        await worker.terminate();
      }
    },

    async getVector(text: string): Promise<number[]> {
      const output = await extractor(text, { pooling: "mean", normalize: true });
      return Array.from(output.data) as number[];
    },
  };
};
