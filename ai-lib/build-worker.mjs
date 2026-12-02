// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

// Bundles the Tesseract worker script into one file. In Node the OCR core loads its WebAssembly
// binary from the directory of the bundle, so the core binaries are copied next to it. (The Node
// worker script selects the non-"lstm" cores: it compares a boolean with numeric OEM constants.)
import { build } from "esbuild";
import { copyFileSync, cpSync, mkdirSync, rmSync } from "node:fs";

const outDir = "dist/dist";
mkdirSync(outDir, { recursive: true });
await build({
  entryPoints: ["node_modules/tesseract.js/src/worker-script/node/index.js"],
  outfile: `${outDir}/ocr-worker.cjs`,
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node24",
  minify: true,
});
for (const variant of ["relaxedsimd", "simd", ""]) {
  const name = variant ? `tesseract-core-${variant}.wasm` : "tesseract-core.wasm";
  copyFileSync(`node_modules/tesseract.js-core/${name}`, `${outDir}/${name}`);
}

// The native ONNX runtime binary is loaded by the bundled onnxruntime-node from
// ../bin/napi-v6/<platform>/<arch> relative to dist/dist/index.mjs. Only for the deployed build.
const arch = process.env.ORT_ARCH;
if (arch) {
  const target = `dist/bin/napi-v6/linux/${arch}`;
  rmSync("dist/bin", { recursive: true, force: true });
  cpSync(`node_modules/onnxruntime-node/bin/napi-v6/linux/${arch}`, target, { recursive: true });
}
