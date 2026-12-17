/**
 * A plugin's `onReady` at a development start runs once the start's schema
 * apply has run, on every dialect.
 *
 * The apply adds the column of a field declared since the last start. An
 * `onReady` that read that field before it was added failed the start, and
 * every start after it, since the start that would add the column never got
 * that far. So a development start holds the plugins' `onReady` pass until its
 * apply has run, and:
 * - a plugin reading a field added since the last start starts cleanly;
 * - a registration that is not such a start, and a production start, run the
 *   pass inside the registration, before the services read as registered, as
 *   they always have;
 * - a failing `onReady` still leaves nothing registered, and the next call
 *   starts again;
 * - a request arriving while the pass runs waits for it, and so does a
 *   Direct API reader where the request path registered the services itself,
 *   with no start of `getNextly` to wait on;
 * - a start with nothing to apply runs the pass once, before it resolves.
 *
 * The configuration is a file on disk, read at every load as the loader reads
 * it, so the start's reload sees each edit; only its compile is stood in for
 * (see `development-start-from-config-file.integration.test.ts`).
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it, vi } from "vitest";

/** What the test plugin saw, shared with the configuration the mock builds. */
const probe = vi.hoisted(() => ({
  /** Whether the services read as registered when each `onReady` began. */
  registeredAtReady: [] as boolean[],
  /** The `body` of each note each `onReady` read. */
  read: [] as Array<Array<unknown>>,
  /** How many times the plugin's `destroy` ran. */
  destroyed: 0,
  /** Settled by the test to let a held `onReady` finish. */
  gate: undefined as Promise<void> | undefined,
  /** Called as an `onReady` begins. */
  onReadyBegins: undefined as (() => void) | undefined,
}));

// What the configuration loader returns for the file in the working directory,
// read from disk at every call: a `notes` collection with the fields the file
// names, and a plugin whose `onReady` reads every note's fields.
vi.mock("../../cli/utils/config-loader", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../cli/utils/config-loader")>();
  const [{ readFileSync }, path, config, { sanitizeConfig }, { definePlugin }] =
    await Promise.all([
      import("node:fs"),
      import("node:path"),
      import("../../config"),
      import("../../shared/types/config"),
      import("../../plugins/plugin-context"),
    ]);
  const load = async () => {
    const file = path.join(process.cwd(), "nextly.config.json");
    const declared = JSON.parse(readFileSync(file, "utf8")) as {
      fields: string[];
      /** The plugin's `onReady` throws. */
      failReady?: boolean;
    };
    return {
      config: sanitizeConfig(
        config.defineConfig({
          collections: [
            config.defineCollection({
              slug: "notes",
              fields: declared.fields.map(name => config.text({ name })),
            }),
          ],
          plugins: [
            definePlugin({
              name: "@test/reads-notes",
              version: "1.0.0",
              nextly: ">=0.0.0",
              async onReady(ctx) {
                const { isServicesRegistered } = await import("../../di");
                probe.registeredAtReady.push(isServicesRegistered());
                probe.onReadyBegins?.();
                if (probe.gate !== undefined) await probe.gate;
                if (declared.failReady === true) {
                  throw new Error("the notes plugin could not get ready");
                }
                // Every field the registry knows, the newest included.
                const listed = await ctx.services.collections.listEntries(
                  "notes",
                  {},
                  { as: "system" }
                );
                probe.read.push(
                  listed.data.map(
                    entry => (entry as Record<string, unknown>).body ?? null
                  )
                );
              },
              destroy() {
                probe.destroyed += 1;
              },
            }),
          ],
        })
      ),
      configPath: file,
      dependencies: [],
    };
  };
  return { ...actual, loadConfig: load };
});

import { createScratchDatabase } from "../../__tests__/helpers/fresh-database";
import { clearConfigCache, loadConfig } from "../../cli/utils/config-loader";
import { createAdapter } from "../../database/factory";
import { isServicesRegistered } from "../../di";
import {
  readyPluginsAfterBootApply,
  registerServices,
  shutdownServices,
} from "../../di/register";
import { SchemaEventsRepository } from "../../domains/schema/events/schema-events-repository";
import { recordPluginLifecycle } from "../../domains/schema/ownership/plugin-lifecycle-state";
import { awaitStartOrRetry, getNextly, startSettled } from "../../init";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
} from "../../plugins/test-nextly";
import {
  ensureServicesInitialized,
  requestPathServiceConfig,
} from "../../route-handler/auth-handler";
import { _resetEnvCache } from "../../shared/lib/env";

