/**
 * `nextly migrate` and `nextly db:sync`, run as commands over a site an earlier release left with
 * repeaters and groups translated as a whole, and no migration files: every value stays readable,
 * in every language. After every command here that ends well, every collection, Single and field
 * group is read in every language (`run`): a command that leaves one unreadable has not ended well.
 *
 * Each such field holds its whole value per language, in the translations table alone, and its mark
 * is what a read finds it by. What tells a right update from the plausible broken ones:
 * - one that takes the mark off a field it does not move leaves every read failing;
 * - one that keeps the mark only where a field holds no text loses those with text, whose column is
 *   missing on the main table here too;
 * - one that says nothing leaves nobody knowing that the field was not brought up to date;
 * - one that counts such a field as work asks for a backup at every run, and ends a deploy with
 *   nobody to answer.
 *
 * The site is made through the Schema Builder's own entry points and its content put where an
 * earlier release stored it: a collection, a Single and a field group placed in the collection,
 * which has such fields in tables of its own; a collection that is not translated; and one without
 * such a field, which no run may touch.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { createAdapter } from "../../../database/factory";
import { shutdownServices } from "../../../di/register";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { dispatchComponents } from "../../../dispatcher/handlers/component-dispatcher";
import { dispatchSingles } from "../../../dispatcher/handlers/single-dispatcher";
import { resolveVersionsConfig } from "../../../domains/versions/resolve-config";
import { workingDraftKey } from "../../../domains/versions/working-draft-key";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { VERSIONS_TABLE } from "../../../schemas/versions/types";
import { _resetEnvCache } from "../../../shared/lib/env";
import { parsedValue } from "../../../shared/lib/json-column-value";
import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../__tests__/helpers/run-nextly";

// As every installation runs now, each command's own process included (`storage-layout`).
perLanguageStorageSuite();

const LOCALIZATION = { locales: ["en", "es"], defaultLocale: "en" };
const DB = { migrationsDir: "./migrations", uiSchemaFile: "./ui-schema.json" };
const SECRET = "test-secret-must-be-at-least-32-characters-long!!";
const LOCALES = ["en", "es"] as const;
type Locale = (typeof LOCALES)[number];

interface Field {
  name: string;
  type: string;
  localized?: boolean;
  fields?: Field[];
  component?: string;
}

/** A repeater or group translated as a whole, as an earlier release's Schema Builder marked it. */
const whole = (
  type: "repeater" | "group",
  name: string,
  ...fields: Field[]
): Field => ({ name, type, localized: true, fields });
const field = (name: string, type: string): Field => ({ name, type });

const ENTITIES = {
  shows: [
    field("heading", "text"),
    whole("repeater", "nums", field("rank", "number")),
    whole("repeater", "days", field("held", "date")),
    whole("group", "flags", field("open", "checkbox")),
    // Text that is not translated is no text a language keeps of its own.
    whole("group", "codes", {
      ...field("code", "text"),
      localized: false,
    }),
    whole("repeater", "faq", field("ask", "text"), field("place", "number")),
    { name: "hero", type: "component", component: "badge" },
  ],
  home: [
    field("heading", "text"),
    whole("repeater", "nums", field("rank", "number")),
    whole("group", "card", field("line", "text"), field("place", "number")),
  ],
  badge: [
    field("line", "text"),
    whole("repeater", "cells", field("size", "number")),
    whole("repeater", "notes", field("line", "text"), field("place", "number")),
  ],
  solo: [
    field("heading", "text"),
    whole("repeater", "nums", field("rank", "number")),
  ],
} satisfies Record<string, Field[]>;

type Values = Record<string, unknown>;
type Stored = Record<keyof typeof ENTITIES, Record<Locale, Values>>;
/** What each language held of each field, as an earlier release stored it, all of it different. */
const DIFFERENT: Stored = {
  shows: {
    en: {
      nums: [{ id: "r1", rank: 11 }],
      days: [{ id: "d1", held: "2026-01-01T00:00:00.000Z" }],
      flags: { open: true },
      codes: { code: "A-en" },
      faq: [{ id: "q1", ask: "ask en", place: 21 }],
    },
    es: {
      nums: [
        { id: "r1", rank: 12 },
        { id: "r2", rank: 13 },
      ],
      days: [{ id: "d1", held: "2026-02-02T00:00:00.000Z" }],
      flags: { open: false },
      codes: { code: "A-es" },
      faq: [{ id: "q1", ask: "ask es", place: 22 }],
    },
  },
  home: {
    en: {
      nums: [{ id: "r1", rank: 31 }],
      card: { line: "card en", place: 41 },
    },
    es: {
      nums: [{ id: "r1", rank: 32 }],
      card: { line: "card es", place: 42 },
    },
  },
  badge: {
    en: {
      cells: [{ id: "c1", size: 51 }],
      notes: [{ id: "n1", line: "note en", place: 61 }],
    },
    es: {
      cells: [{ id: "c1", size: 52 }],
      notes: [{ id: "n1", line: "note es", place: 62 }],
    },
  },
  // Not translated: one value, which every language reads.
  solo: {
    en: { nums: [{ id: "r1", rank: 71 }] },
    es: { nums: [{ id: "r1", rank: 71 }] },
  },
};
/** The same with nothing but translated text different: what the update could bring to one value. */
const EQUAL: Stored = {
  shows: {
    en: DIFFERENT.shows.en,
    es: {
      ...DIFFERENT.shows.en,
      faq: [{ id: "q1", ask: "ask es", place: 21 }],
    },
  },
  home: {
    en: DIFFERENT.home.en,
    es: { ...DIFFERENT.home.en, card: { line: "card es", place: 41 } },
  },
  badge: {
    en: DIFFERENT.badge.en,
    es: {
      ...DIFFERENT.badge.en,
      notes: [{ id: "n1", line: "note es", place: 61 }],
    },
  },
  solo: DIFFERENT.solo,
};
/** A collection as this release makes one: nothing of it is translated as a whole. */
const SOUND: Field[] = [
  field("heading", "text"),
  {
    ...whole("repeater", "nums", field("rank", "number")),
    localized: undefined,
  },
  {
    ...whole("repeater", "faq", field("ask", "text"), field("place", "number")),
    localized: undefined,
  },
];
const SOUND_VALUES: Record<Locale, Values> = {
  en: {
    nums: [{ id: "r1", rank: 81 }],
    faq: [{ id: "q1", ask: "sound en", place: 91 }],
  },
  es: {
    nums: [{ id: "r1", rank: 81 }],
    faq: [{ id: "q1", ask: "sound es", place: 91 }],
  },
};
const SITES: [string, Stored][] = [
  ["the languages differ", DIFFERENT],
  ["the languages differ in text alone", EQUAL],
];

