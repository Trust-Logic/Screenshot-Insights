// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

// Runs the real sidecar (Tesseract OCR, MiniLM and the cross-encoder) in a plain Node process, outside vitest, whose
// module aliases replace both libraries with stubs. Reads one JSON request on stdin,
//   { "ocr": ["path.png", ...], "embed": ["text", ...], "rerank": [{ "query": "...", "texts": [...] }] }
// and prints "@@RESULT@@" and the JSON answer { "ocr": ["text", ...], "embed": [[...], ...], "rerank": [[logit, ...], ...] }.
// The sidecar is the one built for this machine by test/helpers/buildSidecar.ts (vitest global setup).
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = join(tmpdir(), "similar-issue-finder-ocr-sidecar");
const request = JSON.parse(readFileSync(0, "utf8"));
const { initAI } = await import(pathToFileURL(join(root, "ai-lib/dist/dist/index.mjs")).href);
const ai = await initAI(root);

const answer = { ocr: [], embed: [], rerank: [] };
for (const file of request.ocr ?? []) {
  const [text] = await ai.recognizeTexts([readFileSync(file)]);
  answer.ocr.push(text);
}
for (const text of request.embed ?? []) answer.embed.push(await ai.getVector(text));
for (const r of request.rerank ?? []) answer.rerank.push(await ai.rerank(r.query, r.texts));
// exit only after the pipe has taken everything (a long answer is cut otherwise)
process.stdout.write(`\n@@RESULT@@${JSON.stringify(answer)}\n`, () => process.exit(0));
