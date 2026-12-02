// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { MigrationRunner } from "@forge/sql/out/migration";
import v1 from "./migrationV1";

export default async (migrationRunner: MigrationRunner): Promise<MigrationRunner> => {
  v1(migrationRunner);
  return migrationRunner;
};
