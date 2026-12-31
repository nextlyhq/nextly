-- Migration: base
-- Collections: bm_posts, bm_tags
-- Entity scope: touched
-- Settings: bm_posts: added
-- Settings: bm_tags: added
-- Generated at: 2026-12-31T11:07:52.158Z
-- Dialect: SQLite

-- UP
CREATE TABLE "dc_bm_posts" (
  "id" text PRIMARY KEY NOT NULL,
  "created_at" integer DEFAULT (strftime('%s', 'now')),
  "updated_at" integer DEFAULT (strftime('%s', 'now')),
  "created_by" text,
  "_revision" integer NOT NULL DEFAULT 1,
  "_changed_by_kind" text,
  "_changed_by_id" text,
  "_changed_by_principal_kind" text,
  "_changed_at" integer,
  "slug" text NOT NULL,
  "title" text
);
CREATE UNIQUE INDEX IF NOT EXISTS "idx_dc_bm_posts_slug" ON "dc_bm_posts" ("slug");
CREATE INDEX IF NOT EXISTS "idx_dc_bm_posts_created_by" ON "dc_bm_posts" ("created_by");
CREATE INDEX IF NOT EXISTS "idx_dc_bm_posts_created_at" ON "dc_bm_posts" ("created_at");

CREATE TABLE "dc_bm_tags" (
  "id" text PRIMARY KEY NOT NULL,
  "created_at" integer DEFAULT (strftime('%s', 'now')),
  "updated_at" integer DEFAULT (strftime('%s', 'now')),
  "created_by" text,
  "_revision" integer NOT NULL DEFAULT 1,
  "_changed_by_kind" text,
  "_changed_by_id" text,
  "_changed_by_principal_kind" text,
  "_changed_at" integer,
  "title" text NOT NULL,
  "slug" text NOT NULL,
  "label" text
);
CREATE UNIQUE INDEX IF NOT EXISTS "idx_dc_bm_tags_slug" ON "dc_bm_tags" ("slug");
CREATE INDEX IF NOT EXISTS "idx_dc_bm_tags_created_by" ON "dc_bm_tags" ("created_by");
CREATE INDEX IF NOT EXISTS "idx_dc_bm_tags_created_at" ON "dc_bm_tags" ("created_at");

-- DOWN
DROP TABLE "dc_bm_tags";

DROP TABLE "dc_bm_posts";
