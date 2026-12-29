/**
 * What a new Blank project says about itself matches what it is: the agent
 * guide names the folder its migrations are written to, the root layout names
 * the project rather than "Nextly" and the fonts it loads rather than one it
 * doesn't, and `tsconfig.json` maps no module the project doesn't have.
 *
 * Scaffolded from the repository's templates onto a real temporary folder.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MIGRATIONS_DIR } from "../lib/project-paths";
import type { DatabaseConfig } from "../types";
import { copyTemplate } from "../utils/template";

const here = path.dirname(fileURLToPath(import.meta.url));
const templates = path.resolve(here, "../../../../templates");

const sqlite: DatabaseConfig = {
  type: "sqlite",
  adapter: "@nextlyhq/adapter-sqlite",
  databaseDriver: "better-sqlite3",
  connectionUrl: "file:./data/nextly.db",
  envExample: "file:./data/nextly.db",
};

let workdir: string;
let project: string;
const read = (file: string) => readFile(path.join(project, file), "utf-8");

beforeAll(async () => {
  workdir = await mkdtemp(path.join(tmpdir(), "nextly-blank-says-"));
  project = path.join(workdir, "harbour-notes");
  await copyTemplate({
    projectName: "harbour-notes",
    projectType: "blank",
    targetDir: project,
    database: sqlite,
    packageManager: "npm",
    templateSource: {
      basePath: path.join(templates, "base"),
      templatePath: path.join(templates, "blank"),
    },
  });
});

afterAll(async () => {
  await rm(workdir, { recursive: true, force: true });
});

describe("a new Blank project", () => {
  it("writes its migrations where Nextly reads them by default", async () => {
    // One answer to where migrations live: Nextly's own default.
    const nextlyDefault = await readFile(
      path.resolve(
        here,
        "../../../nextly/src/shared/types/migrations-dir-default.ts"
      ),
      "utf-8"
    );
    expect(nextlyDefault).toContain(
      `DEFAULT_MIGRATIONS_DIR = "./${MIGRATIONS_DIR}"`
    );
  });

  it("tells coding agents the folder its migrations are written to", async () => {
    const guide = await read("AGENTS.md");
    expect(guide).toContain(`| \`${MIGRATIONS_DIR}/\``);
    expect(guide).toContain(`\`${MIGRATIONS_DIR}/<timestamp>_<slug>.sql\``);
    // A path that starts at `migrations/` names a folder the project has not.
    expect(guide).not.toMatch(/[`|]\s*`?migrations\//);
  });

  it("is named after the project in its pages' titles, and its layout names the fonts it loads", async () => {
    const layout = await read("src/app/layout.tsx");
    expect(layout).toContain(
      'title: { default: "harbour-notes", template: "%s — harbour-notes" }'
    );
    expect(layout).not.toContain("Bricolage");
    expect(layout).toContain("@fontsource-variable/inter");
  });

  it("maps no module it doesn't have in tsconfig.json", async () => {
    expect(await read("tsconfig.json")).not.toContain("pagefind");
  });
});
