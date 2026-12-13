/**
 * A dry run of a command that reads the database opens it read-only: where
 * the SQLite file `DATABASE_URL` names is not there, the dry run names that as
 * the real run's refusal and exits 0, and neither the file nor its folder is
 * made. A plain read, which changes nothing, opens it the same way. Run as a
 * shell runs it, through the CLI's own entry point.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { folderSnapshot } from "../../__tests__/helpers/folder-snapshot";
import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../__tests__/helpers/run-nextly";

const projects: string[] = [];
afterEach(() => {
  for (const dir of projects.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("a dry run against a SQLite file that is not there", () => {
  it.each([["migrate"], ["migrate:down"], ["migrate:baseline"]])(
    "%s --dry-run names it and makes nothing",
    async command => {
      const project = mkdtempSync(join(tmpdir(), "nextly-dry-missing-db-"));
      projects.push(project);
      writeFileSync(join(project, "nextly.config.ts"), "export default {};\n");
      const before = folderSnapshot(project);

      const run = await runNextly([command, "--dry-run"], project, {
        DB_DIALECT: "sqlite",
        DATABASE_URL: `file:${join(project, "data/app.db")}`,
      });

      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.stdout).toContain(
        "A real run would refuse: The database does not exist"
      );
      expect(existsSync(join(project, "data"))).toBe(false);
      expect(folderSnapshot(project)).toEqual(before);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "webhooks prune --dry-run, built from its operation, refuses naming it and makes nothing",
    async () => {
      const project = mkdtempSync(join(tmpdir(), "nextly-dry-missing-db-"));
      projects.push(project);
      writeFileSync(join(project, "nextly.config.ts"), "export default {};\n");
      const before = folderSnapshot(project);

      const run = await runNextly(["webhooks", "prune", "--dry-run"], project, {
        DB_DIALECT: "sqlite",
        DATABASE_URL: `file:${join(project, "data/app.db")}`,
      });

      // The run path opens a dry run's database read-only and ends one that is not there as a
      // run that could not run.
      expect(run.status, run.stdout + run.stderr).toBe(1);
      expect(run.stderr).toContain("The database does not exist");
      expect(existsSync(join(project, "data"))).toBe(false);
      expect(folderSnapshot(project)).toEqual(before);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "build --dry-run checks no migrations against it and makes nothing",
    async () => {
      const project = mkdtempSync(join(tmpdir(), "nextly-dry-missing-db-"));
      projects.push(project);
      // A collection, so the build reaches its migration check.
      writeFileSync(
        join(project, "nextly.config.ts"),
        'export default { collections: [{ slug: "posts", fields: [{ name: "title", type: "text" }] }] };\n'
      );
      const before = folderSnapshot(project);

      const run = await runNextly(["build", "--dry-run"], project, {
        DB_DIALECT: "sqlite",
        DATABASE_URL: `file:${join(project, "data/app.db")}`,
      });

      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.stdout).toContain("Dry run: nothing was changed.");
      expect(existsSync(join(project, "data"))).toBe(false);
      expect(folderSnapshot(project)).toEqual(before);
    },
    NEXTLY_RUN_TIMEOUT
  );

  it(
    "migrate:fresh --dry-run plans as for an empty database, which a real run makes, and makes nothing",
    async () => {
      const project = mkdtempSync(join(tmpdir(), "nextly-dry-missing-db-"));
      projects.push(project);
      writeFileSync(join(project, "nextly.config.ts"), "export default {};\n");
      const before = folderSnapshot(project);

      const run = await runNextly(["migrate:fresh", "--dry-run"], project, {
        DB_DIALECT: "sqlite",
        DATABASE_URL: `file:${join(project, "data/app.db")}`,
      });

      expect(run.status, run.stdout + run.stderr).toBe(0);
      expect(run.stdout).not.toContain("A real run would refuse");
      expect(run.stdout).toContain("Would run the core tables' setup");
      expect(existsSync(join(project, "data"))).toBe(false);
      expect(folderSnapshot(project)).toEqual(before);
    },
    NEXTLY_RUN_TIMEOUT
  );
});

describe("a plain read against a SQLite file that is not there", () => {
  it(
    "events list, built from its operation, opens it read-only, refusing it as not there and making nothing",
    async () => {
      const project = mkdtempSync(join(tmpdir(), "nextly-read-missing-db-"));
      projects.push(project);
      writeFileSync(join(project, "nextly.config.ts"), "export default {};\n");
      const before = folderSnapshot(project);

      const run = await runNextly(["events", "list"], project, {
        DB_DIALECT: "sqlite",
        DATABASE_URL: `file:${join(project, "data/app.db")}`,
      });

      // A read changes nothing, so its database is opened as a dry run's is: a full open would
      // make the file and its folder, and the start after it would write the site's tables.
      expect(run.status, run.stdout + run.stderr).toBe(1);
      expect(run.stderr).toContain("The database does not exist");
      expect(existsSync(join(project, "data"))).toBe(false);
      expect(folderSnapshot(project)).toEqual(before);
    },
    NEXTLY_RUN_TIMEOUT
  );
});
