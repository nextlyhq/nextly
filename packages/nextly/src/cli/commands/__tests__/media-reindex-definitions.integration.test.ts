/**
 * `nextly media reindex-usage` leaves the site as it is but for the record it rebuilds, run as
 * the CLI runs it on a site whose definitions the database holds:
 *
 * - the project's code as deployed: every use the saves recorded is found again, in an entry, a
 *   Single, a field group and a `json` field code names media for, and no other table changes;
 * - other code: refused with exit 1, naming each field that differs, and nothing changes;
 * - without the site's secret: the same, since no plugin starts;
 * - a run stopped part way leaves the record unfinished, and the next run completes it;
 * - of two runs at once, the one that began last completes it, and the other never empties the
 *   record under it.
 *
 * @module cli/commands/__tests__/media-reindex-definitions.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

/**
 * What the config file says, as `loadConfig` returns it: `appConfig` as the
 * app wrote it, and `config` with the plugins' collections already folded in.
 */
const loaded = vi.hoisted(() => ({
  config: undefined as unknown,
  appConfig: undefined as unknown,
  projectRoot: "",
}));
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  // As the loader answers: `appConfig` as the app wrote it, which a command
  // starting the runtime boots from, and the folded `config`.
  loadConfig: async () => ({
    config: loaded.config,
    appConfig: loaded.appConfig,
    pluginConsent: NO_PLUGIN_CONSENT,
    configPath: `${loaded.projectRoot}/nextly.config.ts`,
    projectRoot: loaded.projectRoot,
    dependencies: [],
  }),
}));

/** The record of who the command line acts as, in a folder of the test's own. */
const record = vi.hoisted(() => ({ folder: "" }));
vi.mock("../../local-owner/choice-store", async importOriginal => ({
  ...(await importOriginal<typeof import("../../local-owner/choice-store")>()),
  localOwnersFolder: () => record.folder,
}));

/**
 * The run's database, as its line reads it from the environment, on this
 * machine: the test's databases are, and a run with no line read would not be
 * held by the gate at all.
 */
vi.mock("../../environment", async importOriginal => {
  const actual = await importOriginal<typeof import("../../environment")>();
  const { databaseIn } = await import("../../local-owner/choice-store");
  return {
    ...actual,
    runDatabaseTarget: () => ({
      ...databaseIn(process.cwd()),
      place: "local" as const,
    }),
  };
});

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import {
  defineCollection,
  defineConfig,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  json,
  text,
  upload,
} from "../../../config";
import { getService } from "../../../di/service-access";
import { Nextly } from "../../../direct-api/nextly";
import { getNextly } from "../../../init";
import { MEDIA_USAGE_RECORDED_KEY } from "../../../domains/media/usage/media-usage-store";
import { MetaService } from "../../../domains/meta/services/meta-service";
import { MEDIA_USAGE_TABLE } from "../../../schemas/media-usage/table-name";
import { NO_PLUGIN_CONSENT } from "../../../plugins/plugin-consent";
import { definePlugin } from "../../../plugins/plugin-context";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import type { TestNextly } from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import { commandAt } from "../../__tests__/helpers/answer-only-invocations";
import {
  account,
  makeSuperAdmin,
  minute,
} from "../../__tests__/helpers/local-people";
import type { CommandContext } from "../../context";
import { LOCAL_OWNERS_FOLDER } from "../../local-owner/choice-store";
import { beginLocalOwnerRun } from "../../local-owner/setup-only";
import { createProgram } from "../../program";
import { createLogger } from "../../utils/logger";
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { createCliAdapter } from "../../utils/adapter";
import { runDbSync } from "../db-sync";
import { mediaReindexUsageAction } from "../media";

const POSTS = "reindex_posts";
const NOTES = "reindex_plugin_notes";
const SITE = "reindex_site";

const notesCollection = defineCollection({
  slug: NOTES,
  fields: [text({ name: "title" })],
});

/**
 * A plugin contributing a collection: booting from a config that already
 * holds it would fold it a second time and refuse the slug as a duplicate.
 */
const notesPlugin = definePlugin({
  name: "reindex-notes",
  version: "1.0.0",
  nextly: ">=0.0.1",
  contributes: { collections: [notesCollection] },
  // As the form builder does: its digest key, sealed under the site's secret, opened at start.
  init: async ctx => {
    await ctx.security.digests.prepare();
  },
});

