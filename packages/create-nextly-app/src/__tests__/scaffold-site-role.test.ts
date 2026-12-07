/**
 * The site role a project that runs on its own server is told to set. A
 * deployment says which copy of a site it is with `NEXTLY_SITE_ROLE`; for
 * "My own server or Docker", where no host says it, the example env file
 * carries the line to set, commented, so a copy of the example made for
 * development never tells a laptop it is the live site.
 */
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { generateEnv } from "../generators/env";
import type { Host } from "../plan/values";
import type { DatabaseConfig } from "../types";
import { readEnvKeys } from "../utils/env-file";

const sqlite: DatabaseConfig = {
  type: "sqlite",
  adapter: "@nextlyhq/adapter-sqlite",
  databaseDriver: "better-sqlite3",
  connectionUrl: "file:./data/nextly.db",
  envExample: "file:./data/nextly.db",
};

const TEMPLATES = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../templates"
);

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "nextly-site-role-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const read = (name: string) => readFile(join(dir, name), "utf8");

describe("the site role in a new project's env files", () => {
  it("is in the example, commented and explained, only for a project on its own server", async () => {
    const hosts: Host[] = ["unsure", "vercel", "server"];
    for (const host of hosts) {
      await rm(dir, { recursive: true, force: true });
      dir = await mkdtemp(join(tmpdir(), "nextly-site-role-"));
      await generateEnv(dir, sqlite, { host });

      const example = await read(".env.example");
      const env = await read(".env");
      if (host === "server") {
        expect(example, host).toContain("# NEXTLY_SITE_ROLE=production");
        expect(example, host).toContain(
          "# On the server that runs your live site, set this in its environment: it\n# tells Nextly that this copy of the site is the live one."
        );
      } else {
        expect(example, host).not.toContain("NEXTLY_SITE_ROLE");
      }
      // Never set in either file: a copy made for development stays local.
      expect(readEnvKeys(example).defined.has("NEXTLY_SITE_ROLE"), host).toBe(
        false
      );
      expect(env, host).not.toContain("NEXTLY_SITE_ROLE");
    }
  });

  it("reaches a scaffold, whose example file the template has already laid down", async () => {
    // As copyTemplate leaves it before generateEnv runs.
    await copyFile(
      join(TEMPLATES, "base", ".env.example"),
      join(dir, ".env.example")
    );
    const { files } = await generateEnv(dir, sqlite, { host: "server" });
    const example = await read(".env.example");
    expect(example).toContain("# NEXTLY_SITE_ROLE=production");
    expect(example.match(/NEXTLY_SITE_ROLE/g)).toHaveLength(1);
    expect(files.changed).toContainEqual(
      expect.objectContaining({
        path: ".env.example",
        added: expect.arrayContaining(["the NEXTLY_SITE_ROLE note"]),
      })
    );

    // Run again on the same project, the note is not added a second time.
    await generateEnv(dir, sqlite, { host: "server" });
    expect(
      (await read(".env.example")).match(/NEXTLY_SITE_ROLE/g)
    ).toHaveLength(1);
  });

  it("is left out when no hosting answer is given, as for every project today", async () => {
    await generateEnv(dir, sqlite);
    expect(await read(".env.example")).not.toContain("NEXTLY_SITE_ROLE");
  });
});
