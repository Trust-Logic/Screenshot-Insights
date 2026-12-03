// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { MigrationRunner } from "@forge/sql/out/migration";
import v1 from "./migrationV1";

/** The steps of the schema in order. A new `migrationV<N>` is added here, and the version rises by itself. */
const STEPS = [v1];

/** How many steps the schema has: the app knows by it whether the database is up to date (src/schema.ts). */
export const MIGRATION_VERSION = STEPS.length;

export default async (migrationRunner: MigrationRunner): Promise<MigrationRunner> => {
  for (const step of STEPS) step(migrationRunner);
  return migrationRunner;
};
