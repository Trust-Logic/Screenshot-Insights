// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import { MigrationRunner } from "@forge/sql/out/migration";
import v1 from "./migrationV1";
import v2 from "./migrationV2";
import v3 from "./migrationV3";

export default async (migrationRunner: MigrationRunner): Promise<MigrationRunner> => {
  v1(migrationRunner);
  v2(migrationRunner);
  v3(migrationRunner);
  return migrationRunner;
};