/** A collection with a `json` field, whose media only code can name. */
const dataCollection = defineCollection({
  slug: "reindex_data",
  fields: [
    text({ name: "title" }),
    json({
      name: "data",
      mediaReferences: value => {
        const { picture } = (value ?? {}) as { picture?: string };
        return picture === undefined
          ? []
          : [{ path: "picture", mediaId: picture }];
      },
    }),
  ],
});

/** The posts, with `more` beside what every version of the code has. */
const posts = (more: Parameters<typeof defineCollection>[0]["fields"]) =>
  defineCollection({
    slug: POSTS,
    fields: [
      text({ name: "title" }),
      upload({ name: "cover", relationTo: "media" }),
      fieldGroup({ name: "hero", fieldGroup: "reindex_hero" }),
      ...more,
    ],
  });

/** What every version of the code declares beside its collections. */
const DECLARED = {
  plugins: [notesPlugin],
  singles: [
    defineSingle({
      slug: SITE,
      fields: [upload({ name: "logo", relationTo: "media" })],
    }),
  ],
  fieldGroups: [
    defineFieldGroup({
      slug: "reindex_hero",
      fields: [upload({ name: "image", relationTo: "media" })],
    }),
  ],
};

const config = defineConfig({
  ...DECLARED,
  collections: [dataCollection, posts([text({ name: "summary" })])],
});

/**
 * Run `work` on the application, then stop it: through the Direct API as
 * trusted code, as the test's own setup and checks are, never as a person.
 */
async function onTheSite<T>(work: (nextly: Nextly) => Promise<T>): Promise<T> {
  const started = await getNextly({ config } as never);
  try {
    return await work(new Nextly({ overrideAccess: true }));
  } finally {
    await (started as unknown as { shutdown: () => Promise<void> }).shutdown();
  }
}

/**
 * The application as the people helpers take it: its adapter and its Direct
 * API, while it is started.
 */
function harnessOf(nextly: Nextly): TestNextly {
  return { adapter: getService("adapter"), nextly } as unknown as TestNextly;
}

/** `process.exit`, stopped: the test's run ends where the command's would. */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** The site's code with `more` in place of the posts' summary. */
const otherCode = (more: Parameters<typeof defineCollection>[0]["fields"]) =>
  defineConfig({
    ...DECLARED,
    collections: [dataCollection, posts(more)],
  });

