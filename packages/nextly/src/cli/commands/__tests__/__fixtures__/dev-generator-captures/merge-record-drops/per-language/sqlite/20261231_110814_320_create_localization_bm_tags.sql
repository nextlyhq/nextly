-- Migration: 20261231_110814_320_create_localization_bm_tags
-- Collections: bm_tags
-- Entity scope: touched
-- Generated: localization companion (create-only) (i18n)
-- Localization: {"version":1,"kind":"create-only","entity":"collection","spec":{"dialect":"sqlite","collection":"bm_tags","mainTable":"dc_bm_tags","companionTable":"dc_bm_tags_locales","defaultLocale":"en","parentIdType":"TEXT","columns":[{"name":"label","kind":"text","length":255}],"status":false}}

-- UP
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

-- DOWN
DROP TABLE "dc_bm_tags_locales";
