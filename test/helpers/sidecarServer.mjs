// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

// The real sidecar (Tesseract OCR, MiniLM and the cross-encoder) as a process that stays alive, for
// tests that call it many times (test/helpers/realAi.ts). Like test/helpers/sidecar.mjs it runs
// outside vitest (whose aliases replace both libraries with stubs) and uses the sidecar built by
// test/helpers/buildSidecar.ts. One JSON request per line on stdin:
//   { "id": 1, "op": "ocr", "base64": "..." }  { "id": 2, "op": "embed", "text": "..." }
//   { "id": 3, "op": "rerank", "query": "...", "texts": ["..."] }
// and one line per answer on stdout: "@@" and { "id": 1, "result": ... } or { "id": 1, "error": "..." }.
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = join(tmpdir(), "similar-issue-finder-ocr-sidecar");
const { initAI } = await import(pathToFileURL(join(root, "ai-lib/dist/dist/index.mjs")).href);
const ai = await initAI(root);

const answer = (message) => process.stdout.write(`@@${JSON.stringify(message)}\n`);
process.stdout.write("@@ready\n");

// requests are answered one by one (the OCR worker and the models are not for parallel use)
let queue = Promise.resolve();
createInterface({ input: process.stdin }).on("line", (line) => {
  queue = queue.then(async () => {
    const request = JSON.parse(line);
    try {
      let result;
      if (request.op === "ocr") {
        [result] = await ai.recognizeTexts([Buffer.from(request.base64, "base64")]);
      } else if (request.op === "embed") result = await ai.getVector(request.text);
      else if (request.op === "rerank") result = await ai.rerank(request.query, request.texts);
      else throw new Error(`unknown op ${request.op}`);
      answer({ id: request.id, result });
    } catch (e) {
      answer({ id: request.id, error: String(e?.message ?? e) });
    }
  });
});
