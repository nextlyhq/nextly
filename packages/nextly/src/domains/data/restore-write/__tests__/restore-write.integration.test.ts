/**
 * The restore write puts an entry back exactly as it was: its id, dates,
 * author, status, first-publication time, revision and changer, in every
 * language, read back unchanged; it refuses an invalid value naming the
 * entry and the field, writing nothing; and it stores a given version
 * history as given, recording no version of its own.
 *
 * Run on per-language storage, as every installation stores languages.
 *
 * @module domains/data/restore-write/__tests__/restore-write.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { seedPermissionsAndRolePresets } from "../../../../init/seed-permissions";
import { seedLiveAuthor } from "../../../releases/__tests__/helpers/live-author";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  number,
  text,
} from "../../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { CONTENT_EVENTS_TABLE } from "../../../../schemas/content-events/types";
import { VERSIONS_TABLE } from "../../../../schemas/versions/types";
import { collectionTableName } from "../../../collections/services/collection-utils";
import { prepareRestore, restoreEntry } from "../restore-entry";
import type { RestoredEntry, RestoreRun, RestoreWriteAnswer } from "../types";

perLanguageStorageSuite();

// Integration files share fixed system-table names, so this file keeps its
// own slugs.
const POSTS = "rw_posts";
// A collection made in the Schema Builder, as development makes one.
const PAGES = "rw_pages";
const SEO = "rw_seo";
const SITE = "rw_site";
// A Single whose only translated content is a field group.
const BANNER = "rw_banner";
const LANGUAGES = { locales: ["en", "de"], defaultLocale: "en" };

/** The run, for the site's first person: its super-admin. */
let run: RestoreRun | undefined;

/** The field hook phases the Single's `headline` ran, in order. */
const singleFieldHooks: string[] = [];
const recordFieldHook =
  (phase: string) =>
  ({ value }: { value: unknown }) => {
    singleFieldHooks.push(phase);
    return value;
  };

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
  run = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    localization: LANGUAGES,
    fieldGroups: [
      defineFieldGroup({
        slug: SEO,
        localized: true,
        fields: [text({ name: "metaTitle", localized: true })],
      }),
    ],
    singles: [
      defineSingle({
        slug: BANNER,
        localized: true,
        fields: [
          number({ name: "rank" }),
          fieldGroup({ name: "seo", component: SEO }),
        ],
      }),
      defineSingle({
        slug: SITE,
        localized: true,
        status: true,
        // One durable version kept per document, so an imported version per
        // language is only all there if the restore prunes none of them.
        versions: { drafts: true, maxPerDoc: 1 },
        fields: [
          text({
            name: "headline",
            localized: true,
            // Records each field hook phase a save of the Single runs.
            hooks: {
              beforeValidate: [recordFieldHook("beforeValidate")],
              beforeChange: [recordFieldHook("beforeChange")],
              afterChange: [recordFieldHook("afterChange")],
            },
          }),
          number({ name: "year", required: true }),
        ],
      }),
    ],
    collections: [
      defineCollection({
        slug: POSTS,
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({
            name: "title",
            localized: true,
            required: true,
            maxLength: 40,
          }),
          number({ name: "rank" }),
          fieldGroup({ name: "seo", component: SEO }),
          // A rule that answers by language: no one sets the German note.
          text({
            name: "note",
            localized: true,
            access: { create: ({ locale }) => locale !== "de" },
          }),
        ],
      }),
    ],
  });
  await seedPermissionsAndRolePresets();
  const person = await seedLiveAuthor(current);
  run = { runId: "run-1", person: { id: person, name: "Sara Malik" } };
  return current;
}

/** The run the booted site's restores belong to. */
function runOf(): RestoreRun {
  if (!run) throw new Error("boot first");
  return run;
}

/** `entry` written by the restore write in a transaction of its own. */
async function restore(
  t: TestNextly,
  entry: RestoredEntry
): Promise<RestoreWriteAnswer> {
  await prepareRestore([entry]);
  return t.adapter.transaction(tx => restoreEntry(tx, entry, runOf()));
}

/** The table a collection's entries are stored in. */
async function tableOf(t: TestNextly, slug: string): Promise<string> {
  const collection = await (
    t.getService("collectionService" as never) as unknown as {
      getCollection(slug: string, context: object): Promise<unknown>;
    }
  ).getCollection(slug, {});
  return collectionTableName(collection, slug);
}

const at = (iso: string) => new Date(iso);

