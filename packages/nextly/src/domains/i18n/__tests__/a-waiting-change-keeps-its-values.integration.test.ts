/**
 * A waiting change keeps its values through `nextly migrate`.
 *
 * A change saved on a published document waits in two parts: its language's text, and what every
 * language shares where the change touches it. When a developer then takes a text field out of a
 * group, the waiting text still holds that field's value, under a name the group no longer has.
 * `nextly migrate` splits a waiting change an earlier release kept whole, and it must not take this
 * one for such a change: what it would lift out as "shared" is the leftover name alone, and a
 * publish would put that live over the group's numbers, dates and lists in every language.
 *
 * Run as an owner runs it: the migration file is created and `nextly migrate` applies it, twice, by
 * somebody who confirms a backup; then once by each other road a site takes: at a terminal, in a
 * build's own process with nobody to ask, by `nextly db:sync`, and by a production start that
 * applies migrations. No road finds anything to ask about. The waiting rows are compared as stored,
 * every column. Then each change is published, with the field still out and with it put back by a
 * migration of its own, and every language's live values are read.
 *
 * Broken by: splitting a group because it holds a name the config does not know; comparing only the
 * text, which survives the split; a check of one container that misses a group in a group, in a
 * row or in a field group; and a check of one language where two wait.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../../cli/__tests__/helpers/run-nextly";
import { runDbSync } from "../../../cli/commands/db-sync";
import { runMigrate } from "../../../cli/commands/migrate";
import { runMigrateCreate } from "../../../cli/commands/migrate-create";
import type { CommandContext } from "../../../cli/program";
import { createLogger } from "../../../cli/utils/logger";
import {
  checkbox,
  date,
  defineCollection,
  defineConfig,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  number,
  relationship,
  repeater,
  select,
  text,
  upload,
} from "../../../config";
import { createAdapter } from "../../../database/factory";
import { getDialectTables } from "../../../database/index";
import { clearServices, shutdownServices } from "../../../di/register";
import { getNextly, shutdownNextly, startSettled } from "../../../init";
import { _resetBootMigrationsGateForTest } from "../../../init/boot-migrations-gate";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { resetDispatcherForTests } from "../../../route-handler/auth-handler";
import { _resetEnvCache } from "../../../shared/lib/env";
import { parsedValue } from "../../../shared/lib/json-column-value";
import { sanitizeConfig } from "../../../shared/types/config";
import { clearRegistryRowCache } from "../../dynamic-collections/services/collection-row-cache";
import { setNonInteractive } from "../../schema/migrate/can-prompt";

// Written for per-language storage, as every installation runs it.
perLanguageStorageSuite();

/** The configuration the commands load, and the folder they run in. */
const project = vi.hoisted(() => ({ config: undefined as unknown, dir: "" }));
vi.mock("../../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../cli/utils/config-loader")
  >()),
  loadConfig: async () => ({
    config: project.config,
    appConfig: project.config,
    projectRoot: project.dir,
    dependencies: [],
  }),
}));

/** What a command asks at a terminal, each answered yes. */
const asked = vi.hoisted(() => [] as string[]);
vi.mock("../../../cli/utils/prompt-cancelled", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../cli/utils/prompt-cancelled")
  >()),
  askYesInTerminal: async (question: string) => {
    asked.push(question);
    return true;
  },
}));

type Doc = Record<string, unknown>;

/** The site before the field goes, without it, and with it put back beside the field added since. */
type Stage = "before" | "field taken out" | "field put back";

const retiredIn = (stage: Stage) =>
  stage === "field taken out" ? [] : [text({ name: "retired" })];

/** A text of each language's, the one taken out, and a shared value of each kind. */
const facts = (stage: Stage) => [
  text({ name: "label" }),
  ...retiredIn(stage),
  number({ name: "amount" }),
  checkbox({ name: "featured" }),
  select({
    name: "size",
    options: [
      { label: "Small", value: "small" },
      { label: "Large", value: "large" },
    ],
  }),
  date({ name: "since" }),
  relationship({ name: "topic", relationTo: "topics" }),
  upload({ name: "picture", relationTo: "media" }),
];

