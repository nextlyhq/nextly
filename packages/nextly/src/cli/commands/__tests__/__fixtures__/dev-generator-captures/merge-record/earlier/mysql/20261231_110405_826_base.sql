-- Migration: base
-- Collections: bm_posts
-- Entity scope: touched
-- Settings: bm_posts: added
-- Generated at: 2026-12-31T11:04:05.826Z
-- Dialect: MySQL

-- UP
CREATE TABLE `dc_bm_posts` (
  `id` varchar(36) PRIMARY KEY NOT NULL,
  `created_at` timestamp DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp DEFAULT CURRENT_TIMESTAMP,
  `created_by` varchar(191),
  `_revision` int NOT NULL DEFAULT 1,
  `_changed_by_kind` varchar(16),
  `_changed_by_id` varchar(255),
  `_changed_by_principal_kind` varchar(64),
  `_changed_at` timestamp,
  `slug` varchar(255) COLLATE utf8mb4_0900_bin NOT NULL,
  `title` varchar(255)
);
CREATE UNIQUE INDEX `idx_dc_bm_posts_slug` ON `dc_bm_posts` (`slug`);
CREATE INDEX `idx_dc_bm_posts_created_by` ON `dc_bm_posts` (`created_by`);
CREATE INDEX `idx_dc_bm_posts_created_at` ON `dc_bm_posts` (`created_at`);

-- DOWN
DROP TABLE `dc_bm_posts`;
