/**
 * A new Website project's first development start on an empty database, on
 * every configured dialect: what a person sees in the terminal the first time
 * they run `pnpm dev`.
 *
 * The project is what the installer leaves: the Website start's configuration
 * (`website.config.ts`), its first migration written by its own `nextly
 * migrate:create initial`, and a database holding no table, as the installer
 * creates none. Each start is the real one (`start-once.ts`), in a process of
 * its own, with the project's directory as its working directory.
 *
 * What separates a quiet, honest first start from a noisy or a dishonest one:
 * - the start says once, at info level, that it is setting the database up;
 * - it warns of nothing a person must act on, since nothing is wrong: no
 *   plugin install to run in development, no plugin schema "behind" a
 *   database it is about to set up, no drift check said skipped on tables it
 *   made moments before, no plugin permission called unknown, and no failed
 *   read of a schema version a database that has no tables cannot hold;
 * - and every one of those warnings is still given where it is true: a
 *   production start still refuses the plugins no install has recorded, a
 *   development start that applies no schema still says to install them, and
 *   a plugin rolled back behind its version on a database set up before the
 *   start is still said to be behind. The other three are paired where they
 *   are decided: a skipped drift check on an existing migration history in
 *   `cli/commands/__tests__/companion-drift-check.integration.test.ts`, an
 *   unknown resource asked for with no owner in
 *   `domains/auth/__tests__/permission-service.test.ts`, and a failed version
 *   read on a database a start believes set up in
 *   `route-handler/__tests__/version-before-loading-on-a-new-database.integration.test.ts`
 *   (all under `packages/nextly/src`).
 *
 * @module first-start/first-start.integration.test
 */
import { execFile } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  makeScratchDatabase,
  type ScratchDatabase,
} from "../../upgrade-gate/database";

const run = promisify(execFile);

const HERE = dirname(fileURLToPath(import.meta.url));
const PLAYGROUND = join(HERE, "../..");

/**
 * The file a package names as its `bin`, found by resolving the package as an
 * import does and walking up to its manifest. A literal path into
 * `node_modules` (its `.bin` shims, say) assumes one install layout: there is
 * no `.bin` under Yarn PnP, and hoisting moves the package. The file is run by
 * this Node, as the shim pnpm writes into `.bin` runs it.
 */
function binOf(name: string): string {
  let dir = dirname(fileURLToPath(import.meta.resolve(name)));
  for (;;) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) {
      const found = JSON.parse(readFileSync(manifest, "utf8")) as {
        name?: string;
        bin?: string | Record<string, string>;
      };
      const entry =
        typeof found.bin === "string" ? found.bin : found.bin?.[name];
      if (found.name === name && entry !== undefined) return join(dir, entry);
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error(`no package manifest named ${name} above its entry`);
    }
    dir = parent;
  }
}

/** The playground's own `nextly`, as a project's `pnpm exec nextly` runs it. */
const NEXTLY = binOf("nextly");
/** The repository's TypeScript runner, which the start script needs. */
const TSX = binOf("tsx");

type Dialect = "sqlite" | "postgresql" | "mysql";

/**
 * Each server whose URL the integration leg sets, and SQLite where it sets
 * none, as the SQLite leg does: a row makes one or two whole starts, so a
 * server's leg that ran SQLite's as well would take twice as long to show what
 * the SQLite leg shows in the same round.
 */
function dialects(): Dialect[] {
  const servers: Dialect[] = [];
  if (process.env.TEST_POSTGRES_URL) servers.push("postgresql");
  if (process.env.TEST_MYSQL_URL) servers.push("mysql");
  return servers.length > 0 ? servers : ["sqlite"];
}

/** A console line of a start, by the level it was written at. */
interface Said {
  level: "warn" | "info" | "error" | "log";
  text: string;
}

/** What one start wrote, and the error it failed with, if it failed. */
interface Start {
  said: Said[];
  failure?: string;
}

/** The line a first start says it is setting the database up with. */
const SETTING_UP = /Setting up database schema/;

/**
 * Each warning a first start gave while nothing was wrong, by what it said.
 * Matched loosely, so a rewording that keeps the warning still fails here.
 */
const FIRST_START_NOISE: Record<string, RegExp> = {
  "plugins not installed": /have not been installed on this database/,
  "plugin schema version": /expects schema version \d+, and the database has/,
  "drift check skipped": /applied without a drift check/,
  "permission resource": /is not a recognized system resource/,
  "stored schema version": /Could not read the stored schema version/,
};