const fieldsOf = (stage: Stage) => [
  text({ name: "title" }),
  ...(stage === "before" ? [] : [text({ name: "added" })]),
  group({ name: "plain", fields: facts(stage) }),
  group({
    name: "wrapper",
    fields: [group({ name: "inside", fields: facts(stage) })],
  }),
  group({
    name: "credits",
    fields: [
      text({ name: "label" }),
      ...retiredIn(stage),
      repeater({
        name: "links",
        fields: [text({ name: "label" }), number({ name: "amount" })],
      }),
    ],
  }),
  repeater({
    name: "items",
    fields: [group({ name: "inside", fields: facts(stage) })],
  }),
  group({
    name: "holder",
    fields: [fieldGroup({ name: "card", component: "card" })],
  }),
];

const LIFECYCLE = {
  localized: true,
  status: true,
  versions: { drafts: true },
} as const;

/** The documents of a case: published while the field is out, and once it is back. */
const PUBLISHED = ["field taken out", "field put back"] as const;

const site = (stage: Stage, atStart = false) =>
  defineConfig({
    fieldGroups: [defineFieldGroup({ slug: "card", fields: facts(stage) })],
    collections: [
      defineCollection({ slug: "topics", fields: [text({ name: "title" })] }),
      defineCollection({
        slug: "articles",
        ...LIFECYCLE,
        fields: fieldsOf(stage),
      }),
    ],
    singles: PUBLISHED.map((_, index) =>
      defineSingle({
        slug: `page${index}`,
        ...LIFECYCLE,
        fields: fieldsOf(stage),
      })
    ),
    localization: { locales: ["en", "es"], defaultLocale: "en" },
    db: {
      migrationsDir: atStart ? join(project.dir, "migrations") : "./migrations",
      runMigrationsOnBoot: atStart,
    },
  });

const PICTURE = "picture-1";
const LINK = "link-1";
const ROW = "row-1";

/** A document's values in one language, `said` marking its text as live or waiting. */
function values(locale: string, said: string, topic: string): Doc {
  const own = (where: string) => ({
    label: `${where} ${locale} ${said}`,
    retired: `retired ${locale} ${said}`,
    amount: 5,
    featured: true,
    size: "large",
    since: "2026-01-02T00:00:00.000Z",
    topic,
    picture: PICTURE,
  });
  return {
    title: `title ${locale} ${said}`,
    plain: own("plain"),
    wrapper: { inside: own("inside") },
    credits: {
      label: `credits ${locale} ${said}`,
      retired: `retired ${locale} ${said}`,
      links: [{ id: LINK, label: `link ${locale} ${said}`, amount: 5 }],
    },
    items: [{ id: ROW, inside: own("row") }],
    holder: { card: own("card") },
  };
}

/** A related document or picture by its id, as a read may expand it. */
const idOf = (value: unknown): unknown =>
  typeof value === "object" && value !== null
    ? (value as { id?: unknown }).id
    : value;

/**
 * What a person sees of a document, in a shape the values written are compared with. While the
 * field is out, a list's text beside it is not asked for here: this is about the waiting change.
 */
function shown(document: Doc, stage: Stage): Doc {
  const own = (value: unknown): Doc => {
    const held = value as Doc;
    return {
      label: held.label,
      ...(stage === "field taken out" ? {} : { retired: held.retired }),
      amount: held.amount,
      featured: held.featured,
      size: held.size,
      since: new Date(held.since as string).toISOString(),
      topic: idOf(held.topic),
      picture: idOf(held.picture),
    };
  };
  const credits = document.credits as { label: unknown; retired: unknown };
  const { links } = document.credits as { links: Doc[] };
  return {
    title: document.title,
    plain: own(document.plain),
    wrapper: { inside: own((document.wrapper as Doc).inside) },
    credits: {
      label: credits.label,
      ...(stage === "field taken out" ? {} : { retired: credits.retired }),
      links: links.map(({ id, label, amount }) =>
        stage === "field taken out" ? { id, amount } : { id, label, amount }
      ),
    },
    items: (document.items as Doc[]).map(row => ({
      id: row.id,
      inside: own(row.inside),
    })),
    holder: { card: own((document.holder as Doc).card) },
  };
}