/** The configuration file: `notes` with `fields`, and how the plugin behaves. */
function configFile(fields: string[], failReady = false): string {
  return `${JSON.stringify({ fields, failReady })}\n`;
}

/** Forget what the plugin saw. */
function resetProbe(): void {
  probe.registeredAtReady = [];
  probe.read = [];
  probe.destroyed = 0;
  probe.gate = undefined;
  probe.onReadyBegins = undefined;
}

describe.each(getConfiguredTestDialects())(
  "a plugin's onReady at a development start (%s)",
  (dialect: TestDialect) => {
    const cleanups: Array<() => Promise<void> | void> = [];

    afterEach(async () => {
      await shutdownServices();
      clearConfigCache();
      resetProbe();
      vi.unstubAllEnvs();
      _resetEnvCache();
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    });

    /** Write the configuration file, so the next load reads it. */
    function writeConfig(fields: string[], failReady = false): void {
      writeFileSync(
        join(process.cwd(), "nextly.config.json"),
        configFile(fields, failReady)
      );
      clearConfigCache();
    }

    /**
     * An app folder holding the configuration with `notes` as `fields`, as the
     * working directory, and a database built for it on which one development
     * start has run. Returns what opens that database.
     */
    async function startedApp(
      fields: string[]
    ): Promise<() => Promise<DrizzleAdapter>> {
      const dir = mkdtempSync(join(tmpdir(), "nextly-ready-after-apply-"));
      const before = process.cwd();
      process.chdir(dir);
      cleanups.push(() => {
        process.chdir(before);
        rmSync(dir, { recursive: true, force: true });
      });
      writeConfig(fields);

      let url: string;
      if (dialect === "sqlite") {
        url = `file:${join(dir, "app.db")}`;
      } else {
        const scratch = await createScratchDatabase(
          dialect,
          "nextly_ready_after_apply"
        );
        url = scratch.url;
        cleanups.push(scratch.drop);
      }
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      _resetEnvCache();
      const adapterFor = () =>
        createAdapter({ type: dialect, url } as Parameters<
          typeof createAdapter
        >[0]) as Promise<DrizzleAdapter>;

      const { config } = await loadConfig();
      await createTestNextly({
        adapter: (await adapterFor()) as never,
        collections: config.collections as never,
      });
      await shutdownServices();
      await developmentStart(adapterFor);
      await shutdownServices();
      resetProbe();
      return adapterFor;
    }

    /** One development start of the app as its file now reads, settled. */
    async function developmentStart(
      adapterFor: () => Promise<DrizzleAdapter>
    ): Promise<void> {
      vi.stubEnv("NODE_ENV", "development");
      const { config } = await loadConfig();
      await getNextly({ config: config as never, adapter: await adapterFor() });
      await startSettled();
    }

    /** The columns of the notes table. */
    async function noteColumns(
      adapterFor: () => Promise<DrizzleAdapter>
    ): Promise<string[]> {
      const reader = await adapterFor();
      try {
        const rows = await reader.executeQuery<{ name: string }>(
          dialect === "sqlite"
            ? `SELECT name FROM pragma_table_info('dc_notes')`
            : dialect === "mysql"
              ? `SELECT COLUMN_NAME AS name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'dc_notes'`
              : `SELECT column_name AS name FROM information_schema.columns WHERE table_name = 'dc_notes'`
        );
        return rows.map(row => String(row.name));
      } finally {
        await reader.disconnect();
      }
    }

    it("starts cleanly when onReady reads a field added since the last start", async () => {
      const adapterFor = await startedApp(["title"]);
      expect(await noteColumns(adapterFor)).not.toContain("body");

      // A field is added while the server is stopped, then it starts again.
      writeConfig(["title", "body"]);
      await developmentStart(adapterFor);

      expect(await noteColumns(adapterFor)).toContain("body");
      // It read every note, the new field included, once the apply had run:
      // by then the services read as registered.
      expect(probe.read).toEqual([[]]);
      expect(probe.registeredAtReady).toEqual([true]);
    }, 300_000);

    it("runs onReady inside the registration where no start's apply follows it", async () => {
      await startedApp(["title"]);
      vi.stubEnv("NODE_ENV", "development");
      const { config } = await loadConfig();

      // A registration that is not a start: the harness's, a command's.
      await createTestNextly({
        adapter: (await createAdapter({
          type: dialect,
          url: process.env.DATABASE_URL,
        } as Parameters<typeof createAdapter>[0])) as never,
        collections: config.collections as never,
        plugins: config.plugins as never,
      });
      // Ready before the services read as registered, and before this returned.
      expect(probe.registeredAtReady).toEqual([false]);
      expect(probe.read).toEqual([[]]);
    }, 300_000);

    it("runs onReady inside the registration at a production start", async () => {
      const adapterFor = await startedApp(["title"]);
      // A production start serves only installed plugins, as `nextly plugins
      // install` records them.
      const installer = await adapterFor();
      try {
        await recordPluginLifecycle(
          new SchemaEventsRepository(installer.getDrizzle(), dialect),
          "@test/reads-notes",
          { state: "installed" }
        );
      } finally {
        await installer.disconnect();
      }
      vi.stubEnv("NODE_ENV", "production");
      _resetEnvCache();
      const { config } = await loadConfig();

      await getNextly({ config: config as never, adapter: await adapterFor() });
      await startSettled();

      expect(probe.registeredAtReady).toEqual([false]);
      expect(probe.read).toEqual([[]]);
    }, 300_000);

    it("leaves nothing registered when onReady fails, and starts again at the next call", async () => {
      const adapterFor = await startedApp(["title"]);
      writeConfig(["title"], true);

      await expect(developmentStart(adapterFor)).rejects.toMatchObject({
        logContext: { reason: "plugin-onready-failed" },
      });
      // The plugin that did not get ready is destroyed, and the services
      // released, as when onReady fails inside the registration.
      expect(isServicesRegistered()).toBe(false);
      expect(probe.destroyed).toBe(1);

      // Fixed, the next call starts again.
      writeConfig(["title"]);
      resetProbe();
      await developmentStart(adapterFor);
      expect(isServicesRegistered()).toBe(true);
      expect(probe.read).toEqual([[]]);
    }, 300_000);

    it("keeps a request waiting until every onReady has run", async () => {
      const adapterFor = await startedApp(["title"]);
      let release!: () => void;
      probe.gate = new Promise<void>(resolve => {
        release = resolve;
      });
      const began = new Promise<void>(resolve => {
        probe.onReadyBegins = resolve;
      });

      const start = developmentStart(adapterFor);
      let served = false;
      let request: Promise<void> | undefined;
      try {
        await began;
        // The services read as registered while onReady is held.
        expect(isServicesRegistered()).toBe(true);

        request = ensureServicesInitialized().then(() => {
          served = true;
        });
        // Long enough for a request that does not wait to get through.
        await new Promise(resolve => setTimeout(resolve, 200));
        expect(served).toBe(false);
        expect(probe.read).toEqual([]);
      } finally {
        // Let the held onReady finish whatever the checks above found, so the
        // start ends before the next test starts one of its own.
        release();
        await start.catch(() => undefined);
      }
      await request;
      expect(served).toBe(true);
      expect(probe.read).toEqual([[]]);
    }, 300_000);

    it("keeps a Direct API reader waiting until a held onReady has run, with no start to wait on", async () => {
      await startedApp(["title"]);
      vi.stubEnv("NODE_ENV", "development");
      let release!: () => void;
      probe.gate = new Promise<void>(resolve => {
        release = resolve;
      });

      // What the request path does when it registers the services itself (no
      // stored config, or a development change to \`localization\`): no start
      // of \`getNextly\` is published for a reader to wait on.
      const { config } = await loadConfig();
      await registerServices(requestPathServiceConfig(config), {
        start: true,
        readyAfterBootApply: true,
      });
      expect(isServicesRegistered()).toBe(true);
      expect(probe.registeredAtReady).toEqual([]);

      let readerThrough = false;
      const reader = awaitStartOrRetry().then(() => {
        readerThrough = true;
      });
      const pass = readyPluginsAfterBootApply();
      try {
        // Long enough for a reader that does not wait to get through.
        await new Promise(resolve => setTimeout(resolve, 200));
        expect(readerThrough).toBe(false);
      } finally {
        // Let the held onReady finish whatever the check above found.
        release();
        await pass.catch(() => undefined);
      }
      await reader;
      expect(readerThrough).toBe(true);
      expect(probe.read).toEqual([[]]);
    }, 300_000);

    it("runs onReady once, before the start resolves, when there is nothing to apply", async () => {
      const adapterFor = await startedApp(["title"]);

      await developmentStart(adapterFor);

      expect(probe.registeredAtReady).toEqual([true]);
      expect(probe.read).toEqual([[]]);
    }, 300_000);
  }
);