/** An entry as a site in two languages held it. */
function postInTwoLanguages(id: string): RestoredEntry {
  return {
    kind: "collection",
    slug: POSTS,
    id,
    createdAt: at("2023-05-01T08:00:00.000Z"),
    updatedAt: at("2024-02-03T09:30:00.000Z"),
    createdBy: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
    status: "published",
    firstPublishedAt: at("2023-05-02T10:00:00.000Z"),
    revision: 9,
    changedAt: at("2024-02-03T09:30:00.000Z"),
    changedBy: {
      kind: "user",
      id: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
      principalKind: null,
    },
    values: { slug: "hello", rank: 3 },
    languages: {
      en: {
        values: { title: "Hello", seo: { metaTitle: "Hello SEO" } },
        status: "published",
        revision: 4,
        updatedAt: at("2024-01-10T12:00:00.000Z"),
        changedAt: at("2024-01-10T12:00:00.000Z"),
        changedBy: {
          kind: "user",
          id: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
          principalKind: null,
        },
      },
      de: {
        values: { title: "Hallo", seo: { metaTitle: "Hallo SEO" } },
        status: "draft",
        revision: 2,
        updatedAt: at("2024-01-11T13:00:00.000Z"),
        changedAt: at("2024-01-11T13:00:00.000Z"),
        changedBy: null,
      },
    },
    versions: [],
  };
}

/** A stored timestamp as the moment it holds, however the driver gave it. */
function moment(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value < 1e11 ? value * 1000 : value;
  return new Date(String(value)).getTime();
}

/**
 * A time as a column stores it, read as text: whole seconds or milliseconds
 * where SQLite keeps a number, and otherwise a wall time in UTC, which is how
 * every time with no zone is written, so one with no zone of its own is read
 * as UTC.
 */
