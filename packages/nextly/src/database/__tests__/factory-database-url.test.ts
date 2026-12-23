/**
 * The connection string the app's adapter is built with, where nothing hands one in.
 *
 * Outside development the app serves traffic, so it connects with the app's URL, the pooled one
 * where the provider pools. In development the app applies schema changes itself (the Schema
 * Builder runs its migration files, and a changed configuration is pushed), so it connects with
 * the direct URL paired with the app's. Where `DATABASE_URL` is unset, `POSTGRES_URL` is the app's
 * URL, as Supabase's Vercel integration names it.
 *
 * The PostgreSQL adapter is replaced by a recorder, so what is asserted is the URL the factory
 * handed it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const NAMES = [
  "NODE_ENV",
  "DB_DIALECT",
  "DATABASE_URL",
  "DATABASE_URL_UNPOOLED",
  "POSTGRES_URL",
  "POSTGRES_URL_NON_POOLING",
  "NEXTLY_SECRET",
  "NEXT_PUBLIC_APP_URL",
] as const;

const POOLED = "postgres://app:secret@ep-one-pooler.example.neon.tech/app";
const DIRECT = "postgres://app:secret@ep-one.example.neon.tech/app";
const SUPABASE_POOLED =
  "postgres://app:secret@pooler.example.supabase.com:6543/postgres";
const SUPABASE_SESSION =
  "postgres://app:secret@pooler.example.supabase.com:5432/postgres";

let saved: Partial<Record<(typeof NAMES)[number], string>> = {};

beforeEach(() => {
  saved = {};
  for (const name of NAMES) {
    if (process.env[name] !== undefined) saved[name] = process.env[name];
    Reflect.deleteProperty(process.env, name);
  }
  vi.resetModules();
});

afterEach(() => {
  for (const name of NAMES) {
    const value = saved[name];
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else Object.assign(process.env, { [name]: value });
  }
  vi.doUnmock("@nextlyhq/adapter-postgres");
  vi.resetModules();
});

/** Runs the factory on `vars` and answers the URL the PostgreSQL adapter was built with. */
async function urlTheAppConnectsWith(
  vars: Partial<Record<(typeof NAMES)[number], string>>
): Promise<string | undefined> {
  Object.assign(process.env, vars);
  const createPostgresAdapter = vi.fn().mockReturnValue({
    connect: vi.fn().mockResolvedValue(undefined),
  });
  vi.doMock("@nextlyhq/adapter-postgres", () => ({ createPostgresAdapter }));
  const { createAdapterFromEnv } = await import("../factory");
  await createAdapterFromEnv();
  const config = createPostgresAdapter.mock.calls[0]?.[0] as
    | { url?: string }
    | undefined;
  return config?.url;
}

const PRODUCTION = {
  NODE_ENV: "production",
  NEXTLY_SECRET: "x".repeat(32),
  NEXT_PUBLIC_APP_URL: "https://example.com",
} as const;

describe("the URL the app's adapter connects with", () => {
  it("is DATABASE_URL in production, with a direct URL beside it", async () => {
    await expect(
      urlTheAppConnectsWith({
        ...PRODUCTION,
        DATABASE_URL: POOLED,
        DATABASE_URL_UNPOOLED: DIRECT,
      })
    ).resolves.toBe(POOLED);
  });

  it("is DATABASE_URL_UNPOOLED in development, where the app changes the schema", async () => {
    await expect(
      urlTheAppConnectsWith({
        NODE_ENV: "development",
        DATABASE_URL: POOLED,
        DATABASE_URL_UNPOOLED: DIRECT,
      })
    ).resolves.toBe(DIRECT);
  });

  it("is DATABASE_URL in development when no direct URL is set", async () => {
    await expect(
      urlTheAppConnectsWith({ NODE_ENV: "development", DATABASE_URL: POOLED })
    ).resolves.toBe(POOLED);
  });

  it("is POSTGRES_URL in production where DATABASE_URL is unset", async () => {
    await expect(
      urlTheAppConnectsWith({
        ...PRODUCTION,
        POSTGRES_URL: SUPABASE_POOLED,
        POSTGRES_URL_NON_POOLING: SUPABASE_SESSION,
      })
    ).resolves.toBe(SUPABASE_POOLED);
  });

  it("is POSTGRES_URL_NON_POOLING in development where POSTGRES_URL is the app's", async () => {
    await expect(
      urlTheAppConnectsWith({
        NODE_ENV: "development",
        POSTGRES_URL: SUPABASE_POOLED,
        POSTGRES_URL_NON_POOLING: SUPABASE_SESSION,
      })
    ).resolves.toBe(SUPABASE_SESSION);
  });
});
