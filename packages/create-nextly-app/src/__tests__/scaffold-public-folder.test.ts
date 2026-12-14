/**
 * What a new project's `public/` holds, for each start, scaffolded from the
 * repository's templates onto a real temporary folder. create-next-app's
 * sample pictures came along with the base template, and no start uses them.
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DatabaseConfig, ProjectType } from "../types";
import { copyTemplate } from "../utils/template";

const templates = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../templates"
);

const sqlite: DatabaseConfig = {
  type: "sqlite",
  adapter: "@nextlyhq/adapter-sqlite",
  databaseDriver: "better-sqlite3",
  connectionUrl: "file:./data/nextly.db",
  envExample: "file:./data/nextly.db",
};

/** create-next-app's sample pictures that nothing in a project refers to. */
const UNUSED_PICTURES = ["file.svg", "globe.svg", "window.svg"];

let workdir: string;

beforeEach(async () => {
  workdir = await mkdtemp(path.join(tmpdir(), "nextly-public-"));
});

afterEach(async () => {
  await rm(workdir, { recursive: true, force: true });
});

/** Every file under `dir`, relative to it; none when it does not exist. */
async function listing(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true }).catch(
    (error: { code?: string }) => {
      if (error.code === "ENOENT") return [] as string[];
      throw error;
    }
  );
  return entries.map(entry => entry.split(path.sep).join("/"));
}

// The Website start makes a Blank project in this release, so Blank and
// Plugin are every start there is.
describe.each(["blank", "plugin"] as const)(
  "a new %s project's public folder",
  start => {
    it("holds none of create-next-app's unused pictures", async () => {
      const target = path.join(workdir, "app");
      await copyTemplate({
        projectName: "app",
        projectType: start as ProjectType,
        targetDir: target,
        database: sqlite,
        packageManager: "npm",
        templateSource: {
          basePath: path.join(templates, "base"),
          templatePath: path.join(templates, start),
        },
      });

      // The scaffold ran: the project has its package.json, so an empty
      // listing below is about public/, not about a copy that never happened.
      expect(await readdir(target)).toContain("package.json");
      const files = [
        ...(await listing(path.join(target, "public"))),
        ...(await listing(path.join(target, "dev", "public"))),
      ];
      for (const picture of UNUSED_PICTURES) {
        expect(files).not.toContain(picture);
      }
    });
  }
);
