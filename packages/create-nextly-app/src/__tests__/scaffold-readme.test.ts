/**
 * The README a new project gets, scaffolded from the repository's templates
 * onto a real temporary folder. The base template's own README is written for
 * the people who maintain the template, and every app project used to get it.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DatabaseConfig, PackageManager, ProjectType } from "../types";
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

const postgres: DatabaseConfig = {
  type: "postgresql",
  adapter: "@nextlyhq/adapter-postgres",
  databaseDriver: "pg",
  connectionUrl: "postgres://postgres:postgres@localhost:5432/nextly",
  envExample: "postgres://postgres:postgres@localhost:5432/nextly",
};

let workdir: string;

beforeEach(async () => {
  workdir = await mkdtemp(path.join(tmpdir(), "nextly-readme-"));
});

afterEach(async () => {
  await rm(workdir, { recursive: true, force: true });
});

async function scaffold(
  start: ProjectType,
  options: {
    packageManager?: PackageManager;
    database?: DatabaseConfig;
    target?: string;
    allowExistingTarget?: boolean;
  } = {}
): Promise<string> {
  const target = options.target ?? path.join(workdir, "my-site");
  await copyTemplate({
    projectName: "my-site",
    projectType: start,
    targetDir: target,
    database: options.database ?? sqlite,
    packageManager: options.packageManager ?? "npm",
    allowExistingTarget: options.allowExistingTarget,
    templateSource: {
      basePath: path.join(templates, "base"),
      templatePath: path.join(templates, start),
    },
  });
  return readFile(path.join(target, "README.md"), "utf-8");
}

describe("a new app project's README", () => {
  it("is written for the person who made the project, not the template's maintainers", async () => {
    const readme = await scaffold("blank");
    expect(readme.startsWith("# my-site\n")).toBe(true);
    expect(readme).not.toContain("Base template");
    expect(readme).not.toContain("Maintainer");
    expect(readme).toContain("http://localhost:3000/admin/setup");
    expect(readme).toContain("https://nextlyhq.com/docs");
  });

  it.each([
    ["npm", "npm run dev"],
    ["pnpm", "pnpm dev"],
    ["yarn", "yarn dev"],
    ["bun", "bun run dev"],
  ] as const)(
    "starts the site with %s's own command",
    async (packageManager, command) => {
      const readme = await scaffold("blank", { packageManager });
      expect(readme).toContain(`${command}\n`);
    }
  );

  it("says where the database is, for SQLite and for a server", async () => {
    expect(await scaffold("blank")).toContain("./data/nextly.db");
    const server = await scaffold("blank", {
      database: postgres,
      target: path.join(workdir, "on-postgres"),
    });
    expect(server).toContain("PostgreSQL");
    expect(server).toContain("`DATABASE_URL`");
    expect(server).not.toContain("./data/nextly.db");
  });

  it("says where the content model and secrets are, and what is left to do", async () => {
    const readme = await scaffold("blank");
    expect(readme).toContain("`nextly.config.ts`");
    expect(readme).toContain("`.env`");
    // Where the page builder's pages are served from, and how the route works.
    expect(readme).toContain(
      "https://nextlyhq.com/docs/page-builder#render-the-pages"
    );
    expect(readme).toContain("https://nextlyhq.com/docs/guides/deployment");
  });

  it("keeps a README the folder already had", async () => {
    const target = path.join(workdir, "existing");
    await mkdir(target);
    await writeFile(path.join(target, "README.md"), "# Mine\n");
    const readme = await scaffold("blank", {
      target,
      allowExistingTarget: true,
    });
    expect(readme).toBe("# Mine\n");
  });
});

describe("a new plugin project's README", () => {
  it("is the plugin template's own, for the plugin's author", async () => {
    const readme = await scaffold("plugin");
    expect(readme).toContain("A [Nextly](https://nextlyhq.com) plugin.");
    expect(readme).not.toContain("Base template");
  });
});
