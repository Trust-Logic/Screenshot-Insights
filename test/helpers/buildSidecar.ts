// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

/** Where the sidecar for this machine is built; test/helpers/sidecar.mjs reads it from here. */
const SIDECAR_ROOT = join(tmpdir(), "similar-issue-finder-ocr-sidecar");

const project = resolve(import.meta.dirname, "../..");

/**
 * Vitest global setup: builds the sidecar (Tesseract OCR and MiniLM) for this machine in tunnel
 * mode, in a temporary folder, so the document tests always run on the real OCR. The production
 * sidecar in ai-lib/dist is for Forge (linux arm64) and is not touched. It needs the dependencies
 * of ai-lib (`npm --prefix ai-lib install`), the models and the OCR data of the project.
 */
export default function setup() {
  const aiLib = join(project, "ai-lib");
  if (!existsSync(join(aiLib, "node_modules/vite"))) {
    throw new Error(
      "The document tests need the sidecar dependencies: npm --prefix ai-lib install",
    );
  }
  rmSync(SIDECAR_ROOT, { recursive: true, force: true });
  const copy = join(SIDECAR_ROOT, "ai-lib");
  mkdirSync(copy, { recursive: true });
  cpSync(aiLib, copy, {
    recursive: true,
    filter: (source) => !/^(node_modules|dist)(\/|$)/.test(relative(aiLib, source)),
  });
  symlinkSync(join(aiLib, "node_modules"), join(copy, "node_modules"));
  symlinkSync(join(project, "models"), join(SIDECAR_ROOT, "models"));
  symlinkSync(join(project, "ocr-data"), join(SIDECAR_ROOT, "ocr-data"));
  execFileSync(
    "node",
    [join(aiLib, "node_modules/vite/bin/vite.js"), "build", "--mode", "tunnel"],
    {
      cwd: copy,
      stdio: "pipe",
    },
  );
  execFileSync("node", ["build-worker.mjs"], { cwd: copy, stdio: "pipe" });

  return () => rmSync(SIDECAR_ROOT, { recursive: true, force: true });
}
