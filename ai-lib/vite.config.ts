// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { defineConfig, type LibraryFormats, type Plugin, type SSROptions, UserConfig } from "vite";
import path from "path";

/**
 * transformers.js loads the native ONNX runtime with createRequire(...)("onnxruntime-node"), which
 * a bundler cannot follow, and a deployed Forge function has no node_modules. Turn it into a
 * static import so the runtime's JavaScript is bundled; its .node binary is loaded from
 * dist/bin/napi-v6/<platform>/<arch> (copied by build-worker.mjs).
 */
const inlineOnnxRuntime: Plugin = {
  name: "inline-onnxruntime-node",
  enforce: "pre",
  transform(code, id) {
    const call = 'requireFromHere("onnxruntime-node")';
    if (!id.includes("transformers.node") || !code.includes(call)) return null;
    return {
      code:
        'import * as __ortNode from "onnxruntime-node";\n' +
        code.replace(call, "(__ortNode.default ?? __ortNode)"),
      map: null,
    };
  },
};

/**
 * Builds the sidecar bundle (see build-worker.mjs for the OCR worker and the native runtime).
 *   production:arm64 | production:x86_64 - everything bundled, for `forge deploy`
 *   tunnel                               - dependencies stay in node_modules, for `forge tunnel`
 */
export default defineConfig((config: UserConfig) => {
  const mode = (config.mode ?? "").toLowerCase().trim();
  const isProduction = mode === "production:arm64" || mode === "production:x86_64";
  if (!isProduction && mode !== "tunnel") {
    throw new Error(
      'Unknown mode. Use "production:arm64", "production:x86_64" or "tunnel" (vite build --mode ...).',
    );
  }

  const noExternal: SSROptions["noExternal"] = isProduction
    ? true
    : ["@huggingface/transformers", "@xenova/transformers", "onnxruntime-web"];

  return {
    plugins: isProduction ? [inlineOnnxRuntime] : [],
    resolve: {
      alias: {
        sharp: path.resolve(import.meta.dirname, "src/sharp-stub.ts"),
      },
    },
    ssr: {
      noExternal,
    },
    build: {
      lib: {
        entry: path.resolve(import.meta.dirname, "src/index.ts"),
        name: "ForgeAI",
        fileName: "index",
        formats: ["es"] as LibraryFormats[],
      },
      minify: "esbuild" as const,
      rollupOptions: {
        external: [/^node:.*$/],
        output: {
          entryFileNames: `dist/index.mjs`,
          inlineDynamicImports: true,
          // CommonJS code bundled into this ES module (tesseract.js) reads __dirname at load time.
          banner: [
            'import { fileURLToPath as __fileURLToPath } from "node:url";',
            'import { dirname as __dirnameOf } from "node:path";',
            "const __filename = __fileURLToPath(import.meta.url);",
            "const __dirname = __dirnameOf(__filename);",
          ].join("\n"),
        },
      },
      ssr: true,
      target: "node24",
    },
  };
});
