// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      // the sidecar's own dependencies are not needed (or installed) for the unit tests
      "@huggingface/transformers": resolve(import.meta.dirname, "test/stubs/transformers.ts"),
      "tesseract.js": resolve(import.meta.dirname, "test/stubs/tesseract.ts"),
      "@hyzyla/pdfium/inline": resolve(import.meta.dirname, "test/stubs/pdfium.ts"),
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    // builds the real OCR sidecar for this machine, for test/documents.ocr.test.ts
    globalSetup: ["test/helpers/buildSidecar.ts"],
    environment: "node",
    restoreMocks: true,
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "lcov"],
      include: ["src/**/*.ts", "ai-lib/src/**/*.ts"],
      // schema and migrations are declarations; the sharp stub is an empty module
      exclude: [
        "src/database/DbUtils.ts",
        "src/database/entities/**",
        "src/database/migration/**",
        "src/constants/**",
        "ai-lib/src/sharp-stub.ts",
      ],
    },
  },
});
