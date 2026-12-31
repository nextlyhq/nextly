-- Migration: record_merge
-- Collections: bm_posts
-- Entity scope: touched
-- Settings: bm_posts: fields.color (added)
-- Generated at: 2026-12-31T11:04:02.489Z
-- Dialect: SQLite

-- UP
ALTER TABLE "dc_bm_posts" ADD COLUMN "color" integer;

-- DOWN
ALTER TABLE "dc_bm_posts" DROP COLUMN "color";
