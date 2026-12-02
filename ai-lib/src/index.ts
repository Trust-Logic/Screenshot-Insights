// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import {
  AutoModelForSequenceClassification,
  AutoTokenizer,
  env,
  pipeline,
} from "@huggingface/transformers";
import { createWorker, Worker } from "tesseract.js";
import path from "node:path";
import { isPdf, pdfPagesToPng } from "./pdf";

const MODEL_NAME = "all-MiniLM-L6-v2";
/** Cross-encoder (quantised): reads the question and a text together and scores how well they fit. */
const RERANKER_NAME = "ms-marco-MiniLM-L6-v2";
const RERANK_BATCH = 8;

export interface Ai {
  /**
   * Text (English) of each PNG/JPEG image or PDF (its first pages are drawn as images and read the
   * same way, so a scan in a PDF and a PDF made from text work alike). A PDF that cannot be opened
   * gives an empty text. The OCR worker thread lives only for this call, so its memory is released
   * before the next step in the same container.
   */
  recognizeTexts(images: Buffer[]): Promise<string[]>;
  /** Normalised MiniLM sentence embedding. */
  getVector(text: string): Promise<number[]>;
  /**
   * Relevance of every text to the query (a cross-encoder logit, higher is better; unrelated texts
   * are around -10, a clear match is above 0). The scores keep the order of `texts`. The model is
   * loaded on the first call, so the functions that never rerank do not pay for it.
   */
  rerank(query: string, texts: string[]): Promise<number[]>;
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

  let reranker: Promise<{
    tokenizer: Awaited<ReturnType<typeof AutoTokenizer.from_pretrained>>;
    model: Awaited<ReturnType<typeof AutoModelForSequenceClassification.from_pretrained>>;
  }> | null = null;
  const loadReranker = () => {
    reranker ??= (async () => ({
      tokenizer: await AutoTokenizer.from_pretrained(RERANKER_NAME),
      model: await AutoModelForSequenceClassification.from_pretrained(RERANKER_NAME, {
        device: "cpu",
        dtype: "q8", // models/ms-marco-MiniLM-L6-v2/onnx/model_quantized.onnx
      }),
    }))().catch((err: unknown) => {
      reranker = null; // try again on the next call
      throw err;
    });
    return reranker;
  };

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
        for (const file of images) {
          let pages = [file];
          if (isPdf(file)) {
            try {
              pages = await pdfPagesToPng(file);
            } catch (e) {
              console.warn("A PDF could not be opened, it is indexed without text:", e);
              pages = [];
            }
          }
          const parts: string[] = [];
          for (const page of pages) parts.push((await worker.recognize(page)).data.text);
          texts.push(parts.join("\n\n"));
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

    async rerank(query: string, texts: string[]): Promise<number[]> {
      if (texts.length === 0) return [];
      const { tokenizer, model } = await loadReranker();
      const scores: number[] = [];
      for (let from = 0; from < texts.length; from += RERANK_BATCH) {
        const batch = texts.slice(from, from + RERANK_BATCH);
        const inputs = await tokenizer(new Array<string>(batch.length).fill(query), {
          text_pair: batch,
          padding: true,
          truncation: true,
        });
        const { logits } = await model(inputs);
        for (let i = 0; i < batch.length; i++) scores.push(Number(logits.data[i]));
      }
      return scores;
    },
  };
};
