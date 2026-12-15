/**
 * The database a CLI command connects to, and how its first line names it.
 *
 * Every command changes or reads the schema, so it connects over the direct URL paired with the
 * app's: `DATABASE_URL_UNPOOLED` beside `DATABASE_URL` (Neon's Vercel integration sets both),
 * `POSTGRES_URL_NON_POOLING` beside `POSTGRES_URL` (Supabase's sets these and no `DATABASE_URL`).
 * A direct URL is taken only beside its own pair's app URL, so a URL another integration left
 * never sends a migration to another database. The run's line names the host it connects to and
 * the variable that named it.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { databaseEnvError } from "../errors/areas/database";
import { loadCliEnvironment, modeLine } from "../environment";
import { validateDatabaseEnv } from "../utils/adapter";

const NEON_POOLED = "postgresql://app:pw@ep-one-pooler.example.neon.tech/shop";
const NEON_DIRECT = "postgresql://app:pw@ep-one.example.neon.tech/shop";
const SUPABASE_POOLED =
  "postgresql://app:pw@pooler.example.supabase.com:6543/postgres";
const SUPABASE_SESSION =
  "postgresql://app:pw@pooler.example.supabase.com:5432/postgres";

const NAMES = [
  "DB_DIALECT",
  "DATABASE_URL",
  "DATABASE_URL_UNPOOLED",
  "POSTGRES_URL",
  "POSTGRES_URL_NON_POOLING",
] as const;

let folder: string;
beforeEach(() => {
  // A project with no environment files: every variable is the process's own.
  folder = mkdtempSync(join(tmpdir(), "nextly-cli-url-"));
  for (const name of NAMES) vi.stubEnv(name, undefined);
  vi.stubEnv("NODE_ENV", undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

function stub(vars: Partial<Record<(typeof NAMES)[number], string>>): void {
  for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value);
}

describe("the URL a CLI command connects with", () => {
  it("is DATABASE_URL_UNPOOLED where it is set beside DATABASE_URL", () => {
    stub({ DATABASE_URL: NEON_POOLED, DATABASE_URL_UNPOOLED: NEON_DIRECT });
    expect(validateDatabaseEnv()).toMatchObject({
      valid: true,
      dialect: "postgresql",
      databaseUrl: NEON_DIRECT,
    });
  });

  it("is DATABASE_URL where no direct URL is set", () => {
    stub({ DATABASE_URL: NEON_POOLED });
    expect(validateDatabaseEnv().databaseUrl).toBe(NEON_POOLED);
  });

  it("is POSTGRES_URL_NON_POOLING where POSTGRES_URL is the app's", () => {
    stub({
      POSTGRES_URL: SUPABASE_POOLED,
      POSTGRES_URL_NON_POOLING: SUPABASE_SESSION,
    });
    expect(validateDatabaseEnv()).toMatchObject({
      valid: true,
      databaseUrl: SUPABASE_SESSION,
    });
  });

  it("never pairs DATABASE_URL with another integration's direct URL", () => {
    stub({
      DATABASE_URL: NEON_POOLED,
      POSTGRES_URL: SUPABASE_POOLED,
      POSTGRES_URL_NON_POOLING: SUPABASE_SESSION,
    });
    expect(validateDatabaseEnv().databaseUrl).toBe(NEON_POOLED);
  });

  it("is refused for a direct URL alone, naming the app's variables", () => {
    stub({ DATABASE_URL_UNPOOLED: NEON_DIRECT });
    const validation = validateDatabaseEnv();
    expect(validation).toMatchObject({ valid: false, problem: "url-missing" });
    const error = databaseEnvError(validation);
    expect(`${error.what} ${error.why}`).toMatch(
      /DATABASE_URL[\s\S]*POSTGRES_URL/
    );
  });
});

describe("the line naming a run's database", () => {
  it("names the direct host and the variable it came from", () => {
    stub({ DATABASE_URL: NEON_POOLED, DATABASE_URL_UNPOOLED: NEON_DIRECT });
    loadCliEnvironment(undefined, folder);
    expect(modeLine()).toBe(
      "● LIVE database ep-one.example.neon.tech:5432/shop · PostgreSQL (development; DATABASE_URL_UNPOOLED from the process environment)"
    );
  });
});
