/**
 * The site role in a new project's example env file. A site on its own server
 * or in Docker has nothing that tells Nextly which copy is the live one, so
 * its example file, the one a deploy is set up from, carries
 * `NEXTLY_SITE_ROLE=production` under a line saying what it does. Vercel says
 * so itself, and "Not sure yet" has no deploy to describe, so neither gets it,
 * and the real `.env`, which a laptop runs from, never does.
 *
 * The real program runs from its flags, with fake package managers on PATH
 * (see scaffold-harness), so the answer is followed from the question to the
 * file; the generator is also run on its own against a folder that already
 * holds the template's example, as a scaffold leaves it.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { generateEnv } from "../generators/env";
import type { DatabaseConfig } from "../types";
import { readEnvKeys } from "../utils/env-file";

import { ui } from "./clack-recorder";
import {
  HERMETIC,
  TEMPLATES,
  USER_AGENTS,
  captureConsole,
  installFakeManagers,
  makeWorkdir,
  removeWorkdir,
  runCli,
} from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);
// The server the connection string names is not there; what the test before
// writing does with a real or an unreachable one is connection-test*'s.
const connected = vi.hoisted(() => async () => ({
  ok: true as const,
  server: "PostgreSQL 17.2",
  database: "app",
}));
vi.mock("../connection-test", async importOriginal => ({
  ...(await importOriginal<typeof import("../connection-test")>()),
  testConnection: connected,
}));

const ROLE_LINE = /^NEXTLY_SITE_ROLE=production$/m;
const ROLE_NOTE = /^# .*marks this deploy as production/im;

let dir: string;
let work: string;

beforeEach(async () => {
  ui.reset();
  captureConsole();
  dir = await makeWorkdir("nextly-site-role-");
  work = path.join(dir, "work");
  await mkdir(work);
  await installFakeManagers(dir);
  vi.stubEnv("npm_config_user_agent", USER_AGENTS.npm);
  // A DATABASE_URL on the machine running the tests would answer for the
  // connection string.
  vi.stubEnv("DATABASE_URL", "");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

async function scaffold(host: string) {
  const code = await runCli(
    [
      "my-app",
      "--yes",
      "--start",
      "blank",
      "--host",
      host,
      "--db",
      "postgres",
      "--database-url",
      "postgresql://localhost:5432/app",
      ...HERMETIC,
    ],
    { cwd: work }
  );
  const project = path.join(work, "my-app");
  return {
    code,
    example: await readFile(path.join(project, ".env.example"), "utf-8"),
    env: await readFile(path.join(project, ".env"), "utf-8"),
  };
}

describe("a new project's example env file, by where the site will run", () => {
  it("--host server gets NEXTLY_SITE_ROLE=production, saying what it does", async () => {
    const made = await scaffold("server");

    expect(made.code).toBe(0);
    expect(made.example).toMatch(ROLE_LINE);
    expect(made.example).toMatch(ROLE_NOTE);
    // Once, even though the template's example was there before the generator ran.
    expect(made.example.match(/NEXTLY_SITE_ROLE/g)).toHaveLength(1);
    expect(readEnvKeys(made.env).mentioned.has("NEXTLY_SITE_ROLE")).toBe(false);
  });

  it.each(["vercel", "unsure"])("--host %s gets no site role", async host => {
    const made = await scaffold(host);

    expect(made.code).toBe(0);
    // The project was written, with its example file.
    expect(readEnvKeys(made.example).defined.has("DB_DIALECT")).toBe(true);
    expect(made.example).not.toContain("NEXTLY_SITE_ROLE");
    expect(made.env).not.toContain("NEXTLY_SITE_ROLE");
  });
});

describe("the env generator's site role", () => {
  const sqlite: DatabaseConfig = {
    type: "sqlite",
    adapter: "@nextlyhq/adapter-sqlite",
    databaseDriver: "better-sqlite3",
    connectionUrl: "file:./data/nextly.db",
    envExample: "file:./data/nextly.db",
  };

  it("writes it into a new example file for a site on its own server", async () => {
    await generateEnv(work, sqlite, undefined, "server");

    const example = await readFile(path.join(work, ".env.example"), "utf-8");
    expect(example).toMatch(ROLE_LINE);
    expect(example).toMatch(ROLE_NOTE);
    expect(await readFile(path.join(work, ".env"), "utf-8")).not.toContain(
      "NEXTLY_SITE_ROLE"
    );
  });

  it("adds it once to the template's example file, and not again on a second run", async () => {
    await writeFile(
      path.join(work, ".env.example"),
      await readFile(path.join(TEMPLATES, "base", ".env.example"), "utf-8")
    );

    const { files } = await generateEnv(work, sqlite, undefined, "server");
    await generateEnv(work, sqlite, undefined, "server");

    const example = await readFile(path.join(work, ".env.example"), "utf-8");
    expect(example.match(/^NEXTLY_SITE_ROLE=/gm)).toHaveLength(1);
    expect(files.changed).toContainEqual({
      path: ".env.example",
      added: ["NEXTLY_SITE_ROLE"],
    });
  });

  it.each(["vercel", "unsure", undefined] as const)(
    "leaves it out for %s",
    async host => {
      await generateEnv(work, sqlite, undefined, host);

      expect(
        await readFile(path.join(work, ".env.example"), "utf-8")
      ).not.toContain("NEXTLY_SITE_ROLE");
    }
  );
});