function storedMoment(value: unknown): number {
  const text = String(value).trim();
  if (/^\d+$/.test(text)) return moment(Number(text));
  // PostgreSQL prints an offset in whole hours as `+05`, which a date parser
  // reads only as `+05:00`.
  const iso = text.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00");
  return new Date(/(Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : `${iso}Z`).getTime();
}

/** The Schema Builder collection, made as development makes one. */
async function makePages(t: TestNextly): Promise<void> {
  const handler = t.getService("collectionsHandler" as never) as unknown as {
    createCollection(
      data: Record<string, unknown>
    ): Promise<{ success: boolean }>;
  };
  vi.stubEnv("NODE_ENV", "development");
  try {
    const made = await handler.createCollection({
      name: PAGES,
      label: "Page",
      localized: true,
      fields: [
        { name: "heading", type: "text", localized: true },
        { name: "rank", type: "number" },
      ],
    });
    expect(made.success, JSON.stringify(made)).toBe(true);
  } finally {
    vi.unstubAllEnvs();
  }
}

/**
 * Each language row's change time, counter and changer, read as stored: the
 * translation table's own model does not declare them.
 */
async function languageColumns(
  t: TestNextly,
  dialect: TestDialect,
  table: string,
  id: string
): Promise<Record<string, Record<string, unknown>>> {
  const q = dialect === "mysql" ? "`" : '"';
  const name = (column: string) => `${q}${column}${q}`;
  // A time column is read as its stored text, so no driver reads a time with
  // no zone in the machine's own zone on the way back.
  const asText = (column: string) =>
    `CAST(${name(column)} AS ${dialect === "mysql" ? "CHAR" : "TEXT"}) AS ${name(column)}`;
  const rows = await t.adapter.executeQuery<Record<string, unknown>>(
    `SELECT ${[name("_locale"), asText("_updated_at"), name("_revision"), name("_changed_by_kind"), name("_changed_by_id"), asText("_changed_at")].join(", ")} FROM ${name(table)} WHERE ${name("_parent")} = '${id}'`
  );
  return Object.fromEntries(
    rows.map(row => [
      String(row._locale),
      {
        updatedAt: storedMoment(row._updated_at),
        revision: Number(row._revision),
        changedByKind: row._changed_by_kind ?? null,
        changedById: row._changed_by_id ?? null,
        changedAt:
          row._changed_at == null ? undefined : storedMoment(row._changed_at),
      },
    ])
  );
}

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  it("puts an entry back in two languages, every system value as given", async () => {
    const t = await boot(dialect);
    const id = "3f2e1d0c-9b8a-4c7d-8e6f-5a4b3c2d1e0f";
    const entry = postInTwoLanguages(id);

    expect(await restore(t, entry)).toEqual({ restored: true, id });

    const table = await tableOf(t, POSTS);
    const [row] = await t.adapter.select<Record<string, unknown>>(table, {
      where: { and: [{ column: "id", op: "=", value: id }] },
    });
    expect(row).toBeDefined();
    expect({
      createdAt: moment(row.created_at ?? row.createdAt),
      updatedAt: moment(row.updated_at ?? row.updatedAt),
      firstPublishedAt: moment(row.first_published_at ?? row.firstPublishedAt),
      changedAt: moment(row._changed_at ?? row._changedAt),
    }).toEqual({
      createdAt: entry.createdAt.getTime(),
      updatedAt: entry.updatedAt.getTime(),
      firstPublishedAt: entry.firstPublishedAt?.getTime(),
      changedAt: entry.changedAt?.getTime(),
    });
    expect({
      createdBy: row.created_by ?? row.createdBy,
      status: row.status,
      revision: Number(row._revision ?? row.Revision),
      changedByKind: row._changed_by_kind,
      changedById: row._changed_by_id,
    }).toEqual({
      createdBy: entry.createdBy,
      status: "published",
      revision: 9,
      changedByKind: "user",
      changedById: entry.changedBy?.id,
    });

    const languages = await t.adapter.select<Record<string, unknown>>(
      `${table}_locales`,
      { where: { and: [{ column: "_parent", op: "=", value: id }] } }
    );
    const byLocale = Object.fromEntries(
      languages.map(language => [String(language._locale), language])
    );
    expect(Object.keys(byLocale).sort()).toEqual(["de", "en"]);
    expect({
      en: byLocale.en.title,
      enStatus: byLocale.en._status,
      de: byLocale.de.title,
      deStatus: byLocale.de._status,
    }).toEqual({
      en: "Hello",
      enStatus: "published",
      de: "Hallo",
      deStatus: "draft",
    });

    // What each language row keeps beside its values, which its own model
    // does not declare, so a plain select does not return it.
    const kept = await languageColumns(t, dialect, `${table}_locales`, id);
    expect(kept).toEqual({
      de: {
        updatedAt: entry.languages.de.updatedAt.getTime(),
        revision: 2,
        changedByKind: null,
        changedById: null,
        changedAt: entry.languages.de.changedAt?.getTime(),
      },
      en: {
        updatedAt: entry.languages.en.updatedAt.getTime(),
        revision: 4,
        changedByKind: "user",
        changedById: entry.languages.en.changedBy?.id,
        changedAt: entry.languages.en.changedAt?.getTime(),
      },
    });

    for (const [locale, title] of [
      ["en", "Hello"],
      ["de", "Hallo"],
    ] as const) {
      expect(
        await t.nextly.findByID({ collection: POSTS, id, locale })
      ).toMatchObject({
        id,
        title,
        rank: 3,
        seo: { metaTitle: `${title} SEO` },
      });
    }

    const versions = await t.adapter.select<Record<string, unknown>>(
      VERSIONS_TABLE,
      { where: { and: [{ column: "entryId", op: "=", value: id }] } }
    );
    expect(versions).toEqual([]);
  });

  it("refuses a value the field refuses, naming the entry and the field, and writes nothing", async () => {
    const t = await boot(dialect);
    const id = "4a3b2c1d-0e9f-4a8b-9c7d-6e5f4a3b2c1d";
    const entry = postInTwoLanguages(id);
    const tooLong = "x".repeat(41);
    const invalid: RestoredEntry = {
      ...entry,
      languages: {
        ...entry.languages,
        de: { ...entry.languages.de, values: { title: tooLong } },
      },
    };

    const answer = await restore(t, invalid);

    expect(answer).toMatchObject({
      restored: false,
      entry: { kind: "collection", slug: POSTS, id },
      issues: [{ path: "title", locale: "de" }],
    });
    const table = await tableOf(t, POSTS);
    expect(
      await t.adapter.select(table, {
        where: { and: [{ column: "id", op: "=", value: id }] },
      })
    ).toEqual([]);
  });

  it("stores a given history of five versions as given, and records none of its own", async () => {
    const t = await boot(dialect);
    const id = "5b4c3d2e-1f0a-4b9c-8d7e-6f5a4b3c2d1e";
    const author = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    const history = [1, 2, 3, 4, 5].map(versionNo => ({
      versionNo,
      status: versionNo === 5 ? "published" : "draft",
      locale: versionNo % 2 === 0 ? "de" : "en",
      snapshot: { title: `v${versionNo}` },
      label: versionNo === 3 ? "Before the rewrite" : null,
      sourceVersionNo: versionNo === 4 ? 2 : null,
      // A selective restore's field sources, and the parts a version changed.
      fieldSources: versionNo === 4 ? { title: 2 } : null,
      changedParts: versionNo === 2 ? { locales: ["de"], shared: false } : null,
      createdBy: author,
      createdAt: at(`2023-0${versionNo}-01T10:00:00.000Z`),
      updatedAt: at(`2023-0${versionNo}-01T10:00:00.000Z`),
    }));

    expect(
      await restore(t, { ...postInTwoLanguages(id), versions: history })
    ).toEqual({ restored: true, id });

    const rows = await t.adapter.select<Record<string, unknown>>(
      VERSIONS_TABLE,
      { where: { and: [{ column: "entryId", op: "=", value: id }] } }
    );
    const read = rows
      .map(row => ({
        versionNo: Number(row.versionNo),
        status: row.status,
        locale: row.locale,
        snapshot:
          typeof row.snapshot === "string"
            ? JSON.parse(row.snapshot)
            : row.snapshot,
        label: row.label,
        sourceVersionNo:
          row.sourceVersionNo == null ? null : Number(row.sourceVersionNo),
        createdBy: row.createdBy,
        createdAt: moment(row.createdAt),
        importRunId: row.importRunId ?? null,
        fieldSources:
          typeof row.fieldSources === "string"
            ? JSON.parse(row.fieldSources)
            : (row.fieldSources ?? null),
        changedLocales:
          typeof row.changedLocales === "string"
            ? JSON.parse(row.changedLocales)
            : (row.changedLocales ?? null),
        sharedChanged:
          row.sharedChanged == null ? null : Boolean(row.sharedChanged),
      }))
      .sort((a, b) => a.versionNo - b.versionNo);
    expect(read).toEqual(
      history.map(version => ({
        versionNo: version.versionNo,
        status: version.status,
        locale: version.locale,
        snapshot: version.snapshot,
        label: version.label,
        sourceVersionNo: version.sourceVersionNo,
        createdBy: version.createdBy,
        createdAt: version.createdAt.getTime(),
        importRunId: null,
        fieldSources: version.fieldSources,
        changedLocales: version.changedParts?.locales ?? null,
        sharedChanged: version.changedParts?.shared ?? null,
      }))
    );
  });

  it("records one version in each language for an entry with no history, marked as imported by the run, for the person", async () => {
    const t = await boot(dialect);
    const id = "6c5d4e3f-2a1b-4c0d-9e8f-7a6b5c4d3e2f";
    const { versions: _none, ...withoutHistory } = postInTwoLanguages(id);

    expect(await restore(t, withoutHistory)).toEqual({ restored: true, id });

    const rows = await t.adapter.select<Record<string, unknown>>(
      VERSIONS_TABLE,
      { where: { and: [{ column: "entryId", op: "=", value: id }] } }
    );
    const read = rows
      .map(row => {
        const snapshot = (
          typeof row.snapshot === "string"
            ? JSON.parse(row.snapshot)
            : row.snapshot
        ) as { title?: unknown };
        return {
          locale: row.locale,
          title: snapshot.title,
          createdBy: row.createdBy,
          importRunId: row.importRunId,
        };
      })
      .sort((a, b) => String(a.locale).localeCompare(String(b.locale)));
    expect(read).toEqual([
      {
        locale: "de",
        title: "Hallo",
        createdBy: runOf().person.id,
        importRunId: "run-1",
      },
      {
        locale: "en",
        title: "Hello",
        createdBy: runOf().person.id,
        importRunId: "run-1",
      },
    ]);
  });

  it("puts back an entry of a collection made in the Schema Builder, in two languages, every system value as given", async () => {
    const t = await boot(dialect);
    await makePages(t);
    const id = "7d6e5f4a-3b2c-4d1e-8f0a-9b8c7d6e5f4a";
    const base = postInTwoLanguages(id);
    const entry: RestoredEntry = {
      ...base,
      slug: PAGES,
      status: null,
      firstPublishedAt: null,
      values: { title: "Hi", slug: "hi", rank: 7 },
      languages: {
        en: { ...base.languages.en, status: null, values: { heading: "Hi" } },
        de: {
          ...base.languages.de,
          status: null,
          values: { heading: "Servus" },
        },
      },
    };

    expect(await restore(t, entry)).toEqual({ restored: true, id });

    const table = await tableOf(t, PAGES);
    const [row] = await t.adapter.select<Record<string, unknown>>(table, {
      where: { and: [{ column: "id", op: "=", value: id }] },
    });
    expect({
      createdAt: moment(row.created_at ?? row.createdAt),
      updatedAt: moment(row.updated_at ?? row.updatedAt),
      createdBy: row.created_by ?? row.createdBy,
      revision: Number(row._revision),
      changedById: row._changed_by_id,
      changedAt: moment(row._changed_at),
      rank: Number(row.rank),
    }).toEqual({
      createdAt: entry.createdAt.getTime(),
      updatedAt: entry.updatedAt.getTime(),
      createdBy: entry.createdBy,
      revision: 9,
      changedById: entry.changedBy?.id,
      changedAt: entry.changedAt?.getTime(),
      rank: 7,
    });
    const kept = await languageColumns(t, dialect, `${table}_locales`, id);
    expect(Object.keys(kept).sort()).toEqual(["de", "en"]);
    expect(kept.de).toMatchObject({
      updatedAt: entry.languages.de.updatedAt.getTime(),
      revision: 2,
    });
    for (const [locale, heading] of [
      ["en", "Hi"],
      ["de", "Servus"],
    ] as const) {
      expect(
        await t.nextly.findByID({ collection: PAGES, id, locale })
      ).toMatchObject({ id, heading, rank: 7 });
    }
  });

  it("replaces the document a Single holds with the one restored, in two languages, every system value as given", async () => {
    const t = await boot(dialect);
    // A first read makes the Single's document, so the restore replaces one.
    const before = (await t.nextly.findSingle({ slug: SITE })) as {
      id?: unknown;
    };
    const id = "8e7f6a5b-4c3d-4e2f-9a1b-0c9d8e7f6a5b";
    expect(String(before.id)).not.toBe(id);
    const base = postInTwoLanguages(id);
    const { versions: _none, createdBy: _author, ...rest } = base;
    const single: RestoredEntry = {
      ...rest,
      kind: "single",
      slug: SITE,
      values: { title: "Site", slug: SITE, year: 2024 },
      languages: {
        en: { ...base.languages.en, values: { headline: "Welcome" } },
        de: { ...base.languages.de, values: { headline: "Willkommen" } },
      },
    };

    expect(await restore(t, single)).toEqual({ restored: true, id });

    const meta = (await (
      t.getService("singleRegistryService" as never) as unknown as {
        getSingleBySlug(slug: string): Promise<{ tableName: string } | null>;
      }
    ).getSingleBySlug(SITE)) as { tableName: string };
    const rows = await t.adapter.select<Record<string, unknown>>(
      meta.tableName,
      {}
    );
    expect(rows.map(row => row.id)).toEqual([id]);
    const [row] = rows;
    expect({
      createdAt: moment(row.created_at ?? row.createdAt),
      updatedAt: moment(row.updated_at ?? row.updatedAt),
      firstPublishedAt: moment(row.first_published_at ?? row.firstPublishedAt),
      status: row.status,
      revision: Number(row._revision),
    }).toEqual({
      createdAt: single.createdAt.getTime(),
      updatedAt: single.updatedAt.getTime(),
      firstPublishedAt: single.firstPublishedAt?.getTime(),
      status: "published",
      revision: 9,
    });
    const kept = await languageColumns(
      t,
      dialect,
      `${meta.tableName}_locales`,
      id
    );
    expect(kept).toMatchObject({
      en: { revision: 4, updatedAt: single.languages.en.updatedAt.getTime() },
      de: { revision: 2, updatedAt: single.languages.de.updatedAt.getTime() },
    });
    for (const [locale, headline] of [
      ["en", "Welcome"],
      ["de", "Willkommen"],
    ] as const) {
      expect(await t.nextly.findSingle({ slug: SITE, locale })).toMatchObject({
        id,
        headline,
        year: 2024,
      });
    }
    const versions = await t.adapter.select<Record<string, unknown>>(
      VERSIONS_TABLE,
      { where: { and: [{ column: "entryId", op: "=", value: id }] } }
    );
    expect(
      versions
        .map(version => ({ locale: version.locale, run: version.importRunId }))
        .sort((a, b) => String(a.locale).localeCompare(String(b.locale)))
    ).toEqual([
      { locale: "de", run: "run-1" },
      { locale: "en", run: "run-1" },
    ]);
  });

  it("refuses a caller without the restore write's key on both seams, writing nothing", async () => {
    const t = await boot(dialect);
    const id = "9f8a7b6c-5d4e-4f3a-8b2c-1d0e9f8a7b6c";
    const entry = postInTwoLanguages(id);
    await prepareRestore([entry, { kind: "single", slug: SITE }]);
    const forged = Symbol("nextly.restore-write") as never;
    const collections = (
      t.getService("collectionsHandler" as never) as unknown as {
        getEntryService(): {
          restoreEntryOnTx(...args: unknown[]): Promise<unknown>;
        };
      }
    ).getEntryService();
    const singles = t.getService("singleEntryService" as never) as unknown as {
      restoreSingleOnTx(...args: unknown[]): Promise<unknown>;
    };

    for (const call of [
      () =>
        t.adapter.transaction(tx =>
          collections.restoreEntryOnTx(tx, entry, runOf(), forged)
        ),
      () =>
        t.adapter.transaction(tx =>
          singles.restoreSingleOnTx(
            tx,
            { ...entry, kind: "single", slug: SITE },
            runOf(),
            forged
          )
        ),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    const table = await tableOf(t, POSTS);
    expect(
      await t.adapter.select(table, {
        where: { and: [{ column: "id", op: "=", value: id }] },
      })
    ).toEqual([]);
  });

  it("runs a create's hooks and records a create's events for an entry, and no version of its own", async () => {
    const t = await boot(dialect);
    const seen: Record<string, Record<string, unknown>[]> = {
      beforeCreate: [],
      afterCreate: [],
    };
    for (const phase of ["beforeCreate", "afterCreate"] as const) {
      t.hooks.register(phase, POSTS, context => {
        seen[phase].push({ ...(context.data as Record<string, unknown>) });
        return context.data;
      });
    }
    const id = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

    expect(await restore(t, postInTwoLanguages(id))).toEqual({
      restored: true,
      id,
    });

    expect(seen.beforeCreate).toHaveLength(1);
    expect(seen.beforeCreate[0]).toMatchObject({ title: "Hello", rank: 3 });
    expect(seen.afterCreate).toHaveLength(1);
    expect(seen.afterCreate[0]).toMatchObject({ id });
    const events = await t.adapter.select<{
      type: string;
      resourceId: unknown;
    }>("nextly_events");
    expect(
      events.filter(event => event.resourceId === id).map(event => event.type)
    ).toContain("entry.created");
    const history = await t.adapter.select<{
      kind: string;
      subjectId: unknown;
    }>(CONTENT_EVENTS_TABLE);
    expect(
      history.filter(event => event.subjectId === id).map(event => event.kind)
    ).toContain("created");
    // The history it came with was empty, and recording the create's events
    // captured none.
    expect(
      await t.adapter.select(VERSIONS_TABLE, {
        where: { and: [{ column: "entryId", op: "=", value: id }] },
      })
    ).toEqual([]);
  });

  it("runs a save's hooks and records a save's events for a Single", async () => {
    const t = await boot(dialect);
    const seen: Record<string, number> = { beforeUpdate: 0, afterUpdate: 0 };
    for (const phase of ["beforeUpdate", "afterUpdate"] as const) {
      t.hooks.register(phase, `single:${SITE}`, context => {
        seen[phase] += 1;
        return context.data;
      });
    }
    const id = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
    const base = postInTwoLanguages(id);
    const { createdBy: _author, ...rest } = base;

    expect(
      await restore(t, {
        ...rest,
        kind: "single",
        slug: SITE,
        values: { title: "Site", slug: SITE, year: 2024 },
        languages: {
          en: { ...base.languages.en, values: { headline: "Welcome" } },
          de: { ...base.languages.de, values: { headline: "Willkommen" } },
        },
      })
    ).toEqual({ restored: true, id });

    expect(seen).toEqual({ beforeUpdate: 1, afterUpdate: 1 });
    const events = await t.adapter.select<{
      type: string;
      resourceId: unknown;
    }>("nextly_events");
    expect(
      events.filter(event => event.resourceId === id).map(event => event.type)
    ).toContain("single.updated");
  });

  it("refuses an entry whose id or slug the collection already holds, naming it, and writes nothing", async () => {
    const t = await boot(dialect);
    const id = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f";
    expect(await restore(t, postInTwoLanguages(id))).toEqual({
      restored: true,
      id,
    });

    expect(await restore(t, postInTwoLanguages(id))).toMatchObject({
      restored: false,
      entry: { kind: "collection", slug: POSTS, id },
      issues: [{ path: "id", code: "DUPLICATE", locale: null }],
    });
    const other = "4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a";
    expect(await restore(t, postInTwoLanguages(other))).toMatchObject({
      restored: false,
      entry: { kind: "collection", slug: POSTS, id: other },
      issues: [{ path: "slug", code: "DUPLICATE", locale: null }],
    });
    const table = await tableOf(t, POSTS);
    expect(
      await t.adapter.select(table, {
        where: { and: [{ column: "id", op: "=", value: other }] },
      })
    ).toEqual([]);
  });

  it("refuses a slug a person's create would store changed, naming it, and writes nothing", async () => {
    const t = await boot(dialect);
    const id = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
    const entry = postInTwoLanguages(id);

    expect(
      await restore(t, {
        ...entry,
        values: { ...entry.values, slug: "Hello World!" },
      })
    ).toMatchObject({
      restored: false,
      issues: [{ path: "slug", code: "INVALID_FORMAT", locale: "en" }],
    });
    const table = await tableOf(t, POSTS);
    expect(
      await t.adapter.select(table, {
        where: { and: [{ column: "id", op: "=", value: id }] },
      })
    ).toEqual([]);
  });

  it("refuses an entry with no title, which a person's create would make up, naming it", async () => {
    const t = await boot(dialect);
    await makePages(t);
    const id = "6f7a8b9c-0d1e-4f2a-9b3c-4d5e6f7a8b9c";
    const base = postInTwoLanguages(id);

    expect(
      await restore(t, {
        ...base,
        slug: PAGES,
        status: null,
        firstPublishedAt: null,
        values: { slug: "no-title", rank: 1 },
        languages: {
          en: { ...base.languages.en, status: null, values: { heading: "Hi" } },
        },
      })
    ).toMatchObject({
      restored: false,
      issues: [{ path: "title", code: "REQUIRED", locale: "en" }],
    });
  });

  it("refuses a Single's given history where it holds those versions already, and keeps an earlier document's history under its own id", async () => {
    const t = await boot(dialect);
    const base = postInTwoLanguages("0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f");
    const { createdBy: _author, ...rest } = base;
    const history = [1, 2].map(versionNo => ({
      versionNo,
      status: "draft",
      locale: "en",
      snapshot: { headline: `v${versionNo}` },
      label: null,
      sourceVersionNo: null,
      createdBy: null,
      createdAt: at(`2023-0${versionNo}-01T10:00:00.000Z`),
      updatedAt: at(`2023-0${versionNo}-01T10:00:00.000Z`),
    }));
    const single = (id: string): RestoredEntry => ({
      ...rest,
      id,
      kind: "single",
      slug: SITE,
      values: { title: "Site", slug: SITE, year: 2024 },
      languages: {
        en: { ...base.languages.en, values: { headline: "Welcome" } },
      },
      versions: history,
    });
    const first = "0c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
    const second = "1d2e3f4a-5b6c-4d7e-9f8a-0b1c2d3e4f5a";
    const versionsOf = async (id: string) =>
      (
        await t.adapter.select<{ versionNo: unknown }>(VERSIONS_TABLE, {
          where: { and: [{ column: "entryId", op: "=", value: id }] },
        })
      )
        .map(row => Number(row.versionNo))
        .sort();

    expect(await restore(t, single(first))).toEqual({
      restored: true,
      id: first,
    });
    expect(await restore(t, single(first))).toMatchObject({
      restored: false,
      entry: { kind: "single", slug: SITE, id: first },
      issues: [
        { path: "versions.0", code: "DUPLICATE" },
        { path: "versions.1", code: "DUPLICATE" },
      ],
    });
    expect(await restore(t, single(second))).toEqual({
      restored: true,
      id: second,
    });
    expect(await versionsOf(first)).toEqual([1, 2]);
    expect(await versionsOf(second)).toEqual([1, 2]);
  });

  it("refuses a Single missing a required value, since it replaces the whole document", async () => {
    const t = await boot(dialect);
    const base = postInTwoLanguages("2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f");
    const { createdBy: _author, versions: _none, ...rest } = base;

    expect(
      await restore(t, {
        ...rest,
        kind: "single",
        slug: SITE,
        values: { title: "Site", slug: SITE },
        languages: {
          en: { ...base.languages.en, values: { headline: "Welcome" } },
        },
      })
    ).toMatchObject({
      restored: false,
      issues: [{ path: "year", code: "REQUIRED", locale: "en" }],
    });
  });

  it("hands a Single's save hooks the document it replaces as a save reads it", async () => {
    const t = await boot(dialect);
    const base = postInTwoLanguages("3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a");
    const { createdBy: _author, versions: _none, ...rest } = base;
    const single = (id: string, headline: string): RestoredEntry => ({
      ...rest,
      id,
      kind: "single",
      slug: SITE,
      values: { title: "Site", slug: SITE, year: 2024 },
      languages: { en: { ...base.languages.en, values: { headline } } },
    });
    expect(
      await restore(t, single("3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a", "First"))
    ).toMatchObject({ restored: true });
    const original: unknown[] = [];
    t.hooks.register("beforeUpdate", `single:${SITE}`, context => {
      original.push(context.originalData);
      return context.data;
    });

    expect(
      await restore(t, single("4e5f6a7b-8c9d-4e0f-9a1b-2c3d4e5f6a7b", "Second"))
    ).toMatchObject({ restored: true });
    expect(original).toEqual([
      expect.objectContaining({ headline: "First", year: 2024 }),
    ]);
  });

  it("refuses a given version whose source version is in no history", async () => {
    const t = await boot(dialect);
    const id = "5f6a7b8c-9d0e-4f1a-8b2c-3d4e5f6a7b8c";
    const version = (versionNo: number, sourceVersionNo: number | null) => ({
      versionNo,
      status: "draft",
      locale: "en",
      snapshot: { title: `v${versionNo}` },
      label: null,
      sourceVersionNo,
      createdBy: null,
      createdAt: at("2023-01-01T10:00:00.000Z"),
      updatedAt: at("2023-01-01T10:00:00.000Z"),
    });

    expect(
      await restore(t, {
        ...postInTwoLanguages(id),
        versions: [version(1, null), version(2, 9)],
      })
    ).toMatchObject({
      restored: false,
      issues: [{ path: "versions.1.sourceVersionNo", code: "NOT_FOUND" }],
    });
  });

  it("judges each language's field rules in that language", async () => {
    const t = await boot(dialect);
    const id = "6a7b8c9d-0e1f-4a2b-9c3d-4e5f6a7b8c9d";
    const entry = postInTwoLanguages(id);
    const withNotes = (german: Record<string, unknown>): RestoredEntry => ({
      ...entry,
      languages: {
        en: {
          ...entry.languages.en,
          values: { ...entry.languages.en.values, note: "open" },
        },
        de: {
          ...entry.languages.de,
          values: { ...entry.languages.de.values, ...german },
        },
      },
    });

    expect(await restore(t, withNotes({ note: "geheim" }))).toMatchObject({
      restored: false,
      issues: [{ path: "note", code: "FIELD_NOT_WRITABLE", locale: "de" }],
    });
    // The control: the same English note, with no German one, is written.
    expect(await restore(t, withNotes({}))).toEqual({ restored: true, id });
  });

  it("refuses a slug a before hook changes to one the collection holds, naming it", async () => {
    const t = await boot(dialect);
    expect(
      await restore(
        t,
        postInTwoLanguages("7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e")
      )
    ).toMatchObject({ restored: true });
    // The restored entry's own slug is free; the hook changes it to the taken one.
    t.hooks.register("beforeCreate", POSTS, context => ({
      ...(context.data as Record<string, unknown>),
      slug: "hello",
    }));
    const id = "8c9d0e1f-2a3b-4c4d-9e5f-6a7b8c9d0e1f";
    const entry = postInTwoLanguages(id);

    expect(
      await restore(t, { ...entry, values: { ...entry.values, slug: "free" } })
    ).toMatchObject({
      restored: false,
      issues: [{ path: "slug", code: "DUPLICATE", locale: null }],
    });
    const table = await tableOf(t, POSTS);
    expect(
      await t.adapter.select(table, {
        where: { and: [{ column: "id", op: "=", value: id }] },
      })
    ).toEqual([]);
  });

  it("runs a Single's field hooks and names the document it replaced in its event", async () => {
    const t = await boot(dialect);
    const base = postInTwoLanguages("9a0b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");
    const { createdBy: _author, versions: _none, ...rest } = base;
    const single = (id: string, headline: string): RestoredEntry => ({
      ...rest,
      id,
      kind: "single",
      slug: SITE,
      values: { title: "Site", slug: SITE, year: 2024 },
      languages: { en: { ...base.languages.en, values: { headline } } },
    });
    expect(
      await restore(t, single("9a0b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d", "First"))
    ).toMatchObject({ restored: true });
    singleFieldHooks.length = 0;
    const second = "0b1c2d3e-4f5a-4b6c-9d7e-8f9a0b1c2d3e";

    expect(await restore(t, single(second, "Second"))).toMatchObject({
      restored: true,
    });

    expect(singleFieldHooks).toEqual([
      "beforeValidate",
      "beforeChange",
      "afterChange",
    ]);
    const events = await t.adapter.select<{
      type: string;
      resourceId: unknown;
      payload: unknown;
    }>("nextly_events");
    const updated = events.find(
      event => event.resourceId === second && event.type === "single.updated"
    );
    // The replaced document's headline is in the event, beside the new one.
    expect(JSON.stringify(updated?.payload)).toContain("First");
    expect(JSON.stringify(updated?.payload)).toContain("Second");
  });

  it("puts back a Single whose only translated content is a field group, in two languages", async () => {
    const t = await boot(dialect);
    const base = postInTwoLanguages("1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f");
    const { createdBy: _author, versions: _none, ...rest } = base;
    const id = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";

    expect(
      await restore(t, {
        ...rest,
        kind: "single",
        slug: BANNER,
        status: null,
        firstPublishedAt: null,
        values: { title: "Banner", slug: BANNER, rank: 1 },
        languages: {
          en: {
            ...base.languages.en,
            status: null,
            values: { seo: { metaTitle: "Hello" } },
          },
          de: {
            ...base.languages.de,
            status: null,
            values: { seo: { metaTitle: "Hallo" } },
          },
        },
      })
    ).toEqual({ restored: true, id });

    for (const [locale, metaTitle] of [
      ["en", "Hello"],
      ["de", "Hallo"],
    ] as const) {
      expect(await t.nextly.findSingle({ slug: BANNER, locale })).toMatchObject(
        { id, rank: 1, seo: { metaTitle } }
      );
    }
  });
});
