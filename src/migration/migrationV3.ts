// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import { MigrationRunner } from "@forge/sql/out/migration";

export default (migrationRunner: MigrationRunner): MigrationRunner => {
  return migrationRunner.enqueue(
    "v3_MIGRATION0",
    "ALTER TABLE `image_index` ADD COLUMN `full_text` LONGTEXT NULL",
  );
};
