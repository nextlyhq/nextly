/**
 * Which variable names the database, for the app and for work that changes the schema.
 *
 * The app reads `DATABASE_URL`, else `POSTGRES_URL` unless `DB_DIALECT` states MySQL or SQLite.
 * Schema work reads the direct URL paired with whichever of those the app read, else the app's
 * own. What separates this from a plausible broken reading: a direct URL is taken only beside its
 * own pair's app URL (never `POSTGRES_URL_NON_POOLING` beside `DATABASE_URL`, and never a direct
 * URL alone), and an empty value counts as unset.
 */
import { describe, expect, it } from "vitest";

import { appDatabaseUrl, schemaDatabaseUrl } from "../database-url";

const NEON_POOLED = "postgres://u:p@ep-one-pooler.example.neon.tech/app";
const NEON_DIRECT = "postgres://u:p@ep-one.example.neon.tech/app";
const SUPABASE_POOLED = "postgres://u:p@pooler.example.supabase.com:6543/db";
const SUPABASE_SESSION = "postgres://u:p@pooler.example.supabase.com:5432/db";

describe("appDatabaseUrl", () => {
  it("is DATABASE_URL where it is set", () => {
    expect(
      appDatabaseUrl({
        DATABASE_URL: NEON_POOLED,
        POSTGRES_URL: SUPABASE_POOLED,
      })
    ).toEqual({ name: "DATABASE_URL", url: NEON_POOLED });
  });

  it("is POSTGRES_URL where DATABASE_URL is unset or empty", () => {
    const expected = { name: "POSTGRES_URL", url: SUPABASE_POOLED };
    expect(appDatabaseUrl({ POSTGRES_URL: SUPABASE_POOLED })).toEqual(expected);
    expect(
      appDatabaseUrl({ DATABASE_URL: "", POSTGRES_URL: SUPABASE_POOLED })
    ).toEqual(expected);
    expect(
      appDatabaseUrl({
        DB_DIALECT: "postgresql",
        POSTGRES_URL: SUPABASE_POOLED,
      })
    ).toEqual(expected);
  });

  it.each(["mysql", "sqlite"])(
    "never reads POSTGRES_URL where DB_DIALECT states %s",
    dialect => {
      expect(
        appDatabaseUrl({ DB_DIALECT: dialect, POSTGRES_URL: SUPABASE_POOLED })
      ).toBeUndefined();
    }
  );

  it("is undefined where neither is set, a direct URL alone included", () => {
    expect(appDatabaseUrl({})).toBeUndefined();
    expect(
      appDatabaseUrl({ DATABASE_URL_UNPOOLED: NEON_DIRECT })
    ).toBeUndefined();
    expect(appDatabaseUrl({ POSTGRES_URL: "" })).toBeUndefined();
  });
});

describe("schemaDatabaseUrl", () => {
  it("is DATABASE_URL_UNPOOLED beside DATABASE_URL", () => {
    expect(
      schemaDatabaseUrl({
        DATABASE_URL: NEON_POOLED,
        DATABASE_URL_UNPOOLED: NEON_DIRECT,
      })
    ).toEqual({ name: "DATABASE_URL_UNPOOLED", url: NEON_DIRECT });
  });

  it("is POSTGRES_URL_NON_POOLING beside POSTGRES_URL", () => {
    expect(
      schemaDatabaseUrl({
        POSTGRES_URL: SUPABASE_POOLED,
        POSTGRES_URL_NON_POOLING: SUPABASE_SESSION,
      })
    ).toEqual({ name: "POSTGRES_URL_NON_POOLING", url: SUPABASE_SESSION });
  });

  it("is the app's URL where its pair has no direct URL", () => {
    expect(schemaDatabaseUrl({ DATABASE_URL: NEON_POOLED })).toEqual({
      name: "DATABASE_URL",
      url: NEON_POOLED,
    });
    expect(
      schemaDatabaseUrl({
        DATABASE_URL: NEON_POOLED,
        DATABASE_URL_UNPOOLED: "",
      })
    ).toEqual({ name: "DATABASE_URL", url: NEON_POOLED });
  });

  it("never takes another pair's direct URL", () => {
    expect(
      schemaDatabaseUrl({
        DATABASE_URL: NEON_POOLED,
        POSTGRES_URL_NON_POOLING: SUPABASE_SESSION,
      })
    ).toEqual({ name: "DATABASE_URL", url: NEON_POOLED });
    expect(
      schemaDatabaseUrl({
        POSTGRES_URL: SUPABASE_POOLED,
        DATABASE_URL_UNPOOLED: NEON_DIRECT,
      })
    ).toEqual({ name: "POSTGRES_URL", url: SUPABASE_POOLED });
  });

  it("is undefined for a direct URL alone", () => {
    expect(
      schemaDatabaseUrl({ DATABASE_URL_UNPOOLED: NEON_DIRECT })
    ).toBeUndefined();
    expect(
      schemaDatabaseUrl({ POSTGRES_URL_NON_POOLING: SUPABASE_SESSION })
    ).toBeUndefined();
  });

  it("follows DB_DIALECT: a MySQL project never pairs POSTGRES_URL", () => {
    expect(
      schemaDatabaseUrl({
        DB_DIALECT: "mysql",
        POSTGRES_URL: SUPABASE_POOLED,
        POSTGRES_URL_NON_POOLING: SUPABASE_SESSION,
      })
    ).toBeUndefined();
  });
});
