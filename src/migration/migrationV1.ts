// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import { MigrationRunner } from "@forge/sql/out/migration";

export default (migrationRunner: MigrationRunner): MigrationRunner => {
  return migrationRunner
    .enqueue(
      "v1_MIGRATION0",
      "CREATE TABLE `image_index` ( `id` int AUTO_INCREMENT NOT NULL, `attachment_id` VARCHAR(64) NOT NULL, `issue_key` VARCHAR(64) NOT NULL, `filename` VARCHAR(255) NOT NULL, `tokens` text NOT NULL, `error_tokens` text NOT NULL, `embedding` VECTOR(384) NOT NULL, CONSTRAINT `id` PRIMARY KEY(`id`), CONSTRAINT `uq_image_index_attachment` UNIQUE(`attachment_id`) )",
    )
    .enqueue(
      "v1_MIGRATION1",
      "CREATE INDEX `idx_image_index_issue` ON `image_index` (`issue_key`)",
    );
};
