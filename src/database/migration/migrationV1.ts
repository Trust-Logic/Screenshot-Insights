// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { MigrationRunner } from "@forge/sql/out/migration";

// Random UUID primary keys (VARBINARY(16)) instead of AUTO_INCREMENT: sequential ids create write
// hotspots in TiDB. `created_at` is the date of the attachment in Jira.
export default (migrationRunner: MigrationRunner): MigrationRunner => {
  return migrationRunner
    .enqueue(
      "v1_MIGRATION0",
      "CREATE TABLE `image_index` ( `id` VARBINARY(16) NOT NULL, `attachment_id` VARCHAR(64) NOT NULL, `issue_key` VARCHAR(64) NOT NULL, `filename` VARCHAR(255) NOT NULL, `tokens` text NOT NULL, `error_tokens` text NOT NULL, `full_text` LONGTEXT NULL, `embedding` VECTOR(384) NOT NULL, `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT `id` PRIMARY KEY(`id`), CONSTRAINT `uq_image_index_attachment` UNIQUE(`attachment_id`) )",
    )
    .enqueue("v1_MIGRATION1", "CREATE INDEX `idx_image_index_issue` ON `image_index` (`issue_key`)")
    .enqueue(
      "v1_MIGRATION2",
      "CREATE INDEX `idx_image_index_created` ON `image_index` (`created_at`)",
    )
    .enqueue(
      "v1_MIGRATION3",
      "CREATE TABLE `image_chunk` ( `id` VARBINARY(16) NOT NULL, `attachment_id` VARCHAR(64) NOT NULL, `issue_key` VARCHAR(64) NOT NULL, `part` int NOT NULL, `embedding` VECTOR(384) NOT NULL, `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT `id` PRIMARY KEY(`id`), CONSTRAINT `uq_image_chunk_part` UNIQUE(`attachment_id`, `part`) )",
    )
    .enqueue("v1_MIGRATION4", "CREATE INDEX `idx_image_chunk_issue` ON `image_chunk` (`issue_key`)")
    .enqueue(
      "v1_MIGRATION5",
      "CREATE INDEX `idx_image_chunk_created` ON `image_chunk` (`created_at`)",
    )
    .enqueue(
      "v1_MIGRATION6",
      "CREATE TABLE `index_task` ( `id` VARBINARY(16) NOT NULL, `attachment_id` VARCHAR(64) NOT NULL, `issue_key` VARCHAR(64) NOT NULL, `filename` VARCHAR(255) NOT NULL, `attempts` int NOT NULL DEFAULT 0, `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT `id` PRIMARY KEY(`id`), CONSTRAINT `uq_index_task_attachment` UNIQUE(`attachment_id`) )",
    )
    .enqueue(
      "v1_MIGRATION7",
      "CREATE INDEX `idx_index_task_created` ON `index_task` (`created_at`)",
    );
};
