// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import { MigrationRunner } from "@forge/sql/out/migration";

export default (migrationRunner: MigrationRunner): MigrationRunner => {
  return migrationRunner
    .enqueue(
      "v2_MIGRATION0",
      "CREATE TABLE `image_chunk` ( `id` int AUTO_INCREMENT NOT NULL, `attachment_id` VARCHAR(64) NOT NULL, `issue_key` VARCHAR(64) NOT NULL, `part` int NOT NULL, `embedding` VECTOR(384) NOT NULL, CONSTRAINT `id` PRIMARY KEY(`id`), CONSTRAINT `uq_image_chunk_part` UNIQUE(`attachment_id`, `part`) )",
    )
    .enqueue(
      "v2_MIGRATION1",
      "CREATE INDEX `idx_image_chunk_issue` ON `image_chunk` (`issue_key`)",
    );
};
