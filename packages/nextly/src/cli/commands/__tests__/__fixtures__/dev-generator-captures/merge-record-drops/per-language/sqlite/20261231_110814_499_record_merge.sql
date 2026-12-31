-- Migration: record_merge
-- Destructive: this migration deletes data. nextly migrate needs consent: --accept-data-loss=dc_bm_tags (or NEXTLY_ACCEPT_DATA_LOSS=dc_bm_tags)
-- Deletes: table dc_bm_tags_locales, belonging to dc_bm_tags
-- Deletes: table dc_bm_tags: collection bm_tags is no longer in the config
-- Entity scope: touched
-- Settings: bm_tags: removed
-- Generated at: 2026-12-31T11:08:14.499Z
-- Dialect: SQLite

-- UP
DROP TABLE IF EXISTS "dc_bm_tags_locales";

DROP TABLE "dc_bm_tags";

-- DOWN
CREATE TABLE "dc_bm_tags" (
  "_changed_at" integer,
  "_changed_by_id" text,
  "_changed_by_kind" text,
  "_changed_by_principal_kind" text,
  "_revision" integer NOT NULL DEFAULT 1,
  "created_at" integer DEFAULT (strftime('%s', 'now')),
  "created_by" text,
  "id" text PRIMARY KEY NOT NULL,
  "slug" text NOT NULL,
  "title" text NOT NULL,
  "updated_at" integer DEFAULT (strftime('%s', 'now'))
);
CREATE INDEX IF NOT EXISTS "idx_dc_bm_tags_created_at" ON "dc_bm_tags" ("created_at");
CREATE INDEX IF NOT EXISTS "idx_dc_bm_tags_created_by" ON "dc_bm_tags" ("created_by");
CREATE UNIQUE INDEX IF NOT EXISTS "idx_dc_bm_tags_slug" ON "dc_bm_tags" ("slug");

CREATE TABLE IF NOT EXISTS "dc_bm_tags_locales" (
  "_parent" TEXT NOT NULL,
  "_locale" VARCHAR(20) NOT NULL,
  "_updated_at" INTEGER,
  "_revision" integer DEFAULT 1 NOT NULL,
  "_changed_by_kind" text,
  "_changed_by_id" text,
  "_changed_by_principal_kind" text,
  "_changed_at" integer,
  "label" TEXT,
  PRIMARY KEY ("_parent", "_locale"),
  FOREIGN KEY ("_parent") REFERENCES "dc_bm_tags" ("id") ON DELETE CASCADE
);
