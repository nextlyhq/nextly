/**
 * Who approved a plugin's access is looked up in the project the command was
 * aimed at (`--cwd`), not the folder it was started from: the person chosen
 * for that project and its database, and a relative SQLite path read as that
 * project's file. The database and the person's lookup are stood in for, so
 * what the lookup was asked is what this observes.
 */
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const asked = vi.hoisted(() => ({
  projectFolder: undefined as string | undefined,
  databaseUrl: undefined as string | undefined,
  // The folder the run's environment files were read from, if any.
  environment: undefined as string | undefined,
}));

vi.mock("../../environment", async importOriginal => ({
  ...(await importOriginal<typeof import("../../environment")>()),
  environmentFolder: () => asked.environment,
}));

vi.mock("../../local-owner/acting-person", () => ({
  resolveActingPerson: async (
    _adapter: unknown,
    place: { projectFolder: string }
  ) => {
    asked.projectFolder = place.projectFolder;
    return {
      kind: "person",
      userId: "1",
      email: "ada@example.com",
      name: "Ada Lovelace",
      role: "Super Admin",
      chosen: false,
    };
  },
}));

vi.mock("../../utils/adapter", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/adapter")>()),
  openDryRunAdapter: async (options: { databaseUrl: string }) => {
    asked.databaseUrl = options.databaseUrl;
    return { disconnect: async () => {} };
  },
}));

vi.mock("../../utils/config-loader", () => ({
  loadConfig: async () => ({ config: {} }),
  clearConfigCache: () => {},
}));

const { whoApproves } = await import("./access-record");

let project: string;

beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "nextly-access-owner-"));
  vi.stubEnv("DB_DIALECT", "sqlite");
  vi.stubEnv("DATABASE_URL", "file:./data/nextly.db");
  asked.projectFolder = undefined;
  asked.databaseUrl = undefined;
  asked.environment = undefined;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(project, { recursive: true, force: true });
});

describe("whoApproves, from a run aimed at another folder", () => {
  it("looks the local owner up in the project --cwd names, its SQLite file that project's", async () => {
    // The run starts elsewhere: the folder this suite runs from is not the project.
    expect(resolve(process.cwd())).not.toBe(resolve(project));
    const by = await whoApproves({ cwd: project });
    expect(by).toMatchObject({
      person: "Ada Lovelace <ada@example.com>",
      from: "local owner",
    });
    expect(asked.projectFolder).toBe(project);
    expect(asked.databaseUrl).toBe(
      `file:${join(project, "data", "nextly.db")}`
    );
  });
});

describe("whoApproves, with the environment files of another project", () => {
  it("opens no database and names the project's git user", async () => {
    // Run from project A (its environment loaded, naming its own local
    // PostgreSQL database) with --cwd naming project B, which has a git user.
    asked.environment = join(project, "..", "project-a");
    vi.stubEnv("DB_DIALECT", "postgresql");
    vi.stubEnv("DATABASE_URL", "postgres://nextly@localhost:5432/project_a");
    execFileSync("git", ["init", "-q"], { cwd: project });
    execFileSync("git", ["config", "user.name", "Bea Project"], {
      cwd: project,
    });
    execFileSync("git", ["config", "user.email", "bea@b.example"], {
      cwd: project,
    });
    const by = await whoApproves({ cwd: project });
    expect(by).toMatchObject({
      person: "Bea Project <bea@b.example>",
      from: "git",
    });
    // A's database was never opened, so A's administrator could not be named.
    expect(asked.databaseUrl).toBeUndefined();
    expect(asked.projectFolder).toBeUndefined();
  });
});
