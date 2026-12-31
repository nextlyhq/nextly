-- Migration: record_merge
-- Destructive: this migration deletes data. nextly migrate needs consent: --accept-data-loss=dc_bm_tags (or NEXTLY_ACCEPT_DATA_LOSS=dc_bm_tags)
-- Deletes: table dc_bm_tags_locales, belonging to dc_bm_tags
-- Deletes: table dc_bm_tags: collection bm_tags is no longer in the config
-- Entity scope: touched
-- Settings: bm_tags: removed
-- Generated at: 2026-12-31T11:08:29.724Z
-- Dialect: PostgreSQL

-- UP
DROP TABLE IF EXISTS "dc_bm_tags_locales" CASCADE;

DROP TABLE "dc_bm_tags" CASCADE;

-- DOWN
CREATE TABLE "dc_bm_tags" (
  "_changed_at" timestamp,
  "_changed_by_id" text,
  "_changed_by_kind" varchar,
  "_changed_by_principal_kind" varchar,
  "_revision" int4 NOT NULL DEFAULT 1,
  "created_at" timestamp DEFAULT now(),
  "created_by" text,
  "id" text PRIMARY KEY NOT NULL,
  "slug" text NOT NULL,
  "title" text NOT NULL,
  "updated_at" timestamp DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_dc_bm_tags_created_at" ON "dc_bm_tags" ("created_at");
CREATE INDEX IF NOT EXISTS "idx_dc_bm_tags_created_by" ON "dc_bm_tags" ("created_by");
CREATE UNIQUE INDEX IF NOT EXISTS "idx_dc_bm_tags_slug" ON "dc_bm_tags" ("slug");

CREATE TABLE IF NOT EXISTS "dc_bm_tags_locales" (
  "_parent" TEXT NOT NULL,
  "_locale" VARCHAR(20) NOT NULL,
  "_updated_at" TIMESTAMPTZ,
  "_revision" int4 DEFAULT 1 NOT NULL,
  "_changed_by_kind" varchar(16),
  "_changed_by_id" text,
  "_changed_by_principal_kind" varchar(64),
  "_changed_at" timestamp,
  "label" TEXT,
  PRIMARY KEY ("_parent", "_locale"),
  FOREIGN KEY ("_parent") REFERENCES "dc_bm_tags" ("id") ON DELETE CASCADE
);
