-- Migration: record_merge
-- Destructive: this migration deletes data. nextly migrate needs consent: --accept-data-loss=dc_bm_tags (or NEXTLY_ACCEPT_DATA_LOSS=dc_bm_tags)
-- Deletes: table dc_bm_tags_locales, belonging to dc_bm_tags
-- Deletes: table dc_bm_tags: collection bm_tags is no longer in the config
-- Entity scope: touched
-- Settings: bm_tags: removed
-- Generated at: 2026-12-31T11:08:35.915Z
-- Dialect: MySQL

-- UP
DROP TABLE IF EXISTS `dc_bm_tags_locales`;

DROP TABLE `dc_bm_tags`;

-- DOWN
CREATE TABLE `dc_bm_tags` (
  `_changed_at` timestamp,
  `_changed_by_id` varchar(255),
  `_changed_by_kind` varchar(16),
  `_changed_by_principal_kind` varchar(64),
  `_revision` int NOT NULL DEFAULT 1,
  `created_at` timestamp DEFAULT CURRENT_TIMESTAMP,
  `created_by` varchar(191),
  `id` varchar(36) PRIMARY KEY NOT NULL,
  `slug` varchar(255) COLLATE utf8mb4_0900_bin NOT NULL,
  `title` varchar(255) NOT NULL,
  `updated_at` timestamp DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX `idx_dc_bm_tags_created_at` ON `dc_bm_tags` (`created_at`);
CREATE INDEX `idx_dc_bm_tags_created_by` ON `dc_bm_tags` (`created_by`);
CREATE UNIQUE INDEX `idx_dc_bm_tags_slug` ON `dc_bm_tags` (`slug`);

CREATE TABLE IF NOT EXISTS `dc_bm_tags_locales` (
  `_parent` VARCHAR(36) NOT NULL,
  `_locale` VARCHAR(20) NOT NULL,
  `_updated_at` DATETIME(3),
  `_revision` int DEFAULT 1 NOT NULL,
  `_changed_by_kind` varchar(16),
  `_changed_by_id` varchar(255),
  `_changed_by_principal_kind` varchar(64),
  `_changed_at` timestamp,
  `label` VARCHAR(255),
  PRIMARY KEY (`_parent`, `_locale`),
  FOREIGN KEY (`_parent`) REFERENCES `dc_bm_tags` (`id`) ON DELETE CASCADE
);
