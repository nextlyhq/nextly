/**
 * The environment `command_run` reports for the database a run reached: the
 * one the site's own environment rule gives it, read with the run's settings,
 * and `none` for a run that reached no database. Reading it never decides a
 * database for a run that reached none, and the reported environments are
 * the environment service's own three, plus `none`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { COMMAND_ENVIRONMENTS } from "@nextlyhq/telemetry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SITE_ENVIRONMENTS } from "../../../domains/environments/environments";
import { loadCliEnvironment, runDatabaseTarget } from "../../environment";
import { targetEnvironment } from "../target-environment";

const LOCAL = "postgresql://app:pw@127.0.0.1:5432/shop";
const REMOTE = "postgresql://app:pw@db.example.com:5432/shop";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "nextly-target-environment-"));
  for (const name of [
    "DB_DIALECT",
    "NODE_ENV",
    "NEXTLY_ENV",
    "VERCEL_ENV",
    "VERCEL",
    "NETLIFY",
    "CONTEXT",
    "RENDER",
    "RAILWAY_ENVIRONMENT_NAME",
  ]) {
    vi.stubEnv(name, undefined);
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

/** A run in `folder` whose line has named its database. */
function reached(url: string | undefined): void {
  vi.stubEnv("DATABASE_URL", url);
  loadCliEnvironment(undefined, folder);
  runDatabaseTarget();
}

describe("the environment of a run's target", () => {
  it("is the environment service's three, plus none", () => {
    expect([...COMMAND_ENVIRONMENTS]).toEqual([...SITE_ENVIRONMENTS, "none"]);
  });

  it("is none for a run that reached no database, and reading it decides none", () => {
    vi.stubEnv("DATABASE_URL", LOCAL);
    loadCliEnvironment(undefined, folder);
    expect(targetEnvironment(process.env)).toBe("none");
    // Still undecided: the answer above did not decide the run's database.
    vi.stubEnv("DATABASE_URL", REMOTE);
    expect(runDatabaseTarget()?.place).toBe("live");
  });

  it("is none for a run whose settings name no database", () => {
    reached(undefined);
    expect(targetEnvironment(process.env)).toBe("none");
  });

  it("is local for a database on this machine", () => {
    reached(LOCAL);
    expect(targetEnvironment(process.env)).toBe("local");
  });

  it("is production for a database on this machine in production mode", () => {
    reached(LOCAL);
    vi.stubEnv("NODE_ENV", "production");
    expect(targetEnvironment(process.env)).toBe("production");
  });

  it("is production for a database elsewhere", () => {
    reached(REMOTE);
    expect(targetEnvironment(process.env)).toBe("production");
  });

  it("is what NEXTLY_ENV names, first", () => {
    reached(REMOTE);
    vi.stubEnv("NEXTLY_ENV", "staging");
    expect(targetEnvironment(process.env)).toBe("staging");
  });
});