describe.each(getConfiguredTestDialects())(
  "a waiting change through nextly migrate (%s)",
  (dialect: TestDialect) => {
    let url = "";
    let app: TestNextly | undefined;
    let closers: (() => Promise<unknown>)[] = [];

    beforeEach(async () => {
      asked.length = 0;
      project.dir = mkdtempSync(join(tmpdir(), "nextly-waiting-change-"));
      mkdirSync(join(project.dir, "migrations"));
      // As a build runs the command: nobody is there to be asked.
      setNonInteractive(true);
      if (dialect === "sqlite") {
        url = `file:${join(project.dir, "site.db")}`;
      } else {
        const scratch = await createScratchDatabase(dialect, "nextly_waits");
        closers.push(scratch.drop);
        url = scratch.url;
      }
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      _resetEnvCache();
    }, 60_000);

    afterEach(async () => {
      await app?.destroy();
      app = undefined;
      await shutdownServices().catch(() => undefined);
      setNonInteractive(false);
      for (const close of closers.splice(0)) await close();
      closers = [];
      vi.unstubAllEnvs();
      _resetEnvCache();
      rmSync(project.dir, { recursive: true, force: true });
    }, 60_000);

    async function open(): Promise<DrizzleAdapter> {
      return (await createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0])) as unknown as DrizzleAdapter;
    }

    /** The site running at `stage`, on the case's database. */
    async function start(stage: Stage): Promise<TestNextly> {
      await app?.destroy();
      clearServices();
      clearRegistryRowCache();
      const { fieldGroups, collections, singles, localization } = site(stage);
      app = await createTestNextly({
        adapter: (await open()) as never,
        fieldGroups,
        collections,
        singles,
        localization,
      } as Parameters<typeof createTestNextly>[0]);
      return app;
    }

    async function stop(): Promise<void> {
      await app?.destroy();
      app = undefined;
      await shutdownServices();
    }

    /** One command of the CLI over the project, which must succeed. */
    async function command(
      run: (context: CommandContext) => Promise<void>
    ): Promise<void> {
      const said: string[] = [];
      const capture = (message: string) => void said.push(message);
      const exit = vi.spyOn(process, "exit").mockImplementation(code => {
        throw new Error(`exit ${String(code)}`);
      });
      const printed = vi
        .spyOn(console, "error")
        .mockImplementation((...parts) => capture(parts.map(String).join(" ")));
      try {
        await run({
          logger: {
            ...createLogger({ quiet: true }),
            info: capture,
            warn: capture,
            success: capture,
            error: capture,
          },
          options: {},
          cwd: project.dir,
        } as CommandContext);
      } catch (error) {
        throw new Error(`${(error as Error).message}\n${said.join("\n")}`);
      } finally {
        exit.mockRestore();
        printed.mockRestore();
      }
    }

    /** `nextly migrate:create` for the site at `stage`. */
    function createMigration(stage: Stage): Promise<void> {
      project.config = site(stage);
      // Taking a text out of a field group drops its column: agreed to.
      return command(context =>
        runMigrateCreate(
          stage.replaceAll(" ", "_"),
          { cwd: project.dir, acceptDataLoss: true } as Parameters<
            typeof runMigrateCreate
          >[1],
          context
        )
      );
    }

    /** `nextly migrate` for the site at `stage`, by default with a backup confirmed. */
    function migrate(stage: Stage, backupConfirmed = true): Promise<void> {
      project.config = site(stage);
      return command(context =>
        runMigrate(
          {
            cwd: project.dir,
            acceptDataLoss: true,
            backupConfirmed,
          } as Parameters<typeof runMigrate>[0],
          context
        )
      );
    }

    /** `nextly migrate` at a terminal, where it may ask. */
    async function migrateAtATerminal(stage: Stage): Promise<void> {
      setNonInteractive(false);
      vi.stubEnv("CI", "");
      const streams = [process.stdin, process.stdout];
      const before = streams.map(stream => stream.isTTY);
      for (const stream of streams) stream.isTTY = true;
      try {
        await migrate(stage, false);
      } finally {
        streams.forEach((stream, index) => {
          stream.isTTY = before[index]!;
        });
        setNonInteractive(true);
      }
    }

    /** `nextly db:sync` for the site at `stage`, as in development. */
    function sync(stage: Stage): Promise<void> {
      project.config = site(stage);
      return command(context =>
        runDbSync(
          {
            cwd: project.dir,
            autoSync: true,
            acceptDataLoss: true,
            backupConfirmed: true,
          } as Parameters<typeof runDbSync>[0],
          context
        )
      );
    }

    /**
     * `nextly migrate` in a process of its own, as a build starts it: with nobody to confirm a
     * backup, so a step that finds work to do refuses the build.
     */
    async function migrateInItsOwnProcess(stage: Stage): Promise<void> {
      writeFileSync(
        join(project.dir, "nextly.config.ts"),
        `export default ${JSON.stringify(site(stage))};\n`
      );
      const ran = await runNextly(
        ["migrate", "--accept-data-loss", "--non-interactive"],
        project.dir,
        { DATABASE_URL: url, DB_DIALECT: dialect, NODE_ENV: "test" },
        2 * NEXTLY_RUN_TIMEOUT
      );
      expect(ran.status, `${ran.stdout}\n${ran.stderr}`).toBe(0);
    }

    /** A production start of the site at `stage` that applies its migrations. */
    async function startApplyingMigrations(stage: Stage): Promise<void> {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("NEXTLY_ACCEPT_DATA_LOSS", "true");
      _resetEnvCache();
      try {
        await getNextly({
          config: sanitizeConfig(site(stage, true) as never) as never,
        });
        await startSettled();
      } finally {
        await shutdownNextly();
        await shutdownServices();
        resetDispatcherForTests();
        _resetBootMigrationsGateForTest();
        vi.stubEnv("NODE_ENV", "test");
        _resetEnvCache();
      }
    }

    /** Every waiting change as stored, each column, its values read. */
    async function waitingRows(): Promise<Doc[]> {
      const adapter = await open();
      try {
        const found = (await adapter.executeQuery(
          "SELECT * FROM nextly_versions WHERE version_no IS NULL ORDER BY id"
        )) as unknown;
        const rows = (
          Array.isArray(found) ? found : (found as { rows: Doc[] }).rows
        ) as Doc[];
        return rows.map(row => ({
          ...row,
          snapshot: parsedValue(row.snapshot),
        }));
      } finally {
        await adapter.disconnect();
      }
    }

    /** Each document of the case, by when it is published. */
    type Documents = Record<
      (typeof PUBLISHED)[number],
      { entry: string; single: string }
    >;

    const target = (kind: "entry" | "single", id: string) =>
      kind === "entry" ? { collection: "articles", id } : { slug: id };

    async function save(
      kind: "entry" | "single",
      id: string,
      locale: string,
      data: Doc
    ): Promise<void> {
      const args = {
        ...target(kind, id),
        locale,
        data: { ...data, _overwrite: true },
        overrideAccess: true,
      };
      if (kind === "entry") await app!.nextly.update(args as never);
      else await app!.nextly.updateSingle(args as never);
    }

    async function read(
      kind: "entry" | "single",
      id: string,
      locale: string
    ): Promise<Doc> {
      const args = {
        ...target(kind, id),
        locale,
        fallbackLocale: false,
        overrideAccess: true,
      };
      return (kind === "entry"
        ? await app!.nextly.findByID(args as never)
        : await app!.nextly.findSingle(args as never)) as unknown as Doc;
    }

    let topic = "";

    /** The site before the field goes: everything live in both languages, a change waiting in each of `waiting`. */
    async function written(waiting: readonly string[]): Promise<Documents> {
      await createMigration("before");
      await migrate("before");
      const t = await start("before");
      const db = t.adapter.getDrizzle() as unknown as {
        insert: (table: unknown) => { values: (row: Doc) => Promise<unknown> };
      };
      await db.insert(getDialectTables(dialect).media).values({
        id: PICTURE,
        filename: "p.png",
        originalFilename: "p.png",
        mimeType: "image/png",
        size: 1,
        url: "/uploads/p.png",
        uploadedAt: new Date(),
        updatedAt: new Date(),
      });
      const made = await t.nextly.create({
        collection: "topics",
        data: { title: "Topic" },
        overrideAccess: true,
      });
      topic = String((made.item as Doc).id);
      const live = (locale: string) => ({
        ...values(locale, "live", topic),
        status: "published",
      });
      const documents = {} as Documents;
      for (const [index, when] of PUBLISHED.entries()) {
        const created = await t.nextly.create({
          collection: "articles",
          locale: "en",
          data: live("en"),
          overrideAccess: true,
        });
        documents[when] = {
          entry: String((created.item as Doc).id),
          single: `page${index}`,
        };
        const { entry, single } = documents[when];
        await save("single", single, "en", live("en"));
        for (const [kind, id] of [
          ["entry", entry],
          ["single", single],
        ] as const) {
          await save(kind, id, "es", live("es"));
          for (const locale of waiting) {
            await save(kind, id, locale, values(locale, "waiting", topic));
          }
        }
      }
      await stop();
      return documents;
    }

    /** Publishes each waiting change of `documents[stage]`, and reads every language live. */
    async function expectPublishedWhole(
      documents: Documents,
      stage: (typeof PUBLISHED)[number],
      waiting: readonly string[]
    ): Promise<void> {
      await start(stage);
      for (const [kind, id] of Object.entries(documents[stage]) as [
        "entry" | "single",
        string,
      ][]) {
        for (const locale of waiting) {
          await save(kind, id, locale, { status: "published" });
        }
        for (const locale of ["en", "es"]) {
          const said = waiting.includes(locale) ? "waiting" : "live";
          expect(
            shown(await read(kind, id, locale), stage),
            `${kind}, ${locale}`
          ).toEqual(shown(values(locale, said, topic), stage));
        }
      }
      await stop();
    }

    const WAITING: [string, readonly string[]][] = [
      ["in one language", ["en"]],
      ["in both languages", ["en", "es"]],
    ];

    it.each(WAITING)(
      "stays as stored %s, and is published whole",
      async (_where, waiting) => {
        const documents = await written(waiting);
        const before = await waitingRows();
        // The shared values are the live ones, so each waiting language is one row.
        expect(before).toHaveLength(2 * PUBLISHED.length * waiting.length);

        await createMigration("field taken out");
        await migrate("field taken out");
        expect(await waitingRows()).toEqual(before);
        await migrate("field taken out");
        expect(await waitingRows()).toEqual(before);
        await expectPublishedWhole(documents, "field taken out", waiting);

        const left = await waitingRows();
        expect(left).toHaveLength(2 * waiting.length);
        await createMigration("field put back");
        await migrate("field put back");
        expect(await waitingRows()).toEqual(left);
        await expectPublishedWhole(documents, "field put back", waiting);
      },
      300_000
    );

    it.each<[string, (stage: Stage) => Promise<void>]>([
      ["nextly migrate at a terminal", migrateAtATerminal],
      ["nextly migrate in a process of its own", migrateInItsOwnProcess],
      ["nextly db:sync", sync],
      ["a production start that applies migrations", startApplyingMigrations],
    ])(
      "stays as stored through %s",
      async (_how, apply) => {
        const documents = await written(["en", "es"]);
        const before = await waitingRows();

        await createMigration("field taken out");
        await apply("field taken out");

        expect(asked).toEqual([]);
        expect(await waitingRows()).toEqual(before);
        await expectPublishedWhole(documents, "field taken out", ["en", "es"]);
      },
      4 * NEXTLY_RUN_TIMEOUT
    );
  }
);
