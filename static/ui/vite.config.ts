// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "path";

// `manifest.yml` serves the Custom UI from static/ui/build-static.
export default defineConfig({
  base: "./",
  plugins: [react()],
  server: { port: 3099 },
  build: {
    outDir: resolve(import.meta.dirname, "build-static"),
    emptyOutDir: true,
  },
});
