/**
 * `nextly repair-columns` after `nextly db:sync`, or a config reload under `next dev`, took a
 * table past its last migration, on every configured dialect.
 *
 * Each case is made with the real commands. `migrate:create` and `migrate` make the table with a
 * required `author` and an integer `rating`; then a sync or a reload of a newer configuration
 * makes `author` optional and `rating` a float, which changes the table with no migration. Both
 * columns then differ from their fields as last migrated, and converting them back would undo the
 * sync: they wait for their migration, so the run says so and `--apply` leaves them as they are,
 * whether it runs from the newer configuration or from the one last migrated.
 *
 * The control is a column no configuration and no registry row explains, which is still converted.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ config: undefined as unknown, dir: "" }));

vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({
    config: state.config,
    appConfig: state.config,
    pluginConsent: undefined,
    projectRoot: state.dir,
    dependencies: [],
  }),
}));

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import {
  defineCollection,
  defineConfig,
  number,
  relationship,
  text,
} from "../../../config";
import { createAdapter } from "../../../database/factory";
import { shutdownServices } from "../../../di/register";
import { setNonInteractive } from "../../../domains/schema/migrate/can-prompt";
import { introspectLiveColumns } from "../../../domains/schema/pipeline/diff/introspect-live";
import { getNextly, shutdownNextly, startSettled } from "../../../init";
import { reloadNextlyConfig } from "../../../init/reload-config";
import {
  clearCachedSnapshot,
  clearLiveSnapshots,
} from "../../../init/schema-snapshot-cache";
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import { sanitizeConfig } from "../../../shared/types/config";
import { createContext, type CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { runDbSync } from "../db-sync";
import { runMigrate } from "../migrate";
import { runMigrateCreate } from "../migrate-create";
import { repairColumnsAction } from "../repair-columns";

const TABLE = "dc_ras_posts";
const COLUMNS = ["author", "rating"];
const SECRET = "test-secret-must-be-at-least-32-characters-long!!";

type Shape = { author: boolean; rating: "integer" | "float" };
/** As the migrations made it: `author` required, `rating` an integer. */
const MIGRATED: Shape = { author: true, rating: "integer" };
/** The newer configuration, which a sync or a reload applies with no migration. */
const NEWER: Shape = { author: false, rating: "float" };

const configOf = (shape: Shape) =>
  defineConfig({
    collections: [
      defineCollection({
        slug: "ras_posts",
        fields: [
          text({ name: "title" }),
          relationship({
            name: "author",
            relationTo: "users",
            required: shape.author,
          }),
          number({
            name: "rating",
            ...(shape.rating === "float"
              ? { options: { format: "float" } }
              : {}),
          } as never),
        ],
      }),
    ],
    db: { migrationsDir: "./migrations" },
  } as never);

/** Both columns waiting for their migration, and nothing else said of either. */
const BOTH_PENDING = ["author pending-migration", "rating pending-migration"];

