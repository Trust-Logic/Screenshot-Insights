// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import fs from "node:fs";
import path from "node:path";
import { injectable } from "inversify";

interface Ai {
  recognizeTexts(images: Buffer[]): Promise<string[]>;
  getVector(text: string): Promise<number[]>;
  rerank(query: string, texts: string[]): Promise<number[]>;
}

let aiInitPromise: Promise<Ai> | null = null;

/**
 * The OCR worker script, the native ONNX runtime and the models cannot go through the Forge
 * bundler, so they are built separately (ai-lib/) and shipped with `package.extraFiles`.
 */
function loadAi(): Promise<Ai> {
  aiInitPromise ??= (async () => {
    const sidecarPath = path.join(process.cwd(), "ai-lib/dist/dist/index.mjs");
    try {
      // The Forge bundler cannot follow an import of the sidecar, so the import is made at run
      // time. The path is a constant of the app (no user data reaches it), and the function body
      // is a fixed string.
      const importDynamic = new Function("modulePath", "return import(modulePath)"); // NOSONAR
      const module = await importDynamic(sidecarPath); // NOSONAR
      return (await module.initAI(process.cwd())) as Ai;
    } catch (err) {
      aiInitPromise = null;
      const binding = path.join(
        process.cwd(),
        `ai-lib/dist/bin/napi-v6/${process.platform}/${process.arch}/onnxruntime_binding.node`,
      );
      console.error(
        `Failed to load AI sidecar bundle (native binding present: ${fs.existsSync(binding)}):`,
        err,
      );
      throw err;
    }
  })();
  return aiInitPromise;
}

/** OCR, embeddings and the cross-encoder; the models are loaded on first use. */
@injectable()
export class AiService {
  async recognizeTexts(images: Buffer[]): Promise<string[]> {
    return (await loadAi()).recognizeTexts(images);
  }

  async getVector(text: string): Promise<number[]> {
    return (await loadAi()).getVector(text);
  }

  /** Cross-encoder relevance of every text to the query (logit, in the order of `texts`). */
  async rerank(query: string, texts: string[]): Promise<number[]> {
    return (await loadAi()).rerank(query, texts);
  }
}
