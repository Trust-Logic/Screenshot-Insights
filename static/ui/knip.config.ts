// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import type { KnipConfig } from "knip";

const config: KnipConfig = {
  project: ["src/*.{ts,tsx}"],
  ignoreDependencies: ["prettier-plugin-pkg"],
};

export default config;
