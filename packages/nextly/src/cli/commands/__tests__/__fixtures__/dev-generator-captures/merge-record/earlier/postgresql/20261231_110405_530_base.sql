-- Migration: base
-- Collections: bm_posts
-- Entity scope: touched
-- Settings: bm_posts: added
-- Generated at: 2026-12-31T11:04:05.530Z
-- Dialect: PostgreSQL

-- UP
CREATE TABLE "dc_bm_posts" (
  "id" text PRIMARY KEY NOT NULL,
  "created_at" timestamp DEFAULT now(),
  "updated_at" timestamp DEFAULT now(),
  "created_by" text,
  "_revision" int4 NOT NULL DEFAULT 1,
  "_changed_by_kind" varchar,
  "_changed_by_id" text,
  "_changed_by_principal_kind" varchar,
  "_changed_at" timestamp,
  "slug" text NOT NULL,
  "title" text
);
CREATE UNIQUE INDEX IF NOT EXISTS "idx_dc_bm_posts_slug" ON "dc_bm_posts" ("slug");
CREATE INDEX IF NOT EXISTS "idx_dc_bm_posts_created_by" ON "dc_bm_posts" ("created_by");
CREATE INDEX IF NOT EXISTS "idx_dc_bm_posts_created_at" ON "dc_bm_posts" ("created_at");

-- DOWN
DROP TABLE "dc_bm_posts" CASCADE;