describe.each(getConfiguredTestDialects())(
  "repair-columns after a sync took the table past its last migration (%s)",
  (dialect: TestDialect) => {
    let url: string;
    let drop: () => Promise<void>;
    let clock = 0;
    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

    beforeEach(async () => {
      state.dir = mkdtempSync(join(tmpdir(), "nextly-ras-"));
      mkdirSync(join(state.dir, "migrations"));
      url = `file:${join(state.dir, "site.db")}`;
      drop = async () => undefined;
      if (dialect !== "sqlite") {
        const scratch = await createScratchDatabase(dialect, "nextly_ras");
        url = scratch.url;
        drop = scratch.drop;
      }
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      vi.stubEnv("NEXTLY_SECRET", SECRET);
      vi.stubEnv("CI", "");
      _resetEnvCache();
      vi.spyOn(process, "cwd").mockReturnValue(state.dir);
      // Each migration file is named by the clock.
      vi.useFakeTimers({ toFake: ["Date"] });
      tick();
    }, 120_000);

    afterEach(async () => {
      await shutdownNextly();
      await shutdownServices();
      process.exitCode = undefined;
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      _resetEnvCache();
      await drop();
      rmSync(state.dir, { recursive: true, force: true });
    }, 120_000);

    function tick(): void {
      clock += 1;
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 31, 12, 0, clock, 0)));
      clearCachedSnapshot();
      clearLiveSnapshots();
    }

    const context = (): CommandContext =>
      ({
        logger: createLogger({ quiet: true }),
        options: {},
        cwd: state.dir,
      }) as CommandContext;

    /** `fn`, a command that must succeed, with nobody to ask. */
    async function succeeds(fn: () => Promise<unknown>): Promise<void> {
      setNonInteractive(true);
      const exit = vi.spyOn(process, "exit").mockImplementation(code => {
        throw new Error(`exit ${String(code)}`);
      });
      try {
        await fn();
      } finally {
        exit.mockRestore();
        setNonInteractive(false);
      }
    }

    /** `nextly migrate:create` of `shape`, then `nextly migrate`. */
    async function migrated(shape: Shape, name: string): Promise<void> {
      state.config = configOf(shape);
      tick();
      await succeeds(() =>
        runMigrateCreate(
          name,
          { cwd: state.dir, acceptDataLoss: true } as never,
          context()
        )
      );
      tick();
      await succeeds(() =>
        runMigrate(
          { cwd: state.dir, throwOnFailure: true, acceptDataLoss: true },
          context()
        )
      );
    }

    async function withDatabase<R>(fn: (adapter: any) => Promise<R>) {
      const adapter = (await createAdapter({
        type: dialect,
        url,
      } as never)) as any;
      try {
        await adapter.connect?.();
        return await fn(adapter);
      } finally {
        await adapter.disconnect();
      }
    }

    /** The two columns as the database holds them. */
    const columns = () =>
      withDatabase(async adapter => {
        const live = await introspectLiveColumns(
          adapter.getDrizzle(),
          dialect,
          [TABLE]
        );
        const table = live.tables.find(t => t.name === TABLE);
        return Object.fromEntries(
          (table?.columns ?? [])
            .filter(c => COLUMNS.includes(c.name))
            .map(c => [c.name, { type: c.type, nullable: c.nullable }])
        );
      });

    /** One entry, so a conversion has a row to judge. */
    const entry = () =>
      withDatabase(adapter =>
        adapter.executeQuery(
          `INSERT INTO ${q(TABLE)} (${["id", "title", "slug", "author", "rating"].map(q).join(", ")}) VALUES ('p1', 'T', 'p1', 'u1', 4)`
        )
      );

    /** `nextly db:sync` of `shape`. */
    async function synced(shape: Shape): Promise<void> {
      state.config = configOf(shape);
      tick();
      await succeeds(() =>
        runDbSync({ cwd: state.dir, autoSync: true } as never, context())
      );
    }

    /** A development server started on `from`, whose configuration is then edited to `to`. */
    async function reloaded(from: Shape, to: Shape): Promise<void> {
      vi.stubEnv("NODE_ENV", "development");
      _resetEnvCache();
      tick();
      try {
        state.config = configOf(from);
        await getNextly({
          config: sanitizeConfig(configOf(from) as never) as never,
        });
        await startSettled();
        state.config = configOf(to);
        clearCachedSnapshot();
        clearLiveSnapshots();
        await reloadNextlyConfig();
      } finally {
        await shutdownNextly();
        await shutdownServices();
        vi.stubEnv("NODE_ENV", "test");
        _resetEnvCache();
      }
    }

    /** `nextly repair-columns --json`, with or without `--apply`, as `shape` is configured. */
    async function repair(shape: Shape, apply: boolean) {
      state.config = configOf(shape);
      tick();
      const stdout: string[] = [];
      const spies = [
        vi.spyOn(process.stdout, "write").mockImplementation(chunk => {
          stdout.push(String(chunk));
          return true;
        }),
        vi.spyOn(process.stderr, "write").mockImplementation(() => true),
      ];
      process.exitCode = undefined;
      try {
        await repairColumnsAction(createContext)({ json: true, apply }, {
          optsWithGlobals: () => ({ cwd: state.dir }),
        } as unknown as Command);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      const document = JSON.parse(stdout.join("")) as {
        result: {
          records: Array<{ table: string; column: string; outcome: string }>;
        } | null;
        errors: Array<{ code: string }>;
      };
      return {
        exitCode: process.exitCode,
        codes: document.errors.map(e => e.code),
        outcomes: (document.result?.records ?? [])
          .filter(r => r.table === TABLE)
          .map(r => `${r.column} ${r.outcome}`)
          .sort(),
      };
    }

    const ROADS = [
      ["db:sync", () => synced(NEWER)],
      ["a next dev reload", () => reloaded(MIGRATED, NEWER)],
    ] as const;

    describe.each(ROADS)("after %s", (_, takeOn) => {
      it.each([
        ["the newer configuration", NEWER],
        ["the configuration last migrated", MIGRATED],
      ] as const)(
        "reports each column pending its migration and converts neither, run from %s",
        async (_from, configured) => {
          await migrated(MIGRATED, "first");
          await entry();
          const asMigrated = await columns();
          await takeOn();
          const before = await columns();
          // The table moved: with either column as migrated, the repair would have nothing to undo.
          for (const column of COLUMNS) {
            expect(before[column], column).not.toEqual(asMigrated[column]);
          }

          for (const apply of [false, true]) {
            const run = await repair(configured, apply);
            expect(run.codes, JSON.stringify(run)).toEqual([]);
            expect(run.outcomes, JSON.stringify(run)).toEqual(BOTH_PENDING);
            expect(run.exitCode).toBe(2);
          }
          expect(await columns()).toEqual(before);
        },
        300_000
      );
    });

    it("leaves nothing to report once the migration the report asks for has run", async () => {
      await migrated(MIGRATED, "first");
      await entry();
      await synced(NEWER);
      const before = await columns();
      await migrated(NEWER, "second");
      const run = await repair(NEWER, true);
      expect(run.codes, JSON.stringify(run)).toEqual([]);
      expect(run.outcomes, JSON.stringify(run)).toEqual([]);
      expect(run.exitCode).toBe(0);
      expect(await columns()).toEqual(before);
    }, 300_000);

    // `author` alone: PostgreSQL and MySQL have no conversion Nextly runs for a float becoming an
    // integer again, so `rating` goes back only on a person's answer, which the report says.
    it("leaves nothing to report once db:sync has taken the table back, as the report offers", async () => {
      await migrated(MIGRATED, "first");
      await entry();
      const asMigrated = await columns();
      await synced({ ...MIGRATED, author: false });
      expect(await columns()).not.toEqual(asMigrated);
      await synced(MIGRATED);
      const run = await repair(MIGRATED, false);
      expect(run.codes, JSON.stringify(run)).toEqual([]);
      expect(run.outcomes, JSON.stringify(run)).toEqual([]);
      expect(await columns()).toEqual(asMigrated);
    }, 300_000);

    it("control: converts a column that neither the configuration nor the registry explains", async () => {
      await migrated({ ...MIGRATED, author: false }, "first");
      await entry();
      const asMigrated = await columns();
      // `rating` changed by hand to a type no definition gives it, holding a whole number.
      await withDatabase(async adapter => {
        if (dialect === "sqlite") {
          await adapter.executeQuery(
            `ALTER TABLE ${q(TABLE)} DROP COLUMN ${q("rating")}`
          );
          await adapter.executeQuery(
            `ALTER TABLE ${q(TABLE)} ADD COLUMN ${q("rating")} text`
          );
          await adapter.executeQuery(
            `UPDATE ${q(TABLE)} SET ${q("rating")} = '4'`
          );
        } else if (dialect === "mysql") {
          await adapter.executeQuery(
            `ALTER TABLE ${q(TABLE)} MODIFY ${q("rating")} smallint NULL`
          );
        } else {
          await adapter.executeQuery(
            `ALTER TABLE ${q(TABLE)} ALTER COLUMN ${q("rating")} TYPE smallint`
          );
        }
      });
      const run = await repair({ ...MIGRATED, author: false }, true);
      expect(run.codes, JSON.stringify(run)).toEqual([]);
      expect(run.outcomes, JSON.stringify(run)).toEqual(["rating converted"]);
      expect(await columns()).toEqual(asMigrated);
    }, 300_000);
  }
);
