/**
 * The app's database URL as the environment's schema resolves it: `DATABASE_URL`, else
 * `POSTGRES_URL` (Supabase's Vercel integration sets no `DATABASE_URL`), never for a project that
 * states MySQL or SQLite; and a refusal that names both where neither is set.
 */
import { describe, expect, it } from "vitest";

import { validateEnvObject } from "../env";

const POOLED =
  "postgres://app:secret@pooler.example.supabase.com:6543/postgres";
const OWN = "postgres://app:secret@db.example.com:5432/app";

describe("the app's database URL in the environment", () => {
  it("is POSTGRES_URL where DATABASE_URL is unset", () => {
    const env = validateEnvObject({ POSTGRES_URL: POOLED });
    expect(env.DATABASE_URL).toBe(POOLED);
    expect(env.DB_DIALECT).toBe("postgresql");
  });

  it("is POSTGRES_URL where DATABASE_URL is empty", () => {
    expect(
      validateEnvObject({ DATABASE_URL: "", POSTGRES_URL: POOLED }).DATABASE_URL
    ).toBe(POOLED);
  });

  it("is DATABASE_URL where both are set", () => {
    expect(
      validateEnvObject({ DATABASE_URL: OWN, POSTGRES_URL: POOLED })
        .DATABASE_URL
    ).toBe(OWN);
  });

  it("never reads POSTGRES_URL for a project that states MySQL", () => {
    expect(() =>
      validateEnvObject({ DB_DIALECT: "mysql", POSTGRES_URL: POOLED })
    ).toThrow(/DATABASE_URL/);
  });

  it("never reads POSTGRES_URL for a project that states SQLite", () => {
    expect(
      validateEnvObject({ DB_DIALECT: "sqlite", POSTGRES_URL: POOLED })
        .DATABASE_URL
    ).toBeUndefined();
  });

  it("is refused where neither is set, naming both", () => {
    expect(() => validateEnvObject({ DB_DIALECT: "postgresql" })).toThrow(
      /DATABASE_URL[\s\S]*POSTGRES_URL/
    );
  });
});
