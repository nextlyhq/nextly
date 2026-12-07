/**
 * The usage-data lines in a new project's `.env`: the install ID only where
 * `.env` stays out of git, and a person's "no", which holds no ID and no
 * secret, always, so it is never lost. Neither ever reaches `.env.example`.
 */
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { generateEnv } from "../generators/env";
import type { DatabaseConfig } from "../types";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "nextly-env-usage-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const sqlite: DatabaseConfig = {
  type: "sqlite",
  adapter: "@nextlyhq/adapter-sqlite",
  databaseDriver: "better-sqlite3",
  connectionUrl: "file:./data/nextly.db",
  envExample: "file:./data/nextly.db",
};
const ID = "0123456789abcdef0123456789abcdef";
const read = (name: string) => readFile(join(dir, name), "utf8");

/** A project whose `.env` git already tracks, so anything in it is committed. */
async function trackedEnv(): Promise<void> {
  execFileSync("git", ["init", "-q"], { cwd: dir });
  await writeFile(join(dir, ".gitignore"), ".env\n");
  await writeFile(join(dir, ".env"), "DB_DIALECT=sqlite\n");
  execFileSync("git", ["add", "-f", ".env", ".gitignore"], { cwd: dir });
}

describe("a .env that stays out of git", () => {
  it("gets the install ID and the no, and .env.example gets neither", async () => {
    const { files } = await generateEnv(dir, sqlite, {
      installId: ID,
      startOff: true,
    });
    const env = await read(".env");
    expect(env).toContain(`NEXTLY_INSTALL_ID=${ID}`);
    expect(env).toContain("NEXTLY_USAGE_DATA_START=off");
    expect(env).not.toContain("NEXTLY_TELEMETRY_DISABLED");
    expect(files.written).toContain(".env");
    // Each line under a comment that says what it is.
    const lines = env.split("\n");
    const above = (key: string) =>
      lines[lines.findIndex(line => line.startsWith(`${key}=`)) - 1];
    expect(above("NEXTLY_INSTALL_ID")).toBe(
      "# A random ID for this install, sent only if usage data is on."
    );
    expect(above("NEXTLY_USAGE_DATA_START")).toBe(
      "# It only sets where the switch starts, and never locks it."
    );
    const example = await read(".env.example");
    expect(example).not.toContain("NEXTLY_INSTALL_ID");
    expect(example).not.toContain("NEXTLY_USAGE_DATA_START");
  });
});

describe("a .env git could commit", () => {
  it("still gets a person's no, never the install ID, and the warning names the ID", async () => {
    await trackedEnv();
    const { warnings, files } = await generateEnv(dir, sqlite, {
      installId: ID,
      startOff: true,
    });
    const env = await read(".env");
    expect(env).toContain("NEXTLY_USAGE_DATA_START=off");
    expect(env).not.toContain(ID);
    expect(env).not.toContain("NEXTLY_INSTALL_ID");
    expect(files.changed).toContainEqual(
      expect.objectContaining({
        path: ".env",
        added: expect.arrayContaining(["NEXTLY_USAGE_DATA_START"]),
      })
    );
    expect(warnings.join("\n")).toMatch(
      /NEXTLY_INSTALL_ID was not added to \.env/
    );
  });

  it("with only an install ID to add, adds nothing and says so", async () => {
    await trackedEnv();
    const { warnings } = await generateEnv(dir, sqlite, {
      installId: ID,
      startOff: false,
    });
    expect(await read(".env")).not.toContain(ID);
    expect(warnings.join("\n")).toMatch(/NEXTLY_INSTALL_ID was not added/);
  });
});
