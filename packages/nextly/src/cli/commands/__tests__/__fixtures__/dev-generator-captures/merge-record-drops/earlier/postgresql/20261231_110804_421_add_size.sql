-- Migration: add_size
-- Collections: bm_posts
-- Entity scope: touched
-- Settings: bm_posts: fields.size (added)
-- Generated at: 2026-12-31T11:08:04.421Z
-- Dialect: PostgreSQL

-- UP
ALTER TABLE "dc_bm_posts" ADD COLUMN "size" int4;

-- DOWN
ALTER TABLE "dc_bm_posts" DROP COLUMN "size";