/** How a command ended, and all it printed, on one line. */
interface Ran {
  status: number | null;
  said: string;
}

/** A value as a read and a stored row can both be compared by it: a date by its day. */
function plain(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(parsedValue(value) ?? null),
    (_key, inner: unknown) =>
      typeof inner === "string" && /^\d{4}-\d\d-\d\dT/.test(inner)
        ? inner.slice(0, 10)
        : inner
  ) as unknown;
}

describe.each(getConfiguredTestDialects())(
  "an update over repeaters and groups translated as a whole (%s)",
  (dialect: TestDialect) => {
    let dir: string;
    let url: string;
    let drop: () => Promise<void>;
    let t: TestNextly | undefined;
    let ids: Record<"shows" | "solo" | "sound", string>;
    /** Each entity's main table and the registry holding its definition. */
    let stored: Record<
      keyof typeof ENTITIES,
      { table: string; registry: string }
    >;

    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
    const adapterFor = () =>
      createAdapter({ type: dialect, url } as Parameters<
        typeof createAdapter
      >[0]) as Promise<DrizzleAdapter>;
    async function query<T>(statement: string): Promise<T[]> {
      const adapter = await adapterFor();
      try {
        return await adapter.executeQuery<T>(statement);
      } finally {
        await adapter.disconnect();
      }
    }
    async function boot(collections?: unknown[]): Promise<TestNextly> {
      t = await createTestNextly({
        adapter: (await adapterFor()) as never,
        basePath: dir,
        localization: LOCALIZATION,
        db: DB,
        ...(collections && { collections }),
      } as never);
      return t;
    }
    async function shut(): Promise<void> {
      await t?.destroy();
      t = undefined;
      await shutdownServices();
    }
    /** One command, with nobody at the terminal, in `mode` or the one it is run in. */
    async function command(args: string[], mode?: string): Promise<Ran> {
      const ran = await runNextly(args, dir, {
        DB_DIALECT: dialect,
        DATABASE_URL: url,
        NEXTLY_SECRET: SECRET,
        // As a build runs it, where the command is told its mode.
        NODE_ENV: args.includes("--mode")
          ? undefined
          : (mode ?? (args[0] === "db:sync" ? "development" : "production")),
        NEXT_PUBLIC_APP_URL: "http://localhost:3000",
        NO_COLOR: "1",
      });
      return {
        status: ran.status,
        said: `${ran.stdout}${ran.stderr}`.replace(/\s+/g, " "),
      };
    }
    /**
     * One command as `command` runs it. Where it ends well, everything is read in every
     * language afterwards.
     */
    async function run(...args: string[]): Promise<Ran> {
      const ran = await command(args);
      const { said } = ran;
      if (ran.status === 0) {
        const unread = await reads().then(
          () => undefined,
          (error: unknown) => String(error)
        );
        expect(
          unread,
          `after nextly ${args.join(" ")}: ${said}`
        ).toBeUndefined();
      }
      return ran;
    }

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "nextly-container-values-"));
      mkdirSync(join(dir, "migrations"));
      if (dialect === "sqlite") {
        url = `file:${join(dir, "app.db")}`;
        drop = async () => undefined;
      } else {
        const scratch = await createScratchDatabase(dialect, "nextly_cv");
        url = scratch.url;
        drop = scratch.drop;
      }
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      vi.stubEnv("NODE_ENV", "development");
      _resetEnvCache();
    }, 180_000);

    afterEach(async () => {
      await shut();
      vi.unstubAllEnvs();
      _resetEnvCache();
      await drop();
      await rm(dir, { recursive: true, force: true, maxRetries: 10 });
    }, 180_000);

    /**
     * Takes out what the Schema Builder wrote beside the database, its definition file and its
     * migrations: such a site has neither, and with the file every command refuses its marks
     * before it looks at the database.
     */
    async function forgetFiles(): Promise<void> {
      await rm(join(dir, "ui-schema.json"), { force: true });
      await rm(join(dir, "migrations"), { recursive: true, force: true });
      mkdirSync(join(dir, "migrations"));
      await query(
        `DELETE FROM ${q("nextly_schema_events")} WHERE ${q("filename")} IS NOT NULL`
      );
    }

    /**
     * The site as an earlier release left it: never having had migration files, or `withFiles`,
     * with those the Schema Builder wrote.
     */
    async function site(values: Stored, withFiles = false): Promise<void> {
      const app = await boot();
      await dispatchComponents(
        "createComponent",
        {},
        {
          slug: "badge",
          label: "Badge",
          localized: true,
          fields: ENTITIES.badge,
        }
      );
      await dispatchCollections(
        {} as Parameters<typeof dispatchCollections>[0],
        "createCollection",
        {},
        {
          name: "shows",
          label: "Shows",
          localized: true,
          fields: ENTITIES.shows,
        }
      );
      await dispatchCollections(
        {} as Parameters<typeof dispatchCollections>[0],
        "createCollection",
        {},
        { name: "solo", label: "Solo", fields: ENTITIES.solo }
      );
      await dispatchCollections(
        {} as Parameters<typeof dispatchCollections>[0],
        "createCollection",
        {},
        { name: "sound", label: "Sound", localized: true, fields: SOUND }
      );
      await dispatchSingles(
        "createSingle",
        {},
        { slug: "home", label: "Home", localized: true, fields: ENTITIES.home }
      );
      const create = async (
        collection: string,
        data: Values
      ): Promise<string> => {
        const created = await app.nextly.create({
          collection,
          locale: "en",
          overrideAccess: true,
          data: { title: "Show", slug: collection, heading: "en", ...data },
        } as never);
        return (created as unknown as { item: { id: string } }).item.id;
      };
      ids = {
        shows: await create("shows", { hero: { line: "line en" } }),
        solo: await create("solo", {}),
        sound: await create("sound", SOUND_VALUES.en),
      };
      for (const [collection, data] of [
        ["shows", { hero: { line: "line es" } }],
        ["sound", SOUND_VALUES.es],
      ] as const) {
        await app.nextly.update({
          collection,
          id: ids[collection],
          locale: "es",
          overrideAccess: true,
          data: { heading: "es", ...data, _overwrite: true },
        } as never);
      }
      for (const locale of LOCALES) {
        await app.nextly.updateSingle({
          slug: "home",
          locale,
          overrideAccess: true,
          data: { heading: locale, _overwrite: true },
        } as never);
      }
      const adapter = app.adapter as unknown as DrizzleAdapter;
      const tables = await adapter.listTables();
      const named = (pattern: RegExp) => {
        const found = tables.find(table => pattern.test(table));
        if (found === undefined) throw new Error(`no table is ${pattern}`);
        return found;
      };
      stored = {
        shows: { table: "dc_shows", registry: "dynamic_collections" },
        home: { table: "single_home", registry: "dynamic_singles" },
        badge: {
          table: named(/^(?:comp|fg)_badge$/),
          registry: named(/^dynamic_(?:components|field_groups)$/),
        },
        solo: { table: "dc_solo", registry: "dynamic_collections" },
      };
      for (const entity of Object.keys(values) as (keyof Stored)[]) {
        for (const locale of LOCALES) {
          await adapter.update(
            `${stored[entity].table}_locales`,
            Object.fromEntries(
              Object.entries(values[entity][locale]).map(([name, value]) => [
                name,
                JSON.stringify(value),
              ])
            ),
            { and: [{ column: "_locale", op: "=", value: locale }] }
          );
        }
      }
      await shut();
      writeFileSync(
        join(dir, "nextly.config.ts"),
        `export default ${JSON.stringify({ localization: LOCALIZATION, db: DB })};\n`
      );
      if (!withFiles) await forgetFiles();
    }

    /** Every field of every entity as `locale` reads them. */
    async function read(app: TestNextly, locale: Locale) {
      const entry = async (collection: keyof typeof ids) =>
        (await app.nextly.findByID({
          collection,
          id: ids[collection],
          locale,
          depth: 1,
          overrideAccess: true,
        } as never)) as unknown as Values;
      const of = (fields: Values, from: Values): Values =>
        Object.fromEntries(
          Object.keys(fields).map(name => [name, plain(from[name])])
        );
      const show = await entry("shows");
      const home = (await app.nextly.findSingle({
        slug: "home",
        locale,
        overrideAccess: true,
      } as never)) as unknown as Values;
      return {
        shows: of(DIFFERENT.shows.en, show),
        home: of(DIFFERENT.home.en, home),
        badge: of(DIFFERENT.badge.en, show.hero as Values),
        solo: of(DIFFERENT.solo.en, await entry("solo")),
        sound: of(SOUND_VALUES.en, await entry("sound")),
      };
    }

    /** Every language's read of a site started over what stands now. */
    async function reads() {
      const app = await boot();
      try {
        return { en: await read(app, "en"), es: await read(app, "es") };
      } finally {
        await shut();
      }
    }

    /** A start of the site as a server makes it, in `mode`, its migrations included. */
    async function start(mode: "production" | "development"): Promise<void> {
      const { getNextly, shutdownNextly, startSettled } = await import(
        "../../../init"
      );
      const { sanitizeConfig } = await import("../../../shared/types/config");
      vi.stubEnv("NODE_ENV", mode);
      vi.stubEnv("NEXTLY_SECRET", SECRET);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      _resetEnvCache();
      vi.spyOn(process, "cwd").mockReturnValue(dir);
      try {
        await getNextly({
          config: sanitizeConfig({
            localization: LOCALIZATION,
            db: { ...DB, runMigrationsOnBoot: true },
          } as never),
        } as never);
        await startSettled();
      } finally {
        await shutdownNextly();
        await shutdownServices();
        vi.restoreAllMocks();
        vi.stubEnv("NODE_ENV", "development");
        _resetEnvCache();
      }
    }

    /** Every row the site stores of its content, its pending changes and its definitions. */
    async function storedNow(): Promise<Record<string, string[]>> {
      const rows: Record<string, string[]> = {};
      for (const table of [
        ...Object.values(stored).flatMap(({ table: main }) => [
          main,
          `${main}_locales`,
        ]),
        "dc_sound",
        "dc_sound_locales",
        "nextly_versions",
        "nextly_i18n_archive",
      ]) {
        rows[table] = (await query(`SELECT * FROM ${q(table)}`))
          .map(row => JSON.stringify(row))
          .sort();
      }
      for (const registry of new Set(
        Object.values(stored).map(each => each.registry)
      )) {
        rows[registry] = (
          await query<{ slug: string; fields: unknown }>(
            `SELECT ${q("slug")} AS ${q("slug")}, ${q("fields")} AS ${q("fields")} FROM ${q(registry)}`
          )
        )
          .map(row => JSON.stringify([row.slug, parsedValue(row.fields)]))
          .sort();
      }
      return rows;
    }

    /** What every language reads of a site holding `values`, before the update and after it. */
    const asBefore = (values: Stored) =>
      Object.fromEntries(
        LOCALES.map(locale => [
          locale,
          Object.fromEntries(
            Object.entries({ ...values, sound: SOUND_VALUES }).map(
              ([entity, of]) => [entity, plain(of[locale])]
            )
          ),
        ])
      );

    /** Each field the run must name as left as it was, once, and no other. */
    function expectNamed(
      said: string,
      stays: "stays" | "would stay" = "stays"
    ): void {
      const names = (
        [
          ["shows", "collection"],
          ["home", "single"],
          ["badge", "field group"],
          ["solo", "collection"],
        ] as const
      ).flatMap(([slug, kind]) =>
        Object.keys(DIFFERENT[slug].en).map(
          name =>
            `${kind} "${slug}": field "${name}" ${stays} translated as a whole`
        )
      );
      expect(
        [
          ...said.matchAll(
            /(?:collection|single|field group) "\w+": field "\w+" (?:stays|would stay) translated as a whole/g
          ),
        ]
          .map(([line]) => line)
          .sort(),
        said
      ).toEqual(names.sort());
    }

    const COMMANDS: string[][] = [
      ["migrate", "--backup-confirmed"],
      ["migrate"],
      ["migrate", "--mode", "production"],
      ["db:sync", "--backup-confirmed"],
      ["db:sync"],
    ];
    it.each(
      SITES.flatMap(([what, values]) =>
        COMMANDS.filter(
          command => values === DIFFERENT || command.length === 1
        ).map(command => [command.join(" "), what, values, command] as const)
      )
    )(
      "leaves every field as it was, read in every language, through nextly %s run twice, where %s",
      async (_name, _what, values, args) => {
        await site(values);
        const before = await storedNow();
        for (const time of ["first", "second"]) {
          const ran = await run(...args);

          expect(ran.status, `${time}: ${ran.said}`).toBe(0);
          expect(await reads(), `${time}: ${ran.said}`).toEqual(
            asBefore(values)
          );
          expect(await storedNow(), `${time}: ${ran.said}`).toEqual(before);
          expectNamed(ran.said);
          // Nothing was brought to one structure, and no value is missing a column.
          expect(ran.said, time).not.toContain("keep one structure");
          expect(ran.said, time).not.toContain("has no column");
        }
      },
      NEXTLY_RUN_TIMEOUT * 4
    );

    // A pending change of an entry holds such a field as its language's own, and one stored before
    // drafts were kept by part holds it under no language. Broken by counting the first at every
    // run: each `nextly migrate` then asks for a backup, and ends where nobody can answer.
    it.each(["migrate", "db:sync"])(
      "keeps pending changes that hold such a field, and has nothing left to do, through nextly %s",
      async name => {
        await site(DIFFERENT);
        await boot();
        await dispatchCollections(
          {} as Parameters<typeof dispatchCollections>[0],
          "createCollection",
          {},
          {
            name: "plans",
            label: "Plans",
            localized: true,
            status: true,
            versions: true,
            fields: ENTITIES.solo,
          }
        );
        await shut();
        // Changes kept beside what is published, as a review workflow turns them on.
        await query(
          `UPDATE ${q("dynamic_collections")} SET ${q("versions")} = '${JSON.stringify(resolveVersionsConfig({ drafts: true }))}' WHERE ${q("slug")} = 'plans'`
        );
        const app = await boot();
        const held = (rank: number) => [{ id: "r1", rank }];
        const made = async (slug: string) => {
          const created = await app.nextly.create({
            collection: "plans",
            locale: "en",
            overrideAccess: true,
            data: {
              title: slug,
              slug,
              heading: "en",
              nums: held(1),
              status: "published",
            },
          } as never);
          return (created as unknown as { item: { id: string } }).item.id;
        };
        // One with a language's change, one with a whole document's, under no language.
        const spanish = await made("spanish");
        await app.nextly.update({
          collection: "plans",
          id: spanish,
          locale: "es",
          overrideAccess: true,
          data: {
            heading: "es",
            nums: held(2),
            status: "published",
            _overwrite: true,
          },
        } as never);
        await app.nextly.update({
          collection: "plans",
          id: spanish,
          locale: "es",
          overrideAccess: true,
          data: { nums: held(3), _overwrite: true },
        } as never);
        const undivided = await made("undivided");
        const ref = {
          scopeKind: "collection" as const,
          scopeSlug: "plans",
          entryId: undivided,
        };
        await (app.adapter as unknown as DrizzleAdapter).insert(
          VERSIONS_TABLE,
          {
            id: randomUUID(),
            ...ref,
            versionNo: null,
            status: "draft",
            isAutosave: false,
            snapshot: JSON.stringify({ heading: "waiting", nums: held(4) }),
            label: null,
            locale: null,
            draftKey: workingDraftKey(ref, null),
            sourceVersionNo: null,
            createdBy: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          { returning: [] }
        );
        const ofPlans = async (locale: Locale, id: string, draft: boolean) => {
          const plan = (await t!.nextly.findByID({
            collection: "plans",
            id,
            locale,
            draft,
            overrideAccess: true,
          } as never)) as unknown as { nums: unknown };
          return plain(plan.nums);
        };
        await shut();
        await forgetFiles();

        // The whole document's change is split once, which is work the run does as it always has.
        const first = await run(name, "--backup-confirmed");
        expect(first.status, first.said).toBe(0);
        const between = await storedNow();
        const second = await run(name);
        expect(second.status, second.said).toBe(0);
        expect(second.said).not.toContain("split pending changes");
        expect(await storedNow()).toEqual(between);

        await boot();
        expect(await ofPlans("es", spanish, false)).toEqual(held(2));
        expect(await ofPlans("es", spanish, true)).toEqual(held(3));
        expect(await ofPlans("en", undivided, false)).toEqual(held(1));
        expect(await ofPlans("en", undivided, true)).toEqual(held(4));
        for (const [id, locale] of [
          [spanish, "es"],
          [undivided, "en"],
        ] as const) {
          await t!.nextly.update({
            collection: "plans",
            id,
            locale,
            overrideAccess: true,
            data: { status: "published", _overwrite: true },
          } as never);
        }
        expect(await ofPlans("es", spanish, false)).toEqual(held(3));
        expect(await ofPlans("en", spanish, false)).toEqual(held(1));
        expect(await ofPlans("en", undivided, false)).toEqual(held(4));
      },
      NEXTLY_RUN_TIMEOUT * 4
    );

    it(
      "leaves the mark and the values where the Schema Builder refuses a save after the update",
      async () => {
        await site(DIFFERENT);
        expect((await run("migrate")).status).toBe(0);
        const before = await storedNow();
        await boot();
        const saves: [string, () => Promise<unknown>][] = [
          [
            "collection",
            () =>
              dispatchCollections(
                {} as Parameters<typeof dispatchCollections>[0],
                "applySchemaChanges",
                { collectionName: "shows" },
                { fields: ENTITIES.shows, confirmed: true, schemaVersion: 1 }
              ),
          ],
          [
            "single",
            () =>
              dispatchSingles(
                "applySingleSchemaChanges",
                { slug: "home" },
                { fields: ENTITIES.home, confirmed: true, schemaVersion: 1 }
              ),
          ],
          [
            "field group",
            () =>
              dispatchComponents(
                "applyComponentSchemaChanges",
                { slug: "badge" },
                { fields: ENTITIES.badge, confirmed: true, schemaVersion: 1 }
              ),
          ],
        ];
        for (const [kind, save] of saves) {
          await expect(save(), kind).rejects.toThrow();
        }
        await shut();

        expect(await storedNow()).toEqual(before);
        expect(await reads()).toEqual(asBefore(DIFFERENT));
      },
      NEXTLY_RUN_TIMEOUT * 2
    );

    // Where an earlier update already took the marks off, this one changes nothing for the worse.
    it.each(["migrate", "db:sync"])(
      "moves and deletes nothing of a site an earlier update left without the marks, through nextly %s",
      async name => {
        await site(DIFFERENT);
        for (const [slug, { registry }] of Object.entries(stored)) {
          const fields = ENTITIES[slug as keyof typeof ENTITIES].map(
            ({ localized: _mark, ...rest }: Field) => rest
          );
          await query(
            `UPDATE ${q(registry)} SET ${q("fields")} = '${JSON.stringify(fields)}' WHERE ${q("slug")} = '${slug}'`
          );
        }
        const values = async () => {
          const now = await storedNow();
          return Object.fromEntries(
            Object.entries(now).filter(
              ([table]) =>
                table.endsWith("_locales") || table === "nextly_i18n_archive"
            )
          );
        };
        const before = await values();

        const ran = await command([name]);

        // `db:sync` gives the main table its columns, and then refuses the text that differs.
        expect(ran.status, ran.said).toBe(name === "migrate" ? 0 : 1);
        if (name === "db:sync") {
          expect(ran.said).toContain("These documents' languages differ");
        }
        expect(ran.said).not.toContain("stays translated");
        expect(await values()).toEqual(before);
      },
      NEXTLY_RUN_TIMEOUT * 2
    );

    it(
      "says in a dry run which fields it would leave as they are, and changes nothing",
      async () => {
        await site(DIFFERENT);
        const before = await storedNow();

        const preview = await run("migrate", "--dry-run");

        expect(preview.status, preview.said).toBe(0);
        expectNamed(preview.said, "would stay");
        expect(preview.said).not.toContain("taken off its repeaters");
        expect(await storedNow()).toEqual(before);
      },
      NEXTLY_RUN_TIMEOUT * 2
    );

    it.each(["production", "development"] as const)(
      "is left alone by a %s start, every language read as before",
      async mode => {
        await site(DIFFERENT);
        await start(mode);
        expect(await reads()).toEqual(asBefore(DIFFERENT));
      },
      NEXTLY_RUN_TIMEOUT * 2
    );

    // What the site's other states come to, each through the whole command.
    /** The stored definition of a collection, and one put in its place. */
    async function definition(slug: string): Promise<Field[]> {
      const [row] = await query<{ fields: unknown }>(
        `SELECT ${q("fields")} AS ${q("fields")} FROM ${q("dynamic_collections")} WHERE ${q("slug")} = '${slug}'`
      );
      return parsedValue(row?.fields) as Field[];
    }
    async function define(
      slug: string,
      change: (field: Field) => Field
    ): Promise<void> {
      const fields = (await definition(slug)).map(change);
      await query(
        `UPDATE ${q("dynamic_collections")} SET ${q("fields")} = '${JSON.stringify(fields)}' WHERE ${q("slug")} = '${slug}'`
      );
    }
    /** `name` marked as translated as a whole, every other field as it is. */
    const marked =
      (...names: string[]) =>
      (each: Field): Field =>
        names.includes(each.name) ? { ...each, localized: true } : each;
    /** Puts each language's whole value of `name` where an earlier release kept it, and only there. */
    async function keepWhole(
      table: string,
      name: string,
      values: Record<Locale, unknown>
    ): Promise<void> {
      await query(`UPDATE ${q(table)} SET ${q(name)} = NULL`);
      for (const locale of LOCALES) {
        await query(
          `UPDATE ${q(`${table}_locales`)} SET ${q(name)} = '${JSON.stringify(values[locale])}' WHERE ${q("_locale")} = '${locale}'`
        );
      }
    }
    const rowsOf = async (...tables: string[]) =>
      Promise.all(
        tables.map(async table =>
          (await query(`SELECT * FROM ${q(table)}`))
            .map(row => JSON.stringify(row))
            .sort()
        )
      );
    /** Fields of one collection's only entry, as every language reads them. */
    async function readsOf(collection: string, ...names: string[]) {
      const app = await boot();
      try {
        const read: Partial<Record<Locale, Values>> = {};
        for (const locale of LOCALES) {
          const found = (await app.nextly.find({
            collection,
            locale,
            depth: 1,
            overrideAccess: true,
          } as never)) as unknown as { items: Values[] };
          expect(found.items).toHaveLength(1);
          read[locale] = Object.fromEntries(
            names.map(name => [name, plain(found.items[0]?.[name])])
          );
        }
        return read;
      } finally {
        await shut();
      }
    }

    // One definition with a field that stays, one brought to one structure, and a placed field
    // group whose mark comes off. Broken by judging the definition whole: then either the first is
    // lost with the others' marks, or the others are never brought up to date.
    it(
      "keeps one field and converts another of the same definition, and says each of its own",
      async () => {
        await site(DIFFERENT);
        const app = await boot();
        await dispatchCollections(
          {} as Parameters<typeof dispatchCollections>[0],
          "createCollection",
          {},
          {
            name: "mixed",
            label: "Mixed",
            localized: true,
            fields: [
              field("heading", "text"),
              whole("repeater", "nums", field("rank", "number")),
              {
                ...whole(
                  "repeater",
                  "tour",
                  field("town", "text"),
                  field("seats", "number")
                ),
                localized: undefined,
              },
              { name: "hero", type: "component", component: "badge" },
            ],
          }
        );
        const created = (await app.nextly.create({
          collection: "mixed",
          locale: "en",
          overrideAccess: true,
          data: {
            title: "Mixed",
            slug: "mixed",
            heading: "en",
            hero: { line: "line en" },
          },
        } as never)) as unknown as { item: { id: string } };
        await app.nextly.update({
          collection: "mixed",
          id: created.item.id,
          locale: "es",
          overrideAccess: true,
          data: {
            heading: "es",
            hero: { line: "line es" },
            _overwrite: true,
          },
        } as never);
        await shut();
        await forgetFiles();
        const held = {
          en: {
            nums: [{ id: "r1", rank: 1 }],
            tour: [{ id: "t1", town: "town en", seats: 5 }],
          },
          es: {
            nums: [{ id: "r1", rank: 2 }],
            tour: [{ id: "t1", town: "town es", seats: 5 }],
          },
        };
        await keepWhole("dc_mixed", "tour", {
          en: held.en.tour,
          es: held.es.tour,
        });
        for (const locale of LOCALES) {
          await query(
            `UPDATE ${q("dc_mixed_locales")} SET ${q("nums")} = '${JSON.stringify(held[locale].nums)}' WHERE ${q("_locale")} = '${locale}'`
          );
        }
        // A placed field group's values are in its own tables, so its mark changes no read.
        const line = async () => {
          const read = await readsOf("mixed", "hero");
          return LOCALES.map(
            locale => (read[locale]?.hero as Values | undefined)?.line
          );
        };
        expect(await line()).toEqual(["line en", "line es"]);
        await define("mixed", marked("hero"));
        expect(await line()).toEqual(["line en", "line es"]);

        const preview = await run("migrate", "--dry-run");
        expect(preview.status, preview.said).toBe(0);
        expect(preview.said).toContain(
          `definition "mixed" (dynamic_collections): \`localized\` taken off its repeaters, groups and field groups other than "nums"`
        );
        expect(preview.said).toContain(
          `collection "mixed": field "nums" would stay translated as a whole`
        );
        expect(preview.said).not.toContain(`field "tour" would stay`);

        const ran = await run("migrate", "--backup-confirmed");
        expect(ran.status, ran.said).toBe(0);
        expect(ran.said).toContain(
          `collection "mixed": field "nums" stays translated as a whole`
        );
        expect(ran.said).not.toContain(`field "tour" stays`);
        const settled = async () => {
          expect(await readsOf("mixed", "nums", "tour")).toEqual(held);
          expect(await line()).toEqual(["line en", "line es"]);
          expect(
            (await definition("mixed"))
              .filter(each => each.localized === true)
              .map(each => each.name)
          ).toEqual(["nums"]);
        };
        await settled();
        const [main] = await query<{ tour: unknown }>(
          `SELECT ${q("tour")} AS ${q("tour")} FROM ${q("dc_mixed")}`
        );
        // One structure on the main table, without any language's text.
        expect(parsedValue(main?.tour)).toEqual([{ id: "t1", seats: 5 }]);

        const before = await rowsOf("dc_mixed", "dc_mixed_locales");
        for (const args of [["migrate"], ["db:sync"]]) {
          const again = await run(...args);
          expect(again.status, again.said).toBe(0);
          expect(await rowsOf("dc_mixed", "dc_mixed_locales")).toEqual(before);
        }
        await start("development");
        expect(await rowsOf("dc_mixed", "dc_mixed_locales")).toEqual(before);
        await settled();
      },
      NEXTLY_RUN_TIMEOUT * 5
    );

    // The mark is what a read finds the field by in a collection that is not translated too: the
    // values are in its translations table alone. So it stays there as everywhere else.
    it(
      "reads a field of a collection that is not translated by its mark alone",
      async () => {
        await site(DIFFERENT);
        const kept = {
          en: { nums: DIFFERENT.solo.en.nums },
          es: { nums: DIFFERENT.solo.es.nums },
        };
        for (const time of ["first", "second"]) {
          const ran = await run("migrate");
          expect(ran.status, `${time}: ${ran.said}`).toBe(0);
          expect(await readsOf("solo", "nums"), time).toEqual(kept);
        }

        await define("solo", ({ localized: _mark, ...rest }) => rest);
        await expect(readsOf("solo", "nums")).rejects.toThrow();
        const ran = await command(["migrate"]);
        expect(ran.status, ran.said).toBe(0);
        await expect(readsOf("solo", "nums")).rejects.toThrow();
      },
      NEXTLY_RUN_TIMEOUT * 4
    );

    // A marked field whose column the main table has too: nothing says which of the two is current,
    // so the run and a start refuse it as they always have, before this step is reached.
    it(
      "changes nothing where the main table has a marked field's column too, which the run and a start refuse",
      async () => {
        await site(DIFFERENT);
        await keepWhole("dc_sound", "faq", {
          en: [{ id: "q1", ask: "both en", place: 1 }],
          es: [{ id: "q1", ask: "both es", place: 2 }],
        });
        await define("sound", marked("faq"));
        const before = await rowsOf("dc_sound", "dc_sound_locales");

        const refused = await command(["migrate", "--backup-confirmed"]);

        expect(refused.status, refused.said).toBe(1);
        expect(refused.said).toContain(
          `The translatable values of the collection "sound" (faq) are both on the main table and in its translations table`
        );
        await expect(start("production")).rejects.toMatchObject({
          code: "NEXTLY_PER_LANGUAGE_STORAGE_MIXED",
        });
        expect(await rowsOf("dc_sound", "dc_sound_locales")).toEqual(before);
        expect(
          (await definition("sound")).filter(each => each.localized)
        ).toEqual([expect.objectContaining({ name: "faq" })]);
      },
      NEXTLY_RUN_TIMEOUT * 2
    );

    /** `nextly migrate` with its backup confirmed, and the consent its files ask for. */
    async function confirmedRun(): Promise<Ran> {
      const args = ["migrate", "--backup-confirmed"];
      const asked = await command(args);
      const consent = /--accept-data-loss=[^\s`]+/.exec(asked.said)?.[0];
      return consent ? command([...args, consent]) : asked;
    }

    /** Takes every mark out of the definition file, as its refusal says, and writes the migration. */
    async function unmarkAndMigrate(): Promise<void> {
      const file = join(dir, "ui-schema.json");
      const unmarked = JSON.parse(readFileSync(file, "utf8"), (_key, each) => {
        if (each?.type !== "repeater" && each?.type !== "group") return each;
        const { localized: _mark, ...rest } = each as Field;
        return rest;
      }) as unknown;
      writeFileSync(file, JSON.stringify(unmarked, null, 2));
      const create = ["migrate:create", "--name", "whole", "--non-interactive"];
      // A field without text gives up its other languages in the migration, which asks for consent.
      const asked = await command(create);
      const consent = /--accept-data-loss=[^\s`]+/.exec(asked.said)?.[0];
      const made = consent ? await command([...create, consent]) : asked;
      expect(made.status, made.said).toBe(0);
    }

    /** Every table with its rows, as the database stands. */
    async function everyRow(): Promise<Record<string, string[]>> {
      const adapter = await adapterFor();
      try {
        const rows: Record<string, string[]> = {};
        for (const table of (await adapter.listTables()).sort()) {
          rows[table] = (
            await adapter.executeQuery(`SELECT * FROM ${q(table)}`)
          )
            .map(row => JSON.stringify(row))
            .sort();
        }
        return rows;
      } finally {
        await adapter.disconnect();
      }
    }
    /**
     * A collection of an earlier layout still, its text on the main table: what the run moves before
     * it brings any repeater to one structure, so that step's own count waits for it.
     */
    async function withValuesStillToMove(): Promise<void> {
      const typed = dialect === "mysql" ? "varchar(255)" : "text";
      await query(`DROP TABLE ${q("dc_sound_locales")}`);
      await query(
        `ALTER TABLE ${q("dc_sound")} ADD COLUMN ${q("heading")} ${typed}`
      );
    }

    // With migration files the run gives the main table its columns itself, and every read follows
    // them from then on: so languages that differ are refused, and a backup asked about, before the
    // first file, for a collection, a Single and a field group alike. Broken by judging them only
    // once the columns are there, when every language already reads them as empty.
    it.each([
      ["nothing else to move", false],
      ["values of another collection still to move", true],
    ] as const)(
      "refuses languages that differ before the first migration file, with %s",
      async (_what, waiting) => {
        await site(DIFFERENT, true);
        await unmarkAndMigrate();
        if (waiting) await withValuesStillToMove();
        const before = await everyRow();
        for (const args of [
          ["migrate"],
          ["migrate", "--backup-confirmed"],
          ["migrate"],
        ]) {
          const ran = await command(args);

          expect(ran.status, ran.said).toBe(1);
          expect(ran.said).toContain("MIGRATE_LOCALIZATION_UNRESOLVED");
          for (const named of [
            `the collection "shows", field "faq"`,
            `the single "home", field "card"`,
            `the component "badge", field "notes"`,
          ]) {
            expect(ran.said).toContain(named);
          }
          expect(ran.said).toContain("Keep the earlier release live");
          expect(ran.said).toContain("Nothing was changed.");
          expect(await everyRow(), args.join(" ")).toEqual(before);
        }
        // A start refuses the layout of an earlier release whatever else it holds.
        if (!waiting) expect(await reads()).toEqual(asBefore(DIFFERENT));

        const preview = await command(["migrate", "--dry-run"]);
        expect(preview.said).toContain("a real run would refuse");
        expect(preview.said).toContain(`the collection "shows", field "faq"`);
        expect(await everyRow()).toEqual(before);
      },
      NEXTLY_RUN_TIMEOUT * 6
    );

    it.each([
      ["migrate", "the languages differ in text alone", EQUAL],
      ["db:sync", "the languages differ", DIFFERENT],
      ["db:sync", "the languages differ in text alone", EQUAL],
    ] as const)(
      "asks for a backup before nextly %s changes a site with migration files, where %s",
      async (name, _what, values) => {
        await site(values, true);
        await unmarkAndMigrate();
        const before = await everyRow();

        const ran = await command([name]);

        expect(ran.status, ran.said).toBe(1);
        expect(ran.said).toContain("DATA_STEPS_BACKUP_NOT_CONFIRMED");
        expect(ran.said).toContain("Nothing was changed.");
        expect(await everyRow()).toEqual(before);
        expect(await reads()).toEqual(asBefore(values));

        // A sync applies no migration file, so the fields are still without a column after it.
        if (name === "db:sync") {
          const confirmed = await run(name, "--backup-confirmed");
          expect(confirmed.status, confirmed.said).toBe(0);
          expectNamed(confirmed.said);
          expect(await reads(), confirmed.said).toEqual(asBefore(values));
        }
      },
      NEXTLY_RUN_TIMEOUT * 4
    );

    // A site of an earlier release, whose own core tables lack columns this release reads: the first
    // steps can't be counted before the run brings them, which says nothing of the repeaters.
    it(
      "asks for the backup before the first migration file where earlier steps can't be counted yet",
      async () => {
        await site(EQUAL, true);
        await unmarkAndMigrate();
        await query(
          `ALTER TABLE ${q("dynamic_collections")} DROP COLUMN ${q("workflow")}`
        );
        const before = await everyRow();

        const ran = await command(["migrate"]);

        expect(ran.status, ran.said).toBe(1);
        expect(ran.said).toContain("DATA_STEPS_BACKUP_NOT_CONFIRMED");
        expect(ran.said).toContain("Nothing was changed.");
        expect(await everyRow()).toEqual(before);
      },
      NEXTLY_RUN_TIMEOUT * 3
    );

    // Nothing of such a site is translated as a whole, so nothing may be asked or refused.
    it(
      "takes an ordinary migration of a healthy site without a question",
      async () => {
        await site(EQUAL, true);
        await unmarkAndMigrate();
        // Everything brought up to date once, then a migration with nothing of these fields in it.
        expect((await confirmedRun()).status).toBe(0);
        const settled = await reads();
        expect(settled.en.shows.faq).toEqual(EQUAL.shows.en.faq);
        expect(settled.es.shows.faq).toEqual(EQUAL.shows.es.faq);
        const made = await command([
          "migrate:create",
          "--blank",
          "--name",
          "later",
        ]);
        expect(made.status, made.said).toBe(0);

        const ran = await run("migrate");

        expect(ran.status, ran.said).toBe(0);
        expect(ran.said).not.toContain("backup");
        expect(ran.said).not.toContain("stays translated");
        expect(await reads()).toEqual(settled);
      },
      NEXTLY_RUN_TIMEOUT * 5
    );

    // Baselining records the site as it stands; nothing it writes may take the field from a read.
    it(
      "keeps every value and every read through migrate, migrate:baseline and migrate",
      async () => {
        await site(DIFFERENT);
        const before = await storedNow();
        for (const args of [
          ["migrate", "--backup-confirmed"],
          ["migrate:baseline"],
          ["migrate", "--backup-confirmed"],
        ]) {
          const ran = await run(...args);
          expect(await storedNow(), `${args[0]}: ${ran.said}`).toEqual(before);
          expect(await reads(), `${args[0]}: ${ran.said}`).toEqual(
            asBefore(DIFFERENT)
          );
        }
      },
      NEXTLY_RUN_TIMEOUT * 4
    );

    /** A collection declared in code, its stored definition still marked as it once was. */
    async function declaredInCode(spanish = 2): Promise<void> {
      const declared = {
        slug: "talks",
        localized: true,
        fields: [
          field("heading", "text"),
          {
            name: "faq",
            type: "repeater",
            fields: [field("ask", "text"), field("place", "number")],
          },
        ],
      };
      const app = await boot([declared]);
      const created = (await app.nextly.create({
        collection: "talks",
        locale: "en",
        overrideAccess: true,
        data: { title: "Talk", slug: "talk", heading: "en" },
      } as never)) as unknown as { item: { id: string } };
      await app.nextly.update({
        collection: "talks",
        id: created.item.id,
        locale: "es",
        overrideAccess: true,
        data: { heading: "es", _overwrite: true },
      } as never);
      await shut();
      await keepWhole("dc_talks", "faq", {
        en: [{ id: "q1", ask: "ask en", place: 1 }],
        es: [{ id: "q1", ask: "ask es", place: spanish }],
      });
      await define("talks", marked("faq"));
      writeFileSync(
        join(dir, "nextly.config.ts"),
        `export default ${JSON.stringify({ localization: LOCALIZATION, db: DB, collections: [declared] })};\n`
      );
    }

    // A site declared in code reads its own configuration, where the mark is refused and so gone:
    // keeping it on the stored row would end the run well with the field read as empty.
    it.each(["development", "production"])(
      "still refuses a collection declared in code whose languages differ, in %s",
      async mode => {
        await declaredInCode();
        const before = await rowsOf("dc_talks", "dc_talks_locales");

        const ran = await command(["migrate", "--backup-confirmed"], mode);

        expect(ran.status, ran.said).toBe(1);
        expect(ran.said).toContain("MIGRATE_LOCALIZATION_UNRESOLVED");
        expect(ran.said).toContain(`the collection "talks", field "faq"`);
        expect(ran.said).not.toContain("stays translated");
        expect(await rowsOf("dc_talks", "dc_talks_locales")).toEqual(before);
      },
      NEXTLY_RUN_TIMEOUT * 2
    );

    // Without the column either, a sync would add it, and every language would read it as empty.
    it(
      "refuses a collection declared in code before nextly db:sync adds the column",
      async () => {
        await declaredInCode();
        await query(`ALTER TABLE ${q("dc_talks")} DROP COLUMN ${q("faq")}`);
        const before = await everyRow();

        const ran = await command(["db:sync", "--backup-confirmed"]);

        expect(ran.status, ran.said).toBe(1);
        expect(ran.said).toContain("MIGRATE_LOCALIZATION_UNRESOLVED");
        expect(ran.said).toContain(`the collection "talks", field "faq"`);
        expect(await everyRow()).toEqual(before);
      },
      NEXTLY_RUN_TIMEOUT * 2
    );

    // Without the column either, the field is not read as before: the configuration has no mark to
    // find it by. The dry run of `nextly db:sync` asks this before the sync adds it. Broken by
    // judging such a collection by its stored row, which still has the mark.
    it(
      "does not say in a dry run that a field declared in code would be read as before",
      async () => {
        await declaredInCode(1);
        await query(`ALTER TABLE ${q("dc_talks")} DROP COLUMN ${q("faq")}`);

        const preview = await command(["db:sync", "--dry-run"]);

        // The step was reached: it lists the mark it would take off the stored definition.
        expect(preview.said).toContain(
          `definition "talks" (dynamic_collections): \`localized\` taken off its repeaters`
        );
        expect(preview.said).not.toContain("translated as a whole, as it was");
      },
      NEXTLY_RUN_TIMEOUT * 2
    );
  }
);
