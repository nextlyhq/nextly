-- Migration: add_size
-- Collections: bm_posts
-- Entity scope: touched
-- Settings: bm_posts: fields.size (added)
-- Generated at: 2026-12-31T11:04:02.456Z
-- Dialect: SQLite

-- UP
ALTER TABLE "dc_bm_posts" ADD COLUMN "size" integer;

-- DOWN
ALTER TABLE "dc_bm_posts" DROP COLUMN "size";
