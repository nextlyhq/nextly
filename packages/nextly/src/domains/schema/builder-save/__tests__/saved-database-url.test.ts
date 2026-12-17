/**
 * The database a Builder save's record, an environment stamp and `nextly migrate` name is the
 * app's, whichever URL a connection used to reach it.
 *
 * A save made in development records the database it wrote to, and `nextly migrate` settles only
 * a record naming the database it reaches. A pooled and a direct URL reach one database through
 * different hosts (Neon's `-pooler` host, Supabase's pooler and `db.` hosts), so naming the
 * database by the URL a connection used would make one database two places: the CLI, which
 * connects directly, would pass over a save the app recorded. So the name is always the app's
 * URL's: `DATABASE_URL`, else `POSTGRES_URL`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  appDatabaseIdentity,
  databaseIdentity,
  savedDatabase,
} from "../saved-database";

const POOLED = "postgresql://app:pw@ep-one-pooler.example.neon.tech/shop";
const DIRECT = "postgresql://app:pw@ep-one.example.neon.tech/shop";

beforeEach(() => {
  for (const name of [
    "DB_DIALECT",
    "DATABASE_URL",
    "DATABASE_URL_UNPOOLED",
    "POSTGRES_URL",
    "POSTGRES_URL_NON_POOLING",
  ]) {
    vi.stubEnv(name, undefined);
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the database a save and a migration name", () => {
  it("is the app's URL's, with a direct URL set beside it", () => {
    vi.stubEnv("DATABASE_URL", POOLED);
    vi.stubEnv("DATABASE_URL_UNPOOLED", DIRECT);
    expect(appDatabaseIdentity()).toBe(databaseIdentity(POOLED));
    expect(appDatabaseIdentity()).not.toBe(databaseIdentity(DIRECT));
    expect(savedDatabase(false)).toBe(appDatabaseIdentity());
  });

  it("is POSTGRES_URL's where DATABASE_URL is unset", () => {
    vi.stubEnv("POSTGRES_URL", POOLED);
    expect(savedDatabase(false)).toBe(databaseIdentity(POOLED));
  });
});
