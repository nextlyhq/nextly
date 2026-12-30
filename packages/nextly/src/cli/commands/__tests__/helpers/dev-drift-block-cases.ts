/**
 * The development server's block of the changes not yet in a migration, driven through a start's
 * reload, a reload after a configuration edit and `migrate:create`, on each configured dialect,
 * registered by a test file that chooses the storage layout (`dev-drift-block*.integration.test.ts`).
 *
 * A translated collection is used, so a per-language layout keeps its text fields in their
 * translations table, which a block read from the main tables alone would miss. What would
 * separate a correct block from a broken one: a block at a start that is in step; no block after
 * an edit the push applied; one that misses the added field; "fully captured" never said, or said
 * twice; anything said again after a reload that changed nothing; a reload that waits for the
 * report; a block, or the comparison that would read the migration files, at a production start.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { defineCollection, defineConfig } from "../../../../config";
import { runBootTimeApplyIfDev } from "../../../../init/boot-apply";
import {
  DRIFT_HEADER,
  driftReportSettled,
  forgetDriftReport,
  FULLY_CAPTURED,
} from "../../../../init/drift-block";
import { closeDriftWatch } from "../../../../init/drift-watch";
import { reloadNextlyConfig } from "../../../../init/reload-config";
import { describeEachDialect } from "../../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../../shared/lib/env";
import { consoleLogger } from "../../../../shared/types";

import { type Loaded, pendingProject } from "./pending-project";

/**
 * What the test file shares with its mocks: the configuration the loader returns, a hold on the
 * comparison (a report waits on it before comparing), and how many comparisons were made.
 */
export interface DriftLoaded extends Loaded {
  hold?: Promise<void>;
  compared: number;
}

const SLUG = "ddposts";

const LOCALIZATION = { locales: ["en", "es"], defaultLocale: "en" };

/** The project with the translated collection holding `fields` (text, translated). */
const siteWith = (...fields: string[]) =>
  defineConfig({
    localization: LOCALIZATION,
    db: { migrationsDir: "./migrations" },
    collections: [
      defineCollection({
        slug: SLUG,
        localized: true,
        fields: fields.map(name => ({
          name,
          type: "text" as const,
          localized: true,
        })),
      }),
    ],
  });

export function devDriftBlockCases(loaded: DriftLoaded, layout: string): void {
  describeEachDialect(
    `the development server's block of changes not yet in a migration, ${layout}`,
    dialect => {
      let dir: string;
      let handle: TestNextly | undefined;
      let said: { warn: string[]; info: string[] };
      // Lets a held comparison go, so no report is left waiting past its test.
      let releaseHold: (() => void) | undefined;
      const { create } = pendingProject(loaded, () => dir);

      beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), "nextly-dev-drift-block-"));
        vi.stubEnv("CI", "");
        vi.stubEnv("DB_DIALECT", dialect);
        vi.stubEnv("DATABASE_URL", "");
        _resetEnvCache();
        said = { warn: [], info: [] };
        loaded.hold = undefined;
        forgetDriftReport();
      });

      afterEach(async () => {
        releaseHold?.();
        releaseHold = undefined;
        await driftReportSettled();
        closeDriftWatch();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        _resetEnvCache();
        await handle?.destroy();
        handle = undefined;
        rmSync(dir, { recursive: true, force: true });
      });

      /** What the server says, from here on. */
      function listen(): void {
        vi.spyOn(consoleLogger, "warn").mockImplementation(line => {
          said.warn.push(String(line));
        });
        vi.spyOn(consoleLogger, "info").mockImplementation(line => {
          said.info.push(String(line));
        });
      }

      /**
       * Start a server over `config` in `mode`, its project in `dir`: its registration, then what a
       * start runs after it, the development steps (`runBootTimeApplyIfDev`), which under `next dev`
       * reload the configuration as a save does, and in production run nothing.
       */
      async function start(
        config: ReturnType<typeof siteWith>,
        mode: "development" | "production" = "development"
      ) {
        vi.stubEnv("NODE_ENV", mode);
        handle = await createTestNextly({
          ...(dialect === "sqlite" ? {} : { dialect }),
          basePath: dir,
          // The folder the commands write to, as the configuration names it.
          db: { migrationsDir: "./migrations" },
          localization: LOCALIZATION,
          collections: config.collections,
        });
        listen();
        loaded.config = config;
        await runBootTimeApplyIfDev({ caller: "init" });
        await driftReportSettled();
      }

      /** A save of `config` under `next dev`: the reload that applies it, and its report. */
      async function save(config: ReturnType<typeof siteWith>) {
        loaded.config = config;
        await reloadNextlyConfig();
        await driftReportSettled();
      }

      const blocks = () =>
        said.warn.filter(line => line.startsWith(DRIFT_HEADER));
      const captured = () => said.info.filter(line => line === FULLY_CAPTURED);

      it("start, add a field, read the block", async () => {
        expect((await create(siteWith("title"))).code).toBeUndefined();
        loaded.compared = 0;
        await start(siteWith("title"));
        // In step with its migrations: nothing said.
        expect(blocks()).toEqual([]);

        await save(siteWith("title", "summary"));

        expect(blocks()).toHaveLength(1);
        const block = blocks()[0].split("\n");
        expect(block).toContain(`  ${SLUG}`);
        expect(blocks()[0]).toContain(`${SLUG}: fields.summary (added)`);
        expect(blocks()[0]).toContain("nextly migrate:create");
        // The control for the production case: a development start's comparisons are counted.
        expect(loaded.compared).toBeGreaterThan(0);
      });

      it("after migrate:create, says fully captured once", async () => {
        expect((await create(siteWith("title"))).code).toBeUndefined();
        await start(siteWith("title"));
        await save(siteWith("title", "summary"));
        expect(blocks()).toHaveLength(1);

        // Run in another process as a developer runs it: the server sees the migration it wrote.
        expect(
          (await create(siteWith("title", "summary"))).code
        ).toBeUndefined();
        await vi.waitFor(() => expect(captured()).toHaveLength(1), {
          timeout: 10_000,
          interval: 100,
        });

        // A reload that changed nothing says nothing more.
        await save(siteWith("title", "summary"));
        expect(captured()).toHaveLength(1);
        expect(blocks()).toHaveLength(1);
      });

      it("lets the reload that applies a save finish without waiting for the report", async () => {
        expect((await create(siteWith("title"))).code).toBeUndefined();
        await start(siteWith("title"));
        expect(blocks()).toEqual([]);
        loaded.hold = new Promise<void>(resolve => {
          releaseHold = resolve;
        });

        loaded.config = siteWith("title", "summary");
        // The reload resolves while its report still waits on the comparison: one that waited for
        // its report would still be running when the timer fires.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const first = await Promise.race([
          reloadNextlyConfig().then(() => "the reload resolved"),
          new Promise<string>(resolve => {
            timer = setTimeout(() => resolve("the reload still waits"), 10_000);
          }),
        ]);
        clearTimeout(timer);
        expect(first).toBe("the reload resolved");
        expect(blocks()).toEqual([]);

        releaseHold?.();
        await driftReportSettled();
        expect(blocks()).toHaveLength(1);
      });

      it("says no block and makes no comparison at a production start with pending changes", async () => {
        expect((await create(siteWith("title"))).code).toBeUndefined();
        loaded.compared = 0;

        await start(siteWith("title", "summary"), "production");

        expect(blocks()).toEqual([]);
        // The comparison, and the migration files it reads, never run: a production start reads
        // its newest snapshot only for what it serves, as before.
        expect(loaded.compared).toBe(0);
      });
    }
  );
}
