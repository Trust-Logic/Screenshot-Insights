// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import fs from "node:fs";
import path from "node:path";

export interface Ai {
  recognizeTexts(images: Buffer[]): Promise<string[]>;
  getVector(text: string): Promise<number[]>;
  /** Cross-encoder relevance of every text to the query (logit, in the order of `texts`). */
  rerank(query: string, texts: string[]): Promise<number[]>;
}

let aiInitPromise: Promise<Ai> | null = null;

/**
 * The OCR worker script, the native ONNX runtime and the models cannot go through the Forge
 * bundler, so they are built separately (ai-lib/) and shipped with `package.extraFiles`.
 */
export function getAi(): Promise<Ai> {
  aiInitPromise ??= (async () => {
    const sidecarPath = path.join(process.cwd(), "ai-lib/dist/dist/index.mjs");
    try {
      const importDynamic = new Function("modulePath", "return import(modulePath)");
      const module = await importDynamic(sidecarPath);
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