describe.each(dialects())(
  "a new Website project's first start (%s)",
  (dialect: Dialect) => {
    let project: string;
    let database: ScratchDatabase;
    let environment: NodeJS.ProcessEnv;

    /** The project's own `nextly`, in its directory. */
    const nextly = (...args: string[]) =>
      run(process.execPath, [NEXTLY, ...args], {
        cwd: project,
        env: environment,
        maxBuffer: 64 * 1024 * 1024,
      });

    /**
     * One start of the project, with `env` over its environment (only the
     * variables it changes, so partial). A start script that died before it
     * wrote its lines (a failed import, say) fails the test with what it
     * printed, rather than with a missing file.
     */
    async function start(env: Partial<NodeJS.ProcessEnv> = {}): Promise<Start> {
      const out = join(project, `start-${String(Date.now())}.json`);
      let crashed = "";
      await run(process.execPath, [TSX, join(HERE, "start-once.ts"), out], {
        cwd: project,
        env: { ...environment, ...env },
        maxBuffer: 64 * 1024 * 1024,
      }).catch((error: unknown) => {
        // `execFile` rejects with an Error carrying what the process printed.
        const printed =
          error instanceof Error &&
          "stderr" in error &&
          typeof error.stderr === "string"
            ? error.stderr
            : "";
        crashed =
          error instanceof Error ? `${error.message}\n${printed}` : printed;
      });
      if (!existsSync(out)) {
        throw new Error(`The start wrote nothing: ${crashed}`);
      }
      return JSON.parse(readFileSync(out, "utf8")) as Start;
    }

    const warnings = (said: readonly Said[]) =>
      said.filter(line => line.level === "warn").map(line => line.text);

    /**
     * The warnings given, under each first-start warning they match. Every
     * kind is listed, matched or not, so one comparison names each kind a
     * start gave at once rather than stopping at the first.
     */
    const noiseIn = (said: readonly Said[]) =>
      Object.fromEntries(
        Object.entries(FIRST_START_NOISE).map(([what, pattern]) => [
          what,
          warnings(said).filter(line => pattern.test(line)),
        ])
      );
    const NONE = Object.fromEntries(
      Object.keys(FIRST_START_NOISE).map(what => [what, []])
    );

    beforeEach(async () => {
      // Inside the playground, so the project's configuration resolves the
      // plugins and Nextly as an installed project's does. `data/` is ignored.
      mkdirSync(join(PLAYGROUND, "data"), { recursive: true });
      project = mkdtempSync(join(PLAYGROUND, "data", "first-start-"));
      copyFileSync(
        join(HERE, "website.config.ts"),
        join(project, "nextly.config.ts")
      );
      database = await makeScratchDatabase(
        dialect,
        {
          server:
            dialect === "postgresql"
              ? process.env.TEST_POSTGRES_URL
              : process.env.TEST_MYSQL_URL,
          file: join(project, "site.db"),
        },
        "_first_start"
      );
      environment = {
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            ([key]) =>
              !key.startsWith("NEXTLY_") &&
              key !== "DB_DIALECT" &&
              key !== "DATABASE_URL"
          )
        ),
        NODE_ENV: "development",
        DB_DIALECT: dialect,
        DATABASE_URL: database.url,
        NEXTLY_SECRET: "first-start-secret-at-least-32-characters-long!",
        NEXT_PUBLIC_APP_URL: "http://localhost:3000",
        NEXTLY_TELEMETRY_DISABLED: "1",
      };
      // What the installer runs before the project's first commit.
      await nextly("migrate:create", "initial");
    });

    afterEach(async () => {
      await database?.drop();
      if (project) rmSync(project, { recursive: true, force: true });
    });

    it("says once that it is setting the database up, and gives none of the warnings a first start used to give", async () => {
      const first = await start();
      expect(first.failure).toBeUndefined();

      const settingUp = first.said.filter(line => SETTING_UP.test(line.text));
      expect(settingUp).toHaveLength(1);
      expect(settingUp[0]?.level).toBe("info");

      expect(noiseIn(first.said)).toEqual(NONE);
    });

    it("is quiet on its second start too, and does not say it is setting up again", async () => {
      await start();
      const second = await start();
      expect(second.failure).toBeUndefined();
      expect(second.said.filter(line => SETTING_UP.test(line.text))).toEqual(
        []
      );
      expect(noiseIn(second.said)).toEqual(NONE);
    });

    it("still refuses a production start whose plugins no install has recorded", async () => {
      await start();
      const production = await start({ NODE_ENV: "production" });
      expect(production.failure).toMatch(/PLUGIN_NOT_INSTALLED/);
      expect(production.failure).toMatch(
        /nextly plugins install @nextlyhq\/plugin-page-builder/
      );
    });

    it("still says a plugin is behind, at a development start on a database set up before it", async () => {
      // The pair of the first start's silence: a database the first start set
      // up, whose Page Builder's newest module is then rolled back, as a
      // person's `nextly migrate:down --plugin` does. The next start did not
      // set that database up, so a plugin behind it is a fact worth saying.
      await start();
      // The module's DOWN drops its table, and the command has no terminal
      // to ask, so the rollback is consented to on its command line.
      await nextly(
        "migrate:down",
        "--plugin",
        "@nextlyhq/plugin-page-builder",
        "--accept-data-loss"
      );
      const after = await start();
      expect(after.failure).toBeUndefined();
      expect(
        warnings(after.said).filter(line =>
          /The plugin "@nextlyhq\/plugin-page-builder" expects schema version \d+, and the database has \d+/.test(
            line
          )
        )
      ).toHaveLength(1);
    });

    it("still says to install the plugins at a development start that applies no schema", async () => {
      await start();
      const noApply = await start({ NEXTLY_DISABLE_BOOT_APPLY: "1" });
      expect(noApply.failure).toBeUndefined();
      expect(
        warnings(noApply.said).filter(line =>
          FIRST_START_NOISE["plugins not installed"].test(line)
        )
      ).toHaveLength(1);
    });
  }
);