describeEachDialect(
  "nextly media reindex-usage and the stored definitions",
  dialect => {
    let dir: string;
    let drop: () => Promise<void>;

    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), "nextly-reindex-"));
      record.folder = join(dir, "settings", LOCAL_OWNERS_FOLDER);
      let url = `file:${join(dir, "test.db")}`;
      drop = async () => {};
      if (dialect !== "sqlite") {
        const scratch = await createScratchDatabase(dialect, "nextly_reindex");
        url = scratch.url;
        drop = scratch.drop;
      }
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      _resetEnvCache();
      vi.spyOn(process, "cwd").mockReturnValue(dir);
      loaded.appConfig = config;
      loaded.projectRoot = dir;
      writeFileSync(join(dir, "nextly.config.ts"), "export default {};\n");
      vi.spyOn(process, "chdir").mockImplementation(() => {});
      // As the loader folds it: the plugin's collection already among the
      // collections, which a boot must not fold a second time.
      loaded.config = {
        ...config,
        collections: [...(config.collections ?? []), notesCollection],
      };
      // The collection's table, as `nextly db:sync` makes it on a development
      // database, before the application starts on it: its own run, as the
      // program begins one, so no earlier test's run is held at its connection.
      beginLocalOwnerRun(commandAt(createProgram(), ["db:sync"]), {});
      await runDbSync(
        { cwd: dir, autoSync: true } as Parameters<typeof runDbSync>[0],
        {
          logger: createLogger({ quiet: true }),
          options: {},
          cwd: dir,
        } as CommandContext
      );
      // The first administrator, whom the command line acts as unless another
      // person is chosen for this project and database.
      await onTheSite(async nextly => {
        const t = harnessOf(nextly);
        await account(t, "ada", "Ada", minute(1));
        await makeSuperAdmin(t, "ada");
      });
    }, 120_000);

    afterEach(async () => {
      vi.restoreAllMocks();
      try {
        await drop();
      } finally {
        vi.unstubAllEnvs();
        _resetEnvCache();
        process.exitCode = undefined;
        rmSync(dir, { recursive: true, force: true });
      }
    }, 60_000);

    /** Every table's columns and rows, over a connection of the test's own. */
    async function whole(): Promise<Map<string, string>> {
      const adapter = (await createCliAdapter({
        dialect,
        databaseUrl: process.env.DATABASE_URL as string,
      } as never)) as unknown as DrizzleAdapter & {
        disconnect(): Promise<void>;
      };
      const q = (name: string) =>
        dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
      const schema = dialect === "mysql" ? "DATABASE()" : "current_schema()";
      try {
        const tables = await adapter.executeQuery<{ name: string }>(
          dialect === "sqlite"
            ? "SELECT name FROM sqlite_master WHERE type = 'table'"
            : `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = ${schema}`
        );
        const all = new Map<string, string>();
        for (const { name } of tables) {
          const rows = await adapter.executeQuery<Record<string, unknown>>(
            `SELECT * FROM ${q(name)}`
          );
          const columns = await adapter.executeQuery(
            dialect === "sqlite"
              ? `SELECT name FROM pragma_table_info('${name}')`
              : `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = ${schema} AND table_name = '${name}' ORDER BY 1`
          );
          all.set(
            name,
            JSON.stringify([
              columns,
              rows.map(row => JSON.stringify(row)).sort(),
            ])
          );
        }
        return all;
      } finally {
        await adapter.disconnect();
      }
    }

    /** The tables that differ between two readings of the database. */
    const changed = (before: Map<string, string>, after: Map<string, string>) =>
      [...new Set([...before.keys(), ...after.keys()])]
        .filter(name => before.get(name) !== after.get(name))
        .sort();

    /** Runs the command from `code`, and answers how it ended and which tables changed. */
    async function reindex(
      code: ReturnType<typeof defineConfig>,
      {
        dryRun = false,
        acceptRemoved = false,
        secret,
      }: { dryRun?: boolean; acceptRemoved?: boolean; secret?: string } = {}
    ) {
      // Started once more on the site's own code, so a first start's writes are not counted.
      await onTheSite(async () => {});
      const before = await whole();
      loaded.appConfig = code;
      loaded.config = {
        ...code,
        collections: [...(code.collections ?? []), notesCollection],
      };
      if (secret !== undefined) vi.stubEnv("NEXTLY_SECRET", secret);
      _resetEnvCache();
      const codes: (number | undefined)[] = [];
      const printed: string[] = [];
      const keep = (...args: unknown[]) => {
        printed.push(args.map(String).join(" "));
      };
      for (const name of ["log", "error", "warn"] as const) {
        vi.spyOn(console, name).mockImplementation(keep);
      }
      // The first code is the run's: the command's own `catch` meets the stand-in's throw.
      vi.spyOn(process, "exit").mockImplementation(code => {
        codes.push(typeof code === "number" ? code : undefined);
        throw new Exited(typeof code === "number" ? code : undefined);
      });
      const command = commandAt(createProgram(), ["media", "reindex-usage"]);
      beginLocalOwnerRun(command, {});
      await mediaReindexUsageAction({ dryRun, acceptRemoved }, command).catch(
        error => {
          if (!(error instanceof Exited)) throw error;
        }
      );
      return {
        code: codes[0],
        printed: printed.join("\n"),
        changed: changed(before, await whole()),
      };
    }

    const OTHER_SECRET = "a-developers-own-secret-which-is-not-the-sites!!";

    it("finds every use again from the deployed code, and changes no other table", async () => {
      const uses = () =>
        onTheSite(async () =>
          (
            await getService("adapter").select<Record<string, unknown>>(
              MEDIA_USAGE_TABLE,
              {}
            )
          )
            .map(row => [row.subjectSlug, row.fieldPath, row.mediaId])
            .sort()
        );
      const media = await onTheSite(async nextly => {
        const [cover, hero, picture, logo] = await Promise.all(
          ["cover", "hero", "picture", "logo"].map(async name => {
            const id = randomUUID();
            await getService("adapter").insert("media", {
              id,
              filename: `${name}.png`,
              originalFilename: `${name}.png`,
              mimeType: "image/png",
              size: 1,
              url: `/uploads/${name}.png`,
              uploadedAt: new Date(),
              updatedAt: new Date(),
            });
            return id;
          })
        );
        await nextly.create({
          collection: POSTS,
          data: { title: "One", cover, hero: { image: hero } },
        });
        await nextly.create({
          collection: dataCollection.slug,
          data: { title: "Two", data: { picture } },
        });
        await nextly.updateSingle({
          slug: SITE,
          data: { logo, _overwrite: true },
        });
        return [cover, hero, picture, logo].sort();
      });
      const recorded = await uses();
      expect(recorded.map(([, , id]) => id).sort()).toEqual(media);

      // Emptied, so what the rebuild leaves is what it found.
      await onTheSite(() =>
        getService("adapter").delete(MEDIA_USAGE_TABLE, {
          and: [{ column: "id", op: "IS NOT NULL" }],
        })
      );
      const run = await reindex(config);
      expect(run.code, run.printed).toBe(0);
      expect(run.printed).toContain("the record holds 4 use(s)");
      expect(run.changed).toEqual([MEDIA_USAGE_TABLE, "nextly_meta"].sort());
      expect(await uses()).toEqual(recorded);
    }, 180_000);

    it("needs no secret of the site's", async () => {
      const run = await reindex(config, { secret: OTHER_SECRET });
      expect(run.code, run.printed).toBe(0);
      expect(run.changed).toEqual(["nextly_meta"]);
    }, 180_000);

    it.each([
      ["with the site's secret", undefined],
      ["with another", OTHER_SECRET],
    ])(
      "refuses other code %s, naming the fields, and changes nothing",
      async (_title, secret) => {
        const run = await reindex(otherCode([text({ name: "laptop_only" })]), {
          secret,
        });
        expect(run.code).toBe(1);
        expect(run.printed).toContain(
          `collection \`${POSTS}\`: only in the code: \`laptop_only\`; only in the database: \`summary\``
        );
        expect(run.printed).toContain(
          "Run it from the code this database was deployed from."
        );
        expect(run.printed).toContain("(CODE_DIFFERS_FROM_DATABASE)");
        expect(run.printed).not.toContain("nextly migrate");
        expect(run.changed).toEqual([]);
      },
      180_000
    );

    it("notes a collection only the database holds, and rebuilds", async () => {
      const run = await reindex(
        defineConfig({ ...DECLARED, collections: [dataCollection] })
      );
      expect(run.printed).toContain(`collection \`${POSTS}\``);
      expect(run.code, run.printed).toBe(0);
      expect(run.changed).toEqual(["nextly_meta"]);
    }, 180_000);

    it("stops at a collection with a json field that only the database holds, and goes on with --accept-removed", async () => {
      const without = defineConfig({
        ...DECLARED,
        collections: (config.collections ?? []).filter(
          ({ slug }) => slug !== dataCollection.slug
        ),
      });
      const refused = await reindex(without);
      expect(refused.code).toBe(1);
      expect(refused.printed).toContain("collection `reindex_data`: `data`");
      expect(refused.printed).toContain("--accept-removed");
      expect(refused.printed).toContain("(MEDIA_REINDEX_UNDECLARED_CONTENT)");
      expect(refused.changed).toEqual([]);

      const accepted = await reindex(without, { acceptRemoved: true });
      expect(accepted.code, accepted.printed).toBe(0);
      expect(accepted.changed).toEqual(["nextly_meta"]);
    }, 180_000);

    it("stops where media is used in a language the code does not list, and goes on with --accept-removed", async () => {
      const code = defineConfig({
        ...config,
        localization: { locales: ["en"], defaultLocale: "en" },
      });
      await onTheSite(async () => {
        const id = randomUUID();
        await getService("adapter").insert("media", {
          id,
          filename: "fr.png",
          originalFilename: "fr.png",
          mimeType: "image/png",
          size: 1,
          url: "/uploads/fr.png",
          uploadedAt: new Date(),
          updatedAt: new Date(),
        });
        await getService("adapter").insert(MEDIA_USAGE_TABLE, {
          id: randomUUID(),
          mediaId: id,
          subjectKind: "collection",
          subjectSlug: POSTS,
          documentId: randomUUID(),
          fieldPath: "hero.image",
          locale: "fr",
        });
      });
      const refused = await reindex(code);
      expect(refused.code).toBe(1);
      expect(refused.printed).toContain(
        "media is used in languages this code does not list: `fr`"
      );
      expect(refused.printed).toContain("(MEDIA_REINDEX_UNDECLARED_CONTENT)");
      expect(refused.changed).toEqual([]);

      const accepted = await reindex(code, {
        dryRun: true,
        acceptRemoved: true,
      });
      expect(accepted.code, accepted.printed).toBe(0);
      expect(accepted.changed).toEqual([]);
    }, 180_000);

    it("shows the same refusal in a dry run, and changes nothing", async () => {
      const run = await reindex(otherCode([text({ name: "laptop_only" })]), {
        dryRun: true,
      });
      expect(run.printed).toContain("only in the code: `laptop_only`");
      expect(run.changed).toEqual([]);
    }, 180_000);

    /** The mark that says the record is complete, or null. */
    async function mark(): Promise<unknown> {
      const adapter = (await createCliAdapter({
        dialect,
        databaseUrl: process.env.DATABASE_URL as string,
      } as never)) as unknown as DrizzleAdapter & {
        disconnect(): Promise<void>;
      };
      try {
        return await new MetaService(
          adapter,
          createLogger({ quiet: true })
        ).get(MEDIA_USAGE_RECORDED_KEY);
      } finally {
        await adapter.disconnect();
      }
    }

    /** A rebuild in a process of its own, held part way through its start with `hold-start`. */
    function rebuildProcess(...more: "hold-start"[]) {
      const proc = spawn(
        process.execPath,
        [
          "--import",
          "tsx",
          join(__dirname, "helpers", "media-rebuild-process.ts"),
          dialect,
          process.env.DATABASE_URL as string,
          ...more,
        ],
        { cwd: join(__dirname, "..", "..", "..", ".."), stdio: "pipe" }
      );
      let said = "";
      for (const stream of [proc.stdout, proc.stderr]) {
        stream.on("data", chunk => {
          said += String(chunk);
        });
      }
      const ended = new Promise<{ code: number | null; said: string }>(
        resolve => proc.on("close", code => resolve({ code, said }))
      );
      // One that ended on its own reads no more: a word written to it then is lost, and how it
      // ended is told by `ended`, not by the pipe.
      proc.stdin.on("error", () => {});
      const has = (word: string) => said.split("\n").includes(word);
      return {
        has,
        /** Waits until it has said `word`, and fails where it ends first. */
        until: (word: string) =>
          vi.waitFor(
            () => {
              if (has(word)) return;
              throw new Error(
                `never said ${word} (exit ${String(proc.exitCode)}): ${said}`
              );
            },
            { timeout: 60_000, interval: 50 }
          ),
        goOn: () => proc.stdin.write("go\n"),
        finish: () => {
          proc.stdin.write("go\n");
          return ended;
        },
        kill: () => {
          proc.kill("SIGKILL");
          return ended;
        },
      };
    }

    /** One that has emptied the record and begun to read. */
    async function rebuilding() {
      const run = rebuildProcess();
      await run.until("reading");
      return run;
    }

    it("leaves the record unfinished where a run is stopped part way, and the next completes it", async () => {
      await (await rebuilding()).finish();
      expect(await mark()).not.toBeNull();

      await (await rebuilding()).kill();
      expect(await mark()).toBeNull();

      expect((await (await rebuilding()).finish()).code).toBe(0);
      expect(await mark()).not.toBeNull();
    }, 180_000);

    it("lets only the last of two processes to begin mark the record complete, whichever ends first", async () => {
      const first = await rebuilding();
      const second = await rebuilding();
      const ended = await first.finish();
      expect(ended.code, ended.said).toBe(1);
      expect(ended.said).toContain(
        "Another run of `nextly media reindex-usage`"
      );
      // The second has emptied the record and is still reading: were it stopped now, the record
      // must not read as complete.
      expect(await mark()).toBeNull();
      await second.kill();
      expect(await mark()).toBeNull();

      const third = await rebuilding();
      const fourth = await rebuilding();
      expect((await fourth.finish()).code).toBe(0);
      const completed = await mark();
      expect(completed).not.toBeNull();
      expect((await third.finish()).code).toBe(1);
      expect(await mark()).toEqual(completed);
    }, 180_000);

    it("never empties the record under a run that began after it, however long its start takes", async () => {
      const first = rebuildProcess("hold-start");
      await first.until("held");
      const second = rebuildProcess();
      await second.until("beginning");
      // Time for the second to reach its own start, where it waits for the first's to end.
      await new Promise(resolve => setTimeout(resolve, 1_500));
      expect(second.has("reading")).toBe(false);

      first.goOn();
      await second.until("reading");
      // The first is overtaken: it ends saying so, and the second completes the record.
      expect((await first.finish()).code).toBe(1);
      expect(await mark()).toBeNull();
      expect((await second.finish()).code).toBe(0);
      expect(await mark()).not.toBeNull();
    }, 180_000);
  }
);
