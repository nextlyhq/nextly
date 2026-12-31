/**
 * The restore write puts an entry back exactly as it was: its id, dates,
 * author, status, first-publication time, revision and changer, in every
 * language, read back unchanged; it refuses an invalid value naming the
 * entry and the field, writing nothing; it stores a given version history as
 * given, recording no version of its own; it writes over an entry the target
 * holds, keeping its versions; and it runs no hook of any kind.
 *
 * Run on per-language storage, as every installation stores languages.
 *
 * @module domains/data/restore-write/__tests__/restore-write.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { keptSnapshot } from "../../../../__tests__/helpers/kept-snapshot";
import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { container } from "../../../../di/container";
import { seedPermissionsAndRolePresets } from "../../../../init/seed-permissions";
import { seedLiveAuthor } from "../../../releases/__tests__/helpers/live-author";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  number,
  repeater,
  text,
} from "../../../../config";
import {
  seedBuilderCollection,
  seedBuilderSingle,
} from "../../../../plugins/__tests__/seed-builder-entity";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type {
  CacheRevalidator,
  RevalidationIntent,
} from "../../../../revalidation/types";
import { CONTENT_EVENTS_TABLE } from "../../../../schemas/content-events/types";
import { HELD_WRITES_TABLE } from "../../../../schemas/held-writes/table-name";
import { registerFieldFunctions } from "../../../../shared/lib/field-level-registry";
import { VERSIONS_TABLE } from "../../../../schemas/versions/types";
import { collectionTableName } from "../../../collections/services/collection-utils";
import { heldExpiries } from "../../held-effects/held-writes";
import { prepareRestore, restoreEntry } from "../restore-entry";
import type { RestoredEntry, RestoreRun, RestoreWriteAnswer } from "../types";

perLanguageStorageSuite();

/** What each early stop of scheduled releases was handed, in order. */
const { releaseStops } = vi.hoisted(() => ({
  releaseStops: [] as unknown[],
}));
// Passed through to the real stop; recorded, so a case can read which
// documents a restore handed it once the restore committed.
vi.mock("../../../releases/early-stop", async importOriginal => {
  const original =
    await importOriginal<typeof import("../../../releases/early-stop")>();
  return {
    ...original,
    stopReleasesHolding: async (
      target: Parameters<typeof original.stopReleasesHolding>[0]
    ) => {
      releaseStops.push(target);
      await original.stopReleasesHolding(target);
    },
  };
});

// Integration files share fixed system-table names, so this file keeps its
// own slugs.
const POSTS = "rw_posts";
// A collection made in the Schema Builder, as development makes one.
const PAGES = "rw_pages";
const SEO = "rw_seo";
// A field group that keeps nothing per language.
const BADGE = "rw_badge";
const SITE = "rw_site";
// A Single whose only translated content is a field group.
const BANNER = "rw_banner";
// A collection and a Single with a lifecycle, which keep no working drafts.
const NOTES = "rw_notes";
const NOTICE = "rw_notice";
// Collections made in the Schema Builder, linked many-to-many through a
// table of their own.
const TOPICS = "rw_topics";
const STORIES = "rw_stories";
// A Single made in the Schema Builder, linked to them the same way.
const BOARD = "rw_board";
// A collection whose list of steps names its rows by a number of its own.
const STEPS = "rw_steps";
/** A repeater whose rows the system names, each by an id of its own. */
const LINES = "rw_lines";
/** The same on a Single. */
const STRIP = "rw_strip";
const LANGUAGES = { locales: ["en", "de"], defaultLocale: "en" };

/** The run, for the site's first person: its super-admin. */
let run: RestoreRun | undefined;

/** The field hook phases the Single's `headline` ran, in order. */
const singleFieldHooks: string[] = [];
/** The field hook phases a post's `rank` ran, in order. */
const postFieldHooks: string[] = [];
/** The collection hook phases a post's own config declares that ran. */
const postHooks: string[] = [];
const recordFieldHook =
  (phases: string[], phase: string) =>
  ({ value }: { value: unknown }) => {
    phases.push(phase);
    return value;
  };
/** Each field hook phase, recorded into `phases`. */
const fieldHooksInto = (phases: string[]) => ({
  beforeValidate: [recordFieldHook(phases, "beforeValidate")],
  beforeChange: [recordFieldHook(phases, "beforeChange")],
  afterChange: [recordFieldHook(phases, "afterChange")],
});

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
  run = undefined;
  singleFieldHooks.length = 0;
  postFieldHooks.length = 0;
  postHooks.length = 0;
  releaseStops.length = 0;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    localization: LANGUAGES,
    fieldGroups: [
      defineFieldGroup({
        slug: BADGE,
        fields: [text({ name: "label", localized: false })],
      }),
      defineFieldGroup({
        slug: SEO,
        localized: true,
        // Shared by every language, beside the translated title.
        fields: [
          text({ name: "metaTitle", localized: true }),
          number({ name: "weight" }),
          // Set by no one, and filled in when an instance is made without it.
          text({ name: "secret", access: { create: () => false } }),
          number({ name: "priority", defaultValue: 5 }),
          // Set when an instance is made, and never changed by an update.
          number({ name: "fixed", access: { update: () => false } }),
          // The same, kept per language.
          text({
            name: "pinned",
            localized: true,
            access: { update: () => false },
          }),
        ],
      }),
    ],
    singles: [
      defineSingle({
        slug: NOTICE,
        status: true,
        fields: [text({ name: "message" })],
      }),
      defineSingle({
        slug: STRIP,
        status: true,
        fields: [
          text({ name: "title" }),
          repeater({ name: "lines", fields: [text({ name: "caption" })] }),
        ],
      }),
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
            hooks: fieldHooksInto(singleFieldHooks),
          }),
          number({ name: "year", required: true }),
          // Set when the Single is first saved, and never changed by an update.
          text({
            name: "motto",
            localized: true,
            access: { update: () => false },
          }),
          // A field group held inline in a group.
          group({
            name: "feature",
            fields: [fieldGroup({ name: "card", component: SEO })],
          }),
          // A group holding a value no update may change.
          group({
            name: "contact",
            fields: [
              text({ name: "phone" }),
              number({ name: "code", access: { update: () => false } }),
            ],
          }),
        ],
      }),
    ],
    collections: [
      defineCollection({
        slug: NOTES,
        status: true,
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: LINES,
        status: true,
        fields: [
          text({ name: "title" }),
          repeater({ name: "lines", fields: [text({ name: "caption" })] }),
        ],
      }),
      defineCollection({
        slug: STEPS,
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title", localized: true, required: true }),
          // Its rows' structure is one for every language, their captions
          // each language's own, and each row is named by its own `id`.
          repeater({
            name: "steps",
            fields: [number({ name: "id" }), text({ name: "caption" })],
          }),
        ],
      }),
      defineCollection({
        slug: POSTS,
        localized: true,
        status: true,
        versions: { drafts: true },
        // Hooks the collection's own config declares, recorded as they run.
        hooks: {
          beforeChange: [
            ({ data }: { data?: unknown }) => {
              postHooks.push("beforeChange");
              return data;
            },
          ],
          afterChange: [
            ({ data }: { data?: unknown }) => {
              postHooks.push("afterChange");
              return data;
            },
          ],
        },
        fields: [
          text({
            name: "title",
            localized: true,
            required: true,
            maxLength: 40,
          }),
          // Records each field hook phase a save of a post runs.
          number({ name: "rank", hooks: fieldHooksInto(postFieldHooks) }),
          // A field whose column is named apart from it (`reading_time`).
          number({ name: "readingTime" }),
          fieldGroup({ name: "seo", component: SEO }),
          fieldGroup({ name: "links", component: SEO, repeatable: true }),
          fieldGroup({ name: "badge", component: BADGE }),
          // Set when an entry is made, and never changed by an update.
          number({ name: "batch", access: { update: () => false } }),
          // A list whose rows each hold a value no update may change.
          repeater({
            name: "items",
            fields: [
              number({ name: "size" }),
              number({ name: "locked", access: { update: () => false } }),
            ],
          }),
          // A translated value no update may change.
          text({
            name: "tag",
            localized: true,
            access: { update: () => false },
          }),
          // A field group held inline in a group, judged by its own rules.
          group({
            name: "promo",
            fields: [fieldGroup({ name: "card", component: SEO })],
          }),
          // A group whose own rule refuses an update that leaves it empty.
          group({
            name: "box",
            access: {
              update: ({ data }) => data?.box !== null,
            },
            fields: [text({ name: "label" })],
          }),
          // A group whose own rule lets an update only clear it.
          group({
            name: "frame",
            access: {
              update: ({ data }) => data?.frame === null,
            },
            fields: [text({ name: "label" })],
          }),
          // A group holding a value no update may change beside one any may.
          group({
            name: "settings",
            fields: [
              number({ name: "open" }),
              number({ name: "locked", access: { update: () => false } }),
            ],
          }),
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

/** Records every cache intent flushed to it. */
class RecordingRevalidator implements CacheRevalidator {
  readonly flushed: RevalidationIntent[] = [];
  flush(intents: RevalidationIntent[]): void {
    this.flushed.push(...intents);
  }
  get tags(): string[] {
    return this.flushed.flatMap(intent => intent.tags);
  }
}

/** The run the booted site's restores belong to. */
function runOf(): RestoreRun {
  if (!run) throw new Error("boot first");
  return run;
}

/** `entry` written by the restore write in a transaction of its own. */
async function restore(
  t: TestNextly,
  entry: RestoredEntry,
  asRun: RestoreRun = runOf()
): Promise<RestoreWriteAnswer> {
  await prepareRestore([entry]);
  return t.adapter.transaction(tx => restoreEntry(tx, entry, asRun));
}

/** The webhook event types recorded for document `id`. */
async function outboxTypesOf(t: TestNextly, id: string): Promise<string[]> {
  return (
    await t.adapter.select<{ type: string; resourceId: unknown }>(
      "nextly_events"
    )
  )
    .filter(event => event.resourceId === id)
    .map(event => event.type);
}

/** How run `runId` holds document `id`: the action of each of its rows. */
async function heldActionsOf(
  t: TestNextly,
  id: string,
  runId = runOf().runId
): Promise<string[]> {
  return (
    await t.adapter.select<{
      entryId: unknown;
      runId: unknown;
      action: string;
    }>(HELD_WRITES_TABLE)
  )
    .filter(row => row.entryId === id && row.runId === runId)
    .map(row => row.action);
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
    values: { slug: "hello", rank: 3, readingTime: 4 },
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

/** A stored row's system values, however the driver named and typed them. */
function systemValuesOf(row: Record<string, unknown>): Record<string, unknown> {
  return {
    createdAt: moment(row.created_at ?? row.createdAt),
    updatedAt: moment(row.updated_at ?? row.updatedAt),
    firstPublishedAt: moment(row.first_published_at ?? row.firstPublishedAt),
    changedAt: moment(row._changed_at ?? row._changedAt),
    createdBy: row.created_by ?? row.createdBy,
    status: row.status,
    revision: Number(row._revision),
    changedByKind: row._changed_by_kind,
    changedById: row._changed_by_id,
  };
}

/** The system values {@link systemValuesOf} reads back for `entry`. */
function systemValuesGiven(entry: RestoredEntry): Record<string, unknown> {
  return {
    createdAt: entry.createdAt.getTime(),
    updatedAt: entry.updatedAt.getTime(),
    firstPublishedAt: entry.firstPublishedAt?.getTime(),
    changedAt: entry.changedAt?.getTime(),
    createdBy: entry.createdBy,
    status: entry.status,
    revision: entry.revision,
    changedByKind: entry.changedBy?.kind,
    changedById: entry.changedBy?.id,
  };
}

/** What each language's row of `entry` keeps beside its values, as given. */
function languageColumnsGiven(
  entry: RestoredEntry
): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(entry.languages).map(([locale, language]) => [
      locale,
      {
        updatedAt: language.updatedAt.getTime(),
        revision: language.revision,
        changedByKind: language.changedBy?.kind ?? null,
        changedById: language.changedBy?.id ?? null,
        changedAt: language.changedAt?.getTime(),
      },
    ])
  );
}

/** An entry's own row, read as stored. */
async function postRowOf(
  t: TestNextly,
  id: string
): Promise<Record<string, unknown> | undefined> {
  const [row] = await t.adapter.select<Record<string, unknown>>(
    await tableOf(t, POSTS),
    { where: { and: [{ column: "id", op: "=", value: id }] } }
  );
  return row;
}

/** A version row's snapshot, however the driver gave its JSON. */
function snapshotOf(row: Record<string, unknown>): Record<string, unknown> {
  return (
    typeof row.snapshot === "string" ? JSON.parse(row.snapshot) : row.snapshot
  ) as Record<string, unknown>;
}

/**
 * The snapshot a language's working draft is based on: the version its base
 * pin names; null where it has none.
 */
async function draftBaseOf(
  t: TestNextly,
  id: string,
  locale: string
): Promise<Record<string, unknown> | null> {
  const pins = await t.adapter.select<Record<string, unknown>>(
    "nextly_version_pins",
    { where: { and: [{ column: "entryId", op: "=", value: id }] } }
  );
  const pin = pins.find(
    row =>
      row.holder === "shared-publish-base" && row.slot === `pending:${locale}`
  );
  if (!pin) return null;
  const version = (await versionRowsOf(t, id)).find(
    row => Number(row.versionNo) === Number(pin.versionNo)
  );
  return version ? snapshotOf(version) : null;
}

/** The rows a translation table keeps for one parent in one language. */
function translationRows(
  t: TestNextly,
  table: string,
  parent: string,
  locale: string
): Promise<Record<string, unknown>[]> {
  return t.adapter.select<Record<string, unknown>>(table, {
    where: {
      and: [
        { column: "_parent", op: "=", value: parent },
        { column: "_locale", op: "=", value: locale },
      ],
    },
  });
}

/**
 * A translation row in `locale`, a language the site configured once and no
 * longer does: the English row's copy, with `values` laid over it.
 */
async function copyTranslation(
  t: TestNextly,
  table: string,
  parent: string,
  locale: string,
  values: Record<string, unknown>
): Promise<void> {
  const [english] = await translationRows(t, table, parent, "en");
  if (!english) throw new Error(`no English row in ${table} for ${parent}`);
  const { id: rowId, ...copy } = english;
  await t.adapter.insert(
    table,
    {
      ...copy,
      ...(rowId === undefined ? {} : { id: crypto.randomUUID() }),
      _locale: locale,
      ...values,
    },
    { returning: [] }
  );
}

/** The translation table of a field group's instances. */
async function fieldGroupTranslations(
  t: TestNextly,
  slug: string
): Promise<string> {
  const registry = t.getService(
    "fieldGroupRegistryService" as never
  ) as unknown as {
    getComponentBySlug(slug: string): Promise<{ tableName: string } | null>;
  };
  const meta = await registry.getComponentBySlug(slug);
  if (!meta) throw new Error(`no field group ${slug}`);
  return `${meta.tableName}_locales`;
}

/** The languages (null for the shared one) a document holds a working draft in. */
async function draftLocalesOf(
  t: TestNextly,
  id: string
): Promise<(string | null)[]> {
  return (await versionRowsOf(t, id))
    .filter(row => row.versionNo == null && !row.isAutosave)
    .map(row => (row.locale as string | null) ?? null)
    .sort((a, b) => String(a).localeCompare(String(b)));
}

/** Every version row an entry or Single document has, as stored. */
function versionRowsOf(
  t: TestNextly,
  id: string
): Promise<Record<string, unknown>[]> {
  return t.adapter.select<Record<string, unknown>>(VERSIONS_TABLE, {
    where: { and: [{ column: "entryId", op: "=", value: id }] },
  });
}

/**
 * A post read back exactly as {@link postInTwoLanguages} gave it: its row's
 * system values, each language's row and its status, and each language as a
 * read of it returns it.
 */
async function expectPostAsGiven(
  t: TestNextly,
  dialect: TestDialect,
  entry: RestoredEntry,
  /**
   * The counters it should read back where they are not the given ones: a
   * write over an entry moves each past the held and the given counter.
   */
  revisions?: { main: number; languages: Record<string, number> }
): Promise<void> {
  const row = await postRowOf(t, entry.id);
  expect(row).toBeDefined();
  expect(systemValuesOf(row ?? {})).toEqual({
    ...systemValuesGiven(entry),
    ...(revisions ? { revision: revisions.main } : {}),
  });
  const table = await tableOf(t, POSTS);
  const languages = await t.adapter.select<Record<string, unknown>>(
    `${table}_locales`,
    { where: { and: [{ column: "_parent", op: "=", value: entry.id }] } }
  );
  expect(
    Object.fromEntries(
      languages.map(language => [
        String(language._locale),
        { title: language.title, status: language._status },
      ])
    )
  ).toEqual(
    Object.fromEntries(
      Object.entries(entry.languages).map(([locale, language]) => [
        locale,
        { title: language.values.title, status: language.status },
      ])
    )
  );
  // What each language row keeps beside its values, which its own model
  // does not declare, so a plain select does not return it.
  const given = languageColumnsGiven(entry);
  expect(
    await languageColumns(t, dialect, `${table}_locales`, entry.id)
  ).toEqual(
    revisions
      ? Object.fromEntries(
          Object.entries(given).map(([locale, columns]) => [
            locale,
            { ...columns, revision: revisions.languages[locale] },
          ])
        )
      : given
  );
  for (const [locale, language] of Object.entries(entry.languages)) {
    expect(
      await t.nextly.findByID({ collection: POSTS, id: entry.id, locale })
    ).toMatchObject({
      id: entry.id,
      ...entry.values,
      ...language.values,
    });
  }
}

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  it("puts an entry back in two languages, every system value as given", async () => {
    const t = await boot(dialect);
    const id = "3f2e1d0c-9b8a-4c7d-8e6f-5a4b3c2d1e0f";
    const entry = postInTwoLanguages(id);

    expect(await restore(t, entry)).toEqual({ restored: true, id });

    await expectPostAsGiven(t, dialect, entry);
    expect(await versionRowsOf(t, id)).toEqual([]);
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
      // Past the counter of the document it replaced, which a first read
      // made at 1, and the given one: a form opened on it is refused.
      revision: single.revision + 1,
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

  it("runs no hook for an entry, before, after or in the transaction, records a create's history, and holds its webhook events", async () => {
    const t = await boot(dialect);
    const ran: string[] = [];
    for (const phase of [
      "beforeCreate",
      "beforeChange",
      "afterCreate",
    ] as const) {
      t.hooks.register(phase, POSTS, context => {
        ran.push(phase);
        return context.data;
      });
    }
    t.hooks.registerInTransaction(POSTS, async () => {
      ran.push("inTransaction");
    });
    const id = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

    expect(await restore(t, postInTwoLanguages(id))).toEqual({
      restored: true,
      id,
    });

    expect({ ran, fieldHooks: postFieldHooks, declared: postHooks }).toEqual({
      ran: [],
      fieldHooks: [],
      declared: [],
    });
    // Held for the run: no event of its own, and a held row for its end.
    expect(await outboxTypesOf(t, id)).toEqual([]);
    expect(await heldActionsOf(t, id)).toEqual(["created"]);
    const history = await t.adapter.select<{
      kind: string;
      subjectId: unknown;
    }>(CONTENT_EVENTS_TABLE);
    expect(
      history.filter(event => event.subjectId === id).map(event => event.kind)
    ).toContain("created");
    // The history it came with was empty, and recording the create's events
    // captured none.
    expect(await versionRowsOf(t, id)).toEqual([]);
    // The control: a person's create of a post runs every one of them.
    await t.nextly.create({
      collection: POSTS,
      locale: "en",
      data: { title: "Control", slug: "control", rank: 1 },
    });
    expect(ran).toEqual(
      expect.arrayContaining(["beforeCreate", "afterCreate", "inTransaction"])
    );
    expect(postFieldHooks).toContain("beforeChange");
    expect(postHooks).toEqual(
      expect.arrayContaining(["beforeChange", "afterChange"])
    );
  });

  it("records the default language's status in a create's history, where it is not the entry's own", async () => {
    const t = await boot(dialect);
    const id = "2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c6d";
    const entry = postInTwoLanguages(id);

    expect(
      await restore(t, { ...entry, status: "draft", firstPublishedAt: null })
    ).toEqual({ restored: true, id });

    const history = await t.adapter.select<{
      kind: string;
      subjectId: unknown;
    }>(CONTENT_EVENTS_TABLE);
    expect(
      history.filter(event => event.subjectId === id).map(event => event.kind)
    ).toContain("published");
    expect(await outboxTypesOf(t, id)).toEqual([]);
  });

  it("runs no hook for a Single, records its history, and holds its webhook events", async () => {
    const t = await boot(dialect);
    const ran: string[] = [];
    for (const phase of [
      "beforeUpdate",
      "beforeChange",
      "afterUpdate",
    ] as const) {
      t.hooks.register(phase, `single:${SITE}`, context => {
        ran.push(phase);
        return context.data;
      });
    }
    t.hooks.registerInTransaction(`single:${SITE}`, async () => {
      ran.push("inTransaction");
    });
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

    expect({ ran, fieldHooks: singleFieldHooks }).toEqual({
      ran: [],
      fieldHooks: [],
    });
    const history = await t.adapter.select<{
      kind: string;
      subjectId: unknown;
    }>(CONTENT_EVENTS_TABLE);
    expect(
      history.filter(event => event.subjectId === id).map(event => event.kind)
    ).toContain("created");
    expect(await outboxTypesOf(t, id)).toEqual([]);
    expect(await heldActionsOf(t, id)).toEqual(["created"]);
    // The control: a person's save of the Single runs them.
    await t.nextly.updateSingle({
      slug: SITE,
      locale: "en",
      data: { headline: "Control", year: 2025, _overwrite: true },
    });
    expect(ran).toEqual(
      expect.arrayContaining(["beforeUpdate", "afterUpdate"])
    );
    expect(singleFieldHooks).toContain("beforeChange");
  });

  it("refuses an entry whose slug another entry holds, naming it, and writes nothing", async () => {
    const t = await boot(dialect);
    const id = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f";
    expect(await restore(t, postInTwoLanguages(id))).toEqual({
      restored: true,
      id,
    });

    const other = "4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a";
    expect(await restore(t, postInTwoLanguages(other))).toMatchObject({
      restored: false,
      entry: { kind: "collection", slug: POSTS, id: other },
      issues: [{ path: "slug", code: "DUPLICATE", locale: null }],
    });
    expect(await postRowOf(t, other)).toBeUndefined();
  });

  it("writes over an entry the collection holds, edited twice since: keeps its versions, adds the ones it lacks, and records one version per language naming the run", async () => {
    const t = await boot(dialect);
    const id = "3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6b";
    const author = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    // The backup's history: one version in each language.
    const history = (["en", "de"] as const).map((locale, index) => ({
      versionNo: index + 1,
      status: "draft",
      locale,
      snapshot: { title: `backup ${locale}` },
      label: null,
      sourceVersionNo: null,
      createdBy: author,
      createdAt: at(`2023-0${index + 1}-01T10:00:00.000Z`),
      updatedAt: at(`2023-0${index + 1}-01T10:00:00.000Z`),
    }));
    const backup = { ...postInTwoLanguages(id), versions: history };
    expect(await restore(t, backup)).toEqual({ restored: true, id });
    // Edited twice since the backup, each a version of its own, and a value
    // the backup never had.
    for (const title of ["Edited once", "Edited twice"]) {
      await t.nextly.update({
        collection: POSTS,
        id,
        locale: "en",
        data: {
          title,
          rank: 99,
          readingTime: 12,
          status: "published",
          _overwrite: true,
        },
      });
    }
    const numbersOf = async () =>
      (await versionRowsOf(t, id))
        .filter(row => row.versionNo != null)
        .map(row => Number(row.versionNo))
        .sort((a, b) => a - b);
    const edited = await numbersOf();
    expect(edited.length).toBeGreaterThan(2);
    // The target lost its first version since (retention would prune it).
    await t.adapter.delete(VERSIONS_TABLE, {
      and: [
        { column: "entryId", op: "=", value: id },
        { column: "versionNo", op: "=", value: 1 },
      ],
    });
    // The backup, without the value it never held.
    const { readingTime: _never, ...values } = backup.values;
    // The counters the edits left, which the restore moves past.
    const heldMain = Number((await postRowOf(t, id))?._revision);
    const heldLanguages = await languageColumns(
      t,
      dialect,
      `${await tableOf(t, POSTS)}_locales`,
      id
    );
    // The events the person's two edits recorded, which the restore adds to.
    const eventsBefore = await outboxTypesOf(t, id);

    expect(
      await restore(t, { ...backup, values }, { ...runOf(), runId: "run-2" })
    ).toEqual({ restored: true, id });

    await expectPostAsGiven(
      t,
      dialect,
      { ...backup, values },
      {
        main: Math.max(heldMain, backup.revision) + 1,
        languages: Object.fromEntries(
          Object.entries(backup.languages).map(([locale, language]) => [
            locale,
            Math.max(
              Number(heldLanguages[locale]?.revision ?? 0),
              language.revision
            ) + 1,
          ])
        ),
      }
    );
    const restoredRow = await postRowOf(t, id);
    expect(restoredRow?.reading_time ?? restoredRow?.readingTime ?? null).toBe(
      null
    );
    const rows = await versionRowsOf(t, id);
    const newest = Math.max(...edited);
    // Every version it held is kept, the one it lacked is back, and one
    // version per language, after them all, names the run and the person.
    expect(await numbersOf()).toEqual([...edited, newest + 1, newest + 2]);
    // Each in its own language's status, in its index and its snapshot.
    expect(
      rows
        .filter(row => Number(row.versionNo) > newest)
        .map(row => ({
          locale: row.locale,
          run: row.importRunId,
          by: row.createdBy,
          status: row.status,
          snapshotStatus: snapshotOf(row).status,
        }))
        .sort((a, b) => String(a.locale).localeCompare(String(b.locale)))
    ).toEqual([
      {
        locale: "de",
        run: "run-2",
        by: runOf().person.id,
        status: "draft",
        snapshotStatus: "draft",
      },
      {
        locale: "en",
        run: "run-2",
        by: runOf().person.id,
        status: "published",
        snapshotStatus: "published",
      },
    ]);
    expect(
      rows.find(row => Number(row.versionNo) === 1)?.importRunId ?? null
    ).toBeNull();
    // Held for the run that wrote over it, as a document it updated: no
    // event of its own beside the edits'.
    expect(await outboxTypesOf(t, id)).toEqual(eventsBefore);
    expect(await heldActionsOf(t, id, "run-2")).toEqual(["updated"]);
    // Handed to the early stop once committed, as a save of it is.
    await vi.waitFor(() =>
      expect(releaseStops).toContainEqual({
        documents: [{ scopeKind: "collection", scopeSlug: POSTS, entryId: id }],
      })
    );
  });

  it("writes over an entry only where its field rules let an update change what it holds", async () => {
    const t = await boot(dialect);
    const id = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d";
    const base = postInTwoLanguages(id);
    const withBatch = (batch?: number): RestoredEntry => ({
      ...base,
      values: batch === undefined ? base.values : { ...base.values, batch },
    });
    expect(await restore(t, withBatch(7))).toEqual({ restored: true, id });

    // The value it holds, given again, changes nothing a rule guards.
    expect(await restore(t, withBatch(7))).toEqual({ restored: true, id });
    // Another value, or none, would change it, and no update may: refused in
    // each language, whose rules judge the value shared by both.
    for (const batch of [8, undefined]) {
      expect(await restore(t, withBatch(batch))).toMatchObject({
        restored: false,
        issues: ["en", "de"].map(locale => ({
          path: "batch",
          code: "FIELD_NOT_WRITABLE",
          locale,
        })),
      });
    }
    expect(
      await t.nextly.findByID({ collection: POSTS, id, locale: "en" })
    ).toMatchObject({ batch: 7 });
  });

  it("keeps a repeatable field group's instances, under their own ids, in every language", async () => {
    const t = await boot(dialect);
    const id = "6b7c8d9e-0f1a-4b2c-9d3e-4f5a6b7c8d9e";
    const first = "7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
    const second = "8d9e0f1a-2b3c-4d4e-9f5a-6b7c8d9e0f1a";
    const entry = postInTwoLanguages(id);
    const links = (titles: [string, string]) =>
      [first, second].map((instance, index) => ({
        id: instance,
        metaTitle: titles[index],
      }));

    expect(
      await restore(t, {
        ...entry,
        values: {
          ...entry.values,
          links: [
            { id: first, weight: 1 },
            { id: second, weight: 2 },
          ],
        },
        languages: {
          en: {
            ...entry.languages.en,
            values: { ...entry.languages.en.values, links: links(["A", "B"]) },
          },
          de: {
            ...entry.languages.de,
            values: {
              ...entry.languages.de.values,
              links: links(["A de", "B de"]),
            },
          },
        },
      })
    ).toEqual({ restored: true, id });

    for (const [locale, titles] of [
      ["en", ["A", "B"]],
      ["de", ["A de", "B de"]],
    ] as const) {
      expect(
        await t.nextly.findByID({ collection: POSTS, id, locale })
      ).toMatchObject({
        links: [
          { id: first, metaTitle: titles[0], weight: 1 },
          { id: second, metaTitle: titles[1], weight: 2 },
        ],
      });
    }
  });

  it("refuses a field group instance whose id is not one a restore can keep", async () => {
    const t = await boot(dialect);
    const id = "5f6a7b8c-9d0e-4f1a-8b2c-3d4e5f6a7b8d";
    const entry = postInTwoLanguages(id);
    const withLinks = (instance: string): RestoredEntry => ({
      ...entry,
      languages: {
        en: {
          ...entry.languages.en,
          values: {
            ...entry.languages.en.values,
            links: [{ id: instance, metaTitle: "A" }],
          },
        },
        de: {
          ...entry.languages.de,
          values: {
            ...entry.languages.de.values,
            links: [{ id: instance, metaTitle: "A de" }],
          },
        },
      },
    });

    expect(await restore(t, withLinks("r1"))).toMatchObject({
      restored: false,
      issues: expect.arrayContaining([
        expect.objectContaining({ path: "id", code: "INVALID" }),
      ]),
    });
    expect(await postRowOf(t, id)).toBeUndefined();
    // The control: the same instance under a UUID is written.
    expect(
      await restore(t, withLinks("6a7b8c9d-0e1f-4a2b-9c3d-4e5f6a7b8c9e"))
    ).toEqual({ restored: true, id });
  });

  it("refuses a field group's value its person may not set, and stores no default it was not given", async () => {
    const t = await boot(dialect);
    const id = "9e0f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b";
    const entry = postInTwoLanguages(id);

    expect(
      await restore(t, {
        ...entry,
        values: { ...entry.values, seo: { weight: 1, secret: "hidden" } },
      })
    ).toMatchObject({
      restored: false,
      // The shared value is in each language's document, judged in each.
      issues: ["en", "de"].map(locale => ({
        path: "secret",
        code: "FIELD_NOT_WRITABLE",
        locale,
      })),
    });
    expect(await postRowOf(t, id)).toBeUndefined();

    // The control: without the value no one may set, it is written, and the
    // value it was not given stays empty rather than taking its default.
    expect(
      await restore(t, {
        ...entry,
        values: { ...entry.values, seo: { weight: 1 } },
      })
    ).toEqual({ restored: true, id });
    const read = (await t.nextly.findByID({
      collection: POSTS,
      id,
      locale: "en",
    })) as { seo?: { priority?: unknown } };
    expect(read.seo?.priority ?? null).toBeNull();
  });

  it("restores a value an update may set but a create may not on a field-group instance the target holds", async () => {
    const t = await boot(dialect);
    const id = "8c9d0e1f-2a3b-4c4d-9e5f-6a7b8c9d0e1a";
    const instance = "9d0e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2b";
    const base = postInTwoLanguages(id);
    const withSeo = (seo: Record<string, unknown>): RestoredEntry => ({
      ...base,
      values: { ...base.values, seo: { id: instance, weight: 1, ...seo } },
    });
    expect(await restore(t, withSeo({}))).toEqual({ restored: true, id });
    // A value no one may give a new instance, set on the one the entry holds
    // by an update.
    await t.nextly.update({
      collection: POSTS,
      id,
      locale: "en",
      data: {
        seo: {
          id: instance,
          weight: 1,
          metaTitle: "Hello SEO",
          secret: "kept",
        },
        status: "published",
        _overwrite: true,
      },
    });

    expect(await restore(t, withSeo({ secret: "kept" }))).toEqual({
      restored: true,
      id,
    });

    expect(
      await t.nextly.findByID({ collection: POSTS, id, locale: "en" })
    ).toMatchObject({ seo: { id: instance, secret: "kept" } });
  });

  it("still refuses a value a create may not set on a field-group instance the target does not hold", async () => {
    const t = await boot(dialect);
    const id = "0e1f2a3b-4c5d-4e6f-9a7b-8c9d0e1f2a3c";
    const held = "1f2a3b4c-5d6e-4f7a-8b8c-9d0e1f2a3b4d";
    const given = "2a3b4c5d-6e7f-4a8b-9c9d-0e1f2a3b4c5e";
    const base = postInTwoLanguages(id);
    expect(
      await restore(t, {
        ...base,
        values: { ...base.values, seo: { id: held, weight: 1 } },
      })
    ).toEqual({ restored: true, id });

    // An instance under another id is a new one, made by the restore.
    expect(
      await restore(t, {
        ...base,
        values: {
          ...base.values,
          seo: { id: given, weight: 1, secret: "made" },
        },
      })
    ).toMatchObject({
      restored: false,
      issues: expect.arrayContaining([
        expect.objectContaining({
          path: "secret",
          code: "FIELD_NOT_WRITABLE",
        }),
      ]),
    });
    expect(
      await t.nextly.findByID({ collection: POSTS, id, locale: "en" })
    ).toMatchObject({ seo: { id: held } });
  });

  it("keeps a value no update may change on a field-group instance the target holds, given back as held", async () => {
    const t = await boot(dialect);
    const id = "3b4c5d6e-7f8a-4b9c-8d0e-1f2a3b4c5d6f";
    const instance = "4c5d6e7f-8a9b-4c0d-9e1f-2a3b4c5d6e7a";
    const base = postInTwoLanguages(id);
    const withSeo: RestoredEntry = {
      ...base,
      values: { ...base.values, seo: { id: instance, weight: 1, fixed: 5 } },
    };
    expect(await restore(t, withSeo)).toEqual({ restored: true, id });

    expect(await restore(t, withSeo)).toEqual({ restored: true, id });

    expect(
      await t.nextly.findByID({ collection: POSTS, id, locale: "en" })
    ).toMatchObject({ seo: { id: instance, fixed: 5 } });
  });

  it("writes over a group only where its fields' rules let an update change what it holds", async () => {
    const t = await boot(dialect);
    const id = "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e";
    const base = postInTwoLanguages(id);
    const withSettings = (
      settings?: Record<string, unknown> | null
    ): RestoredEntry => ({
      ...base,
      values:
        settings === undefined ? base.values : { ...base.values, settings },
    });
    expect(await restore(t, withSettings({ open: 1, locked: 2 }))).toEqual({
      restored: true,
      id,
    });

    // The value no update may change, given back unchanged, beside a new one.
    expect(await restore(t, withSettings({ open: 3, locked: 2 }))).toEqual({
      restored: true,
      id,
    });
    // Left out of the group, the group left out whole, or given as nothing,
    // it would be removed.
    for (const settings of [{ open: 4 }, undefined, null]) {
      expect(await restore(t, withSettings(settings))).toMatchObject({
        restored: false,
        issues: ["en", "de"].map(locale => ({
          path: "settings.locked",
          code: "FIELD_NOT_WRITABLE",
          locale,
        })),
      });
    }
    expect(
      await t.nextly.findByID({ collection: POSTS, id, locale: "en" })
    ).toMatchObject({ settings: { open: 3, locked: 2 } });
  });

  it("writes over a list's rows only where their fields' rules let an update change what they hold", async () => {
    const t = await boot(dialect);
    const id = "2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f";
    const row = "3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a";
    const base = postInTwoLanguages(id);
    const withItems = (
      items?: Record<string, unknown>[] | null
    ): RestoredEntry => ({
      ...base,
      values: items === undefined ? base.values : { ...base.values, items },
    });
    expect(
      await restore(t, withItems([{ id: row, size: 1, locked: 2 }]))
    ).toEqual({ restored: true, id });

    // The protected value given back unchanged, beside a new one.
    expect(
      await restore(t, withItems([{ id: row, size: 3, locked: 2 }]))
    ).toEqual({ restored: true, id });
    // Left out of its row, it would be removed.
    expect(await restore(t, withItems([{ id: row, size: 4 }]))).toMatchObject({
      restored: false,
      issues: ["en", "de"].map(locale => ({
        path: "items.0.locked",
        code: "FIELD_NOT_WRITABLE",
        locale,
      })),
    });
    // And so it would with its row left out, the list left out whole, or
    // given as nothing.
    for (const items of [[], undefined, null]) {
      expect(await restore(t, withItems(items))).toMatchObject({
        restored: false,
        issues: ["en", "de"].map(locale => ({
          path: "items.0",
          code: "FIELD_NOT_WRITABLE",
          locale,
        })),
      });
    }
    expect(
      await t.nextly.findByID({ collection: POSTS, id, locale: "en" })
    ).toMatchObject({ items: [{ id: row, size: 3, locked: 2 }] });
  });

  it("records each language's status move in its history, naming that language's version", async () => {
    const t = await boot(dialect);
    const id = "4e5f6a7b-8c9d-4e0f-9a1b-2c3d4e5f6a7b";
    const entry = postInTwoLanguages(id);
    expect(await restore(t, entry)).toEqual({ restored: true, id });

    // The German translation, a draft, is put back published.
    expect(
      await restore(t, {
        ...entry,
        languages: {
          ...entry.languages,
          de: { ...entry.languages.de, status: "published" },
        },
      })
    ).toEqual({ restored: true, id });

    // No status event of its own: the run's end sends one for every entry.
    expect(await outboxTypesOf(t, id)).toEqual([]);
    // The German move in the history names the German version the restore
    // recorded, not the English one.
    const germanVersion = Math.max(
      ...(await versionRowsOf(t, id))
        .filter(row => row.locale === "de" && row.versionNo != null)
        .map(row => Number(row.versionNo))
    );
    const moves = await t.adapter.select<{
      kind: string;
      subjectId: unknown;
      fromState: unknown;
      versionNo: unknown;
    }>(CONTENT_EVENTS_TABLE);
    expect(
      moves
        .filter(
          event =>
            event.subjectId === id &&
            event.kind === "published" &&
            event.fromState === "draft"
        )
        .map(event => Number(event.versionNo))
    ).toEqual([germanVersion]);
  });

  it("records each language's status move of a Single it writes over in its history, holding its publish events", async () => {
    const t = await boot(dialect);
    const id = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8c";
    const base = postInTwoLanguages(id);
    const { createdBy: _author, versions: _none, ...rest } = base;
    // English published and German a draft.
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

    // English is put back a draft, and German published.
    expect(
      await restore(t, {
        ...single,
        languages: {
          en: { ...single.languages.en, status: "draft" },
          de: { ...single.languages.de, status: "published" },
        },
      })
    ).toEqual({ restored: true, id });

    expect(await outboxTypesOf(t, id)).toEqual([]);
    // Each move in the history names the version the restore recorded in
    // that language.
    const latest = async (locale: string) =>
      Math.max(
        ...(await versionRowsOf(t, id))
          .filter(row => row.locale === locale && row.versionNo != null)
          .map(row => Number(row.versionNo))
      );
    const moves = await t.adapter.select<{
      kind: string;
      subjectId: unknown;
      fromState: unknown;
      versionNo: unknown;
    }>(CONTENT_EVENTS_TABLE);
    const inHistory = (kind: string, from: string) =>
      moves
        .filter(
          event =>
            event.subjectId === id &&
            event.kind === kind &&
            event.fromState === from
        )
        .map(event => Number(event.versionNo));
    expect(inHistory("published", "draft")).toEqual([await latest("de")]);
    expect(inHistory("unpublished", "published")).toEqual([await latest("en")]);
  });

  it("records the publication of a Single restored as a new document, into an empty Single or in place of another, in its history", async () => {
    const t = await boot(dialect);
    const published = (id: string): RestoredEntry => {
      const base = postInTwoLanguages(id);
      const { createdBy: _author, versions: _none, ...rest } = base;
      // English published and German a draft.
      return {
        ...rest,
        kind: "single",
        slug: SITE,
        values: { title: "Site", slug: SITE, year: 2024 },
        languages: {
          en: { ...base.languages.en, values: { headline: "Welcome" } },
          de: { ...base.languages.de, values: { headline: "Willkommen" } },
        },
      };
    };
    const first = "6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9e";
    const second = "7b8c9d0e-1f2a-4b3c-9d4e-5f6a7b8c9d0f";
    const recorded = async (id: string) => {
      const moves = (
        await t.adapter.select<{
          kind: string;
          subjectId: unknown;
          fromState: unknown;
        }>(CONTENT_EVENTS_TABLE)
      ).filter(event => event.subjectId === id && event.kind === "published");
      return {
        events: await outboxTypesOf(t, id),
        moves: moves.map(move => move.fromState ?? null),
      };
    };

    // Into an empty Single.
    expect(await restore(t, published(first))).toEqual({
      restored: true,
      id: first,
    });
    expect(await recorded(first)).toEqual({ events: [], moves: [null] });

    // In place of the document the Single holds under another id.
    expect(await restore(t, published(second))).toEqual({
      restored: true,
      id: second,
    });
    expect(await recorded(second)).toEqual({ events: [], moves: [null] });
  });

  it("moves an entry's edit token past any a form could hold when it writes over it", async () => {
    const t = await boot(dialect);
    const id = "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0f";
    const entry = postInTwoLanguages(id);
    const tokenOf = async () =>
      (
        (await t.nextly.findByID({ collection: POSTS, id, locale: "en" })) as {
          _rev?: unknown;
        }
      )._rev;
    expect(await restore(t, entry)).toEqual({ restored: true, id });
    // The backup's own token, as a read of the restored entry gives it.
    const backupToken = await tokenOf();
    await t.nextly.update({
      collection: POSTS,
      id,
      locale: "en",
      data: { title: "Edited", status: "published", _overwrite: true },
    });
    // The token a form opened before the restore holds.
    const heldToken = await tokenOf();

    expect(await restore(t, entry)).toEqual({ restored: true, id });

    for (const token of [heldToken, backupToken]) {
      await expect(
        t.nextly.update({
          collection: POSTS,
          id,
          locale: "en",
          data: { title: "Stale", _rev: token },
        })
      ).rejects.toMatchObject({ code: "STALE_VERSION" });
    }
    expect(
      await t.nextly.findByID({ collection: POSTS, id, locale: "en" })
    ).toMatchObject({ title: "Hello" });
  });

  it("moves a Single's edit token past any a form could hold when it writes over it", async () => {
    const t = await boot(dialect);
    const id = "8c9d0e1f-2a3b-4c4d-9e5f-6a7b8c9d0e10";
    const base = postInTwoLanguages(id);
    const { createdBy: _author, versions: _none, ...rest } = base;
    const single: RestoredEntry = {
      ...rest,
      kind: "single",
      slug: SITE,
      values: { title: "Site", slug: SITE, year: 2024 },
      languages: {
        en: { ...base.languages.en, values: { headline: "Welcome" } },
      },
    };
    const tokenOf = async () =>
      (
        (await t.nextly.findSingle({ slug: SITE, locale: "en" })) as {
          _rev?: unknown;
        }
      )._rev;
    expect(await restore(t, single)).toEqual({ restored: true, id });
    const backupToken = await tokenOf();
    await t.nextly.updateSingle({
      slug: SITE,
      locale: "en",
      data: { headline: "Edited", status: "published", _overwrite: true },
    });
    const heldToken = await tokenOf();

    expect(await restore(t, single)).toEqual({ restored: true, id });

    for (const token of [heldToken, backupToken]) {
      await expect(
        t.nextly.updateSingle({
          slug: SITE,
          locale: "en",
          data: { headline: "Stale", _rev: token },
        })
      ).rejects.toMatchObject({ code: "STALE_VERSION" });
    }
  });

  it("sets an entry's pending changes aside in its history when it writes over it, and the editor reads the restored content", async () => {
    const t = await boot(dialect);
    const id = "9d0e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f21";
    const entry = postInTwoLanguages(id);
    expect(await restore(t, entry)).toEqual({ restored: true, id });
    // Pending changes held over the published entry: an English one and one
    // to the values shared by every language.
    await t.nextly.update({
      collection: POSTS,
      id,
      locale: "en",
      data: { title: "Pending en", _overwrite: true },
    });
    await t.nextly.update({
      collection: POSTS,
      id,
      locale: "en",
      data: { rank: 77, _overwrite: true },
    });
    expect(await draftLocalesOf(t, id)).toEqual(["en", null]);

    expect(await restore(t, entry, { ...runOf(), runId: "run-2" })).toEqual({
      restored: true,
      id,
    });

    expect(await draftLocalesOf(t, id)).toEqual([]);
    const setAside = (await versionRowsOf(t, id))
      .filter(row => row.label === "Before restore")
      .map(row => ({
        locale: row.locale ?? null,
        run: row.importRunId,
        held: JSON.stringify(snapshotOf(row)),
      }))
      .sort((a, b) => String(a.locale).localeCompare(String(b.locale)));
    expect(setAside.map(({ locale, run }) => ({ locale, run }))).toEqual([
      { locale: "en", run: "run-2" },
      { locale: null, run: "run-2" },
    ]);
    expect(setAside.map(row => row.held).join(" ")).toContain("Pending en");
    expect(setAside.map(row => row.held).join(" ")).toContain("77");
    expect(
      await t.nextly.findByID({
        collection: POSTS,
        id,
        locale: "en",
        draft: true,
      })
    ).toMatchObject({ title: "Hello", rank: 3 });
  });

  it("makes the backup's own working draft the entry's, once the held one is set aside", async () => {
    const t = await boot(dialect);
    const id = "0e1f2a3b-4c5d-4e6f-9a7b-8c9d0e1f2a32";
    const entry = postInTwoLanguages(id);
    expect(await restore(t, entry)).toEqual({ restored: true, id });
    await t.nextly.update({
      collection: POSTS,
      id,
      locale: "en",
      data: { title: "Pending en", _overwrite: true },
    });
    const backupDraft = {
      locale: "en",
      snapshot: { title: "Backup draft", slug: "hello", rank: 3 },
      createdBy: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
      createdAt: at("2024-02-01T08:00:00.000Z"),
      updatedAt: at("2024-02-02T08:00:00.000Z"),
    };

    expect(
      await restore(t, { ...entry, workingDrafts: [backupDraft] })
    ).toEqual({ restored: true, id });

    const drafts = (await versionRowsOf(t, id)).filter(
      row => row.versionNo == null && !row.isAutosave
    );
    expect(
      drafts.map(row => ({
        locale: row.locale,
        title: snapshotOf(row).title,
        createdBy: row.createdBy,
        updatedAt: moment(row.updatedAt),
      }))
    ).toEqual([
      {
        locale: "en",
        title: "Backup draft",
        createdBy: backupDraft.createdBy,
        updatedAt: backupDraft.updatedAt.getTime(),
      },
    ]);
    expect(
      (await versionRowsOf(t, id)).some(
        row =>
          row.label === "Before restore" &&
          JSON.stringify(snapshotOf(row)).includes("Pending en")
      )
    ).toBe(true);
  });

  it("sets a Single's pending change aside in its history when it writes over it", async () => {
    const t = await boot(dialect);
    const id = "1f2a3b4c-5d6e-4f7a-8b8c-9d0e1f2a3b43";
    const base = postInTwoLanguages(id);
    const { createdBy: _author, versions: _none, ...rest } = base;
    const single: RestoredEntry = {
      ...rest,
      kind: "single",
      slug: SITE,
      values: { title: "Site", slug: SITE, year: 2024 },
      languages: {
        en: { ...base.languages.en, values: { headline: "Welcome" } },
      },
    };
    expect(await restore(t, single)).toEqual({ restored: true, id });
    await t.nextly.updateSingle({
      slug: SITE,
      locale: "en",
      data: { headline: "Pending", _overwrite: true },
    });
    expect((await draftLocalesOf(t, id)).length).toBeGreaterThan(0);
    // The change's base: the version it began over.
    expect(await draftBaseOf(t, id, "en")).toMatchObject({ year: 2024 });

    expect(await restore(t, single)).toEqual({ restored: true, id });

    expect(await draftLocalesOf(t, id)).toEqual([]);
    // Its base goes with it.
    expect(await draftBaseOf(t, id, "en")).toBeNull();
    expect(
      (await versionRowsOf(t, id)).some(
        row =>
          row.label === "Before restore" &&
          JSON.stringify(snapshotOf(row)).includes("Pending")
      )
    ).toBe(true);
    expect(
      await t.nextly.findSingle({ slug: SITE, locale: "en", draft: true })
    ).toMatchObject({ headline: "Welcome" });
  });

  it("judges a field group held inline in a group by its own rules", async () => {
    const t = await boot(dialect);
    const id = "2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c54";
    const entry = postInTwoLanguages(id);

    expect(
      await restore(t, {
        ...entry,
        values: { ...entry.values, promo: { card: { secret: "hidden" } } },
      })
    ).toMatchObject({
      restored: false,
      issues: expect.arrayContaining([
        expect.objectContaining({
          path: "promo.card.secret",
          code: "FIELD_NOT_WRITABLE",
        }),
      ]),
    });
    expect(await postRowOf(t, id)).toBeUndefined();
  });

  it("takes each language's own text of a field group held inline in a group", async () => {
    const t = await boot(dialect);
    const id = "3d4e5f6a-7b8c-4d9e-8f0a-2b3c4d5e6f19";
    const base = postInTwoLanguages(id);
    const entry: RestoredEntry = {
      ...base,
      values: { ...base.values, promo: { card: { weight: 1 } } },
      languages: {
        en: {
          ...base.languages.en,
          values: {
            ...base.languages.en.values,
            promo: { card: { metaTitle: "Offer" } },
          },
        },
        de: {
          ...base.languages.de,
          values: {
            ...base.languages.de.values,
            promo: { card: { metaTitle: "Angebot" } },
          },
        },
      },
    };

    expect(await restore(t, entry)).toEqual({ restored: true, id });
    for (const [locale, metaTitle] of [
      ["en", "Offer"],
      ["de", "Angebot"],
    ] as const) {
      expect(
        await t.nextly.findByID({ collection: POSTS, id, locale })
      ).toMatchObject({ promo: { card: { metaTitle, weight: 1 } } });
    }
  });

  it("takes each language's own text of a Single's field group held inline in a group", async () => {
    const t = await boot(dialect);
    const id = "4e5f6a7b-8c9d-4e0f-9a1b-3c4d5e6f7a2a";
    const base = postInTwoLanguages(id);
    const { createdBy: _author, versions: _none, ...rest } = base;
    const single: RestoredEntry = {
      ...rest,
      kind: "single",
      slug: SITE,
      values: {
        title: "Site",
        slug: SITE,
        year: 2024,
        feature: { card: { weight: 1 } },
      },
      languages: {
        en: {
          ...base.languages.en,
          values: {
            headline: "Welcome",
            feature: { card: { metaTitle: "Offer" } },
          },
        },
        de: {
          ...base.languages.de,
          values: {
            headline: "Willkommen",
            feature: { card: { metaTitle: "Angebot" } },
          },
        },
      },
    };

    expect(await restore(t, single)).toEqual({ restored: true, id });
    expect(
      await t.nextly.findSingle({ slug: SITE, locale: "de" })
    ).toMatchObject({ feature: { card: { metaTitle: "Angebot", weight: 1 } } });
  });

  it("refuses a field group whose shared value a language gives otherwise, for an entry and a Single", async () => {
    const t = await boot(dialect);
    const id = "5f6a7b8c-9d0e-4f1a-8b2c-4d5e6f7a8b3b";
    const base = postInTwoLanguages(id);
    const instance = "6a7b8c9d-0e1f-4a2b-9c3d-5e6f7a8b9c4c";
    const entry: RestoredEntry = {
      ...base,
      languages: {
        en: {
          ...base.languages.en,
          values: {
            title: "Hello",
            seo: { id: instance, metaTitle: "Hello SEO", weight: 1 },
          },
        },
        de: {
          ...base.languages.de,
          values: {
            title: "Hallo",
            seo: { id: instance, metaTitle: "Hallo SEO", weight: 2 },
          },
        },
      },
    };
    const differs = {
      restored: false,
      issues: [
        {
          path: "seo.weight",
          code: "DIFFERS_FROM_DEFAULT_LANGUAGE",
          locale: "de",
        },
      ],
    };
    expect(await restore(t, entry)).toMatchObject(differs);

    const { createdBy: _author, versions: _none, ...rest } = base;
    const banner: RestoredEntry = {
      ...rest,
      id: "7b8c9d0e-1f2a-4b3c-8d4e-6f7a8b9c0d5d",
      kind: "single",
      slug: BANNER,
      status: null,
      firstPublishedAt: null,
      values: { title: "Banner", slug: BANNER, rank: 1 },
      languages: {
        en: {
          ...base.languages.en,
          status: null,
          values: { seo: { id: instance, metaTitle: "Hello", weight: 1 } },
        },
        de: {
          ...base.languages.de,
          status: null,
          values: { seo: { id: instance, metaTitle: "Hallo", weight: 2 } },
        },
      },
    };
    expect(await restore(t, banner)).toMatchObject(differs);

    // A field group that keeps nothing per language shares all it holds.
    const badge = "8f9a0b1c-2d3e-4f4a-8b5c-0d1e2f3a4b91";
    expect(
      await restore(t, {
        ...entry,
        id: "9a0b1c2d-3e4f-4a5b-9c6d-1e2f3a4b5ca2",
        values: { ...entry.values, slug: "badged" },
        languages: {
          en: {
            ...entry.languages.en,
            values: { title: "Hello", badge: { id: badge, label: "New" } },
          },
          de: {
            ...entry.languages.de,
            values: { title: "Hallo", badge: { id: badge, label: "Neu" } },
          },
        },
      })
    ).toMatchObject({
      restored: false,
      issues: [
        {
          path: "badge.label",
          code: "DIFFERS_FROM_DEFAULT_LANGUAGE",
          locale: "de",
        },
      ],
    });
  });

  it("refuses to remove a field group holding a value no update may change", async () => {
    const t = await boot(dialect);
    const id = "3b4c5d6e-7f8a-4b9c-8d0e-2f3a4b5c6d65";
    const entry = postInTwoLanguages(id);
    const withSeo: RestoredEntry = {
      ...entry,
      values: { ...entry.values, seo: { weight: 1, fixed: 5 } },
    };
    expect(await restore(t, withSeo)).toEqual({ restored: true, id });
    // The control: given back unchanged, it is written.
    expect(await restore(t, withSeo)).toEqual({ restored: true, id });

    const { seo: _none, ...withoutSeo } = withSeo.values as Record<
      string,
      unknown
    >;
    expect(
      await restore(t, {
        ...withSeo,
        values: withoutSeo,
        languages: {
          en: { ...withSeo.languages.en, values: { title: "Hello" } },
          de: { ...withSeo.languages.de, values: { title: "Hallo" } },
        },
      })
    ).toMatchObject({
      restored: false,
      issues: expect.arrayContaining([
        expect.objectContaining({ code: "FIELD_NOT_WRITABLE" }),
      ]),
    });
    expect(
      await t.nextly.findByID({ collection: POSTS, id, locale: "en" })
    ).toMatchObject({ seo: { fixed: 5 } });
  });

  it("refuses to drop a language whose values no update may change", async () => {
    const t = await boot(dialect);
    const id = "4c5d6e7f-8a9b-4c0d-9e1f-3a4b5c6d7e76";
    const entry = postInTwoLanguages(id);
    const tagged: RestoredEntry = {
      ...entry,
      languages: {
        en: {
          ...entry.languages.en,
          values: { ...entry.languages.en.values, tag: "news" },
        },
        de: {
          ...entry.languages.de,
          values: { ...entry.languages.de.values, tag: "nachricht" },
        },
      },
    };
    expect(await restore(t, tagged)).toEqual({ restored: true, id });

    expect(
      await restore(t, { ...tagged, languages: { en: tagged.languages.en } })
    ).toMatchObject({
      restored: false,
      issues: [{ path: "tag", code: "FIELD_NOT_WRITABLE", locale: "de" }],
    });
    expect(
      await t.nextly.findByID({ collection: POSTS, id, locale: "de" })
    ).toMatchObject({ tag: "nachricht" });
  });

  it("refuses to drop a Single's language whose values no update may change", async () => {
    const t = await boot(dialect);
    const id = "5d6e7f8a-9b0c-4d1e-8f2a-4b5c6d7e8f87";
    const base = postInTwoLanguages(id);
    const { createdBy: _author, versions: _none, ...rest } = base;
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
    // A value no person's save may change, set by a trusted write.
    await t.nextly.updateSingle({
      slug: SITE,
      locale: "de",
      data: { motto: "Vorwärts", status: "published", _overwrite: true },
    });

    expect(
      await restore(t, { ...single, languages: { en: single.languages.en } })
    ).toMatchObject({
      restored: false,
      issues: [{ path: "motto", code: "FIELD_NOT_WRITABLE", locale: "de" }],
    });
  });

  it("refuses to remove a Single's group holding a value no update may change", async () => {
    const t = await boot(dialect);
    const id = "6e7f8a9b-0c1d-4e2f-9a3b-5c6d7e8f9a98";
    const base = postInTwoLanguages(id);
    const { createdBy: _author, versions: _none, ...rest } = base;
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
    // A value no person's save may change, set by a trusted write.
    await t.nextly.updateSingle({
      slug: SITE,
      data: {
        contact: { phone: "123", code: 7 },
        status: "published",
        _overwrite: true,
      },
    });

    // The group left out whole, or given as nothing, would remove it.
    for (const contact of [undefined, null]) {
      expect(
        await restore(t, {
          ...single,
          values:
            contact === undefined
              ? single.values
              : { ...single.values, contact },
        })
      ).toMatchObject({
        restored: false,
        issues: ["en", "de"].map(locale => ({
          path: "contact.code",
          code: "FIELD_NOT_WRITABLE",
          locale,
        })),
      });
    }
    expect(await t.nextly.findSingle({ slug: SITE })).toMatchObject({
      contact: { code: 7 },
    });
  });

  it("holds the cached reads of what it wrote for the run's end, and expires none at its commit", async () => {
    const spy = new RecordingRevalidator();
    // Registered before boot, so the services flush to it.
    container.registerSingleton<CacheRevalidator>(
      "cacheRevalidator",
      () => spy
    );
    const t = await boot(dialect);
    const id = "7f8a9b0c-1d2e-4f3a-8b4c-6d7e8f9a0b19";
    const entry = postInTwoLanguages(id);
    // What a restore in a transaction of its own holds for its run, read
    // once it has committed; nothing is flushed meanwhile.
    const restoredInTransaction = async (
      restored: RestoredEntry
    ): Promise<string[]> => {
      await prepareRestore([restored]);
      await t.adapter.transaction(async tx => {
        expect(await restoreEntry(tx, restored, runOf())).toMatchObject({
          restored: true,
        });
      });
      return [...spy.tags];
    };
    const held = async () =>
      (await heldExpiries(t.adapter, runOf().runId))?.tags ?? [];

    spy.flushed.length = 0;
    expect(await restoredInTransaction(entry)).toEqual([]);
    expect(await held()).toEqual(
      expect.arrayContaining([
        `nextly:${POSTS}`,
        `nextly:${POSTS}:id:${id}`,
        `nextly:${POSTS}:id:${id}:en`,
        `nextly:${POSTS}:id:${id}:de`,
        `nextly:${POSTS}:slug:hello`,
      ])
    );

    // Written over under another slug: reads cached under the old one are held too.
    expect(
      await restoredInTransaction({
        ...entry,
        values: { ...entry.values, slug: "hello-again" },
      })
    ).toEqual([]);
    expect(await held()).toEqual(
      expect.arrayContaining([
        `nextly:${POSTS}:slug:hello`,
        `nextly:${POSTS}:slug:hello-again`,
      ])
    );

    // A Single's reads.
    const { createdBy: _author, versions: _none, ...rest } = entry;
    const single: RestoredEntry = {
      ...rest,
      kind: "single",
      slug: SITE,
      values: { title: "Site", slug: SITE, year: 2024 },
      languages: {
        en: { ...entry.languages.en, values: { headline: "Welcome" } },
        de: { ...entry.languages.de, values: { headline: "Willkommen" } },
      },
    };
    expect(await restoredInTransaction(single)).toEqual([]);
    expect(await held()).toContain(`nextly:single:${SITE}`);
  });

  it("refuses a working draft where the target keeps none, for an entry and a Single", async () => {
    const t = await boot(dialect);
    const draft = {
      locale: null,
      snapshot: { title: "Pending" },
      createdBy: null,
      createdAt: at("2024-02-01T08:00:00.000Z"),
      updatedAt: at("2024-02-02T08:00:00.000Z"),
    };
    const noteId = "8a9b0c1d-2e3f-4a5b-9c6d-7e8f9a0b1c2a";
    const { versions: _none, ...base } = postInTwoLanguages(noteId);
    const note: RestoredEntry = {
      ...base,
      slug: NOTES,
      values: { slug: "note" },
      languages: {
        en: { ...base.languages.en, status: null, values: { title: "Note" } },
        de: { ...base.languages.de, status: null, values: { title: "Notiz" } },
      },
    };
    const noticeId = "9b0c1d2e-3f4a-4b5c-8d6e-8f9a0b1c2d3b";
    const { createdBy: _author, ...unowned } = base;
    const notice: RestoredEntry = {
      ...unowned,
      id: noticeId,
      kind: "single",
      slug: NOTICE,
      values: { title: "Notice", slug: NOTICE },
      languages: {
        en: {
          ...base.languages.en,
          status: null,
          values: { message: "Hello" },
        },
        de: {
          ...base.languages.de,
          status: null,
          values: { message: "Hallo" },
        },
      },
    };
    const refusedDraft = {
      restored: false,
      issues: [
        expect.objectContaining({ path: "workingDrafts", code: "NOT_HELD" }),
      ],
    };

    expect(await restore(t, { ...note, workingDrafts: [draft] })).toMatchObject(
      refusedDraft
    );
    expect(
      await restore(t, { ...notice, workingDrafts: [draft] })
    ).toMatchObject(refusedDraft);
    // The controls: without the draft, each is written.
    expect(await restore(t, note)).toEqual({ restored: true, id: noteId });
    expect(await restore(t, notice)).toEqual({ restored: true, id: noticeId });
  });

  it("clears a group whose own rule lets an update only clear it, judging the rule on the null the restore writes", async () => {
    const t = await boot(dialect);
    const id = "0e1f2a3b-4c5d-4e6f-9a7b-9c0d1e2f3a80";
    const base = postInTwoLanguages(id);
    // Made with its value, which a create may set.
    expect(
      await restore(t, {
        ...base,
        values: { ...base.values, frame: { label: "Kept" } },
      })
    ).toEqual({ restored: true, id });

    // Its children are judged in the empty group, its own rule on the null.
    expect(
      await restore(t, {
        ...base,
        values: { ...base.values, frame: null },
      })
    ).toEqual({ restored: true, id });
  });

  it("judges a group's own rule on what the restore writes, nothing where it gives nothing", async () => {
    const t = await boot(dialect);
    const id = "0c1d2e3f-4a5b-4c6d-9e7f-9a0b1c2d3e4c";
    const base = postInTwoLanguages(id);
    const withBox = (box?: unknown): RestoredEntry => ({
      ...base,
      values: box === undefined ? base.values : { ...base.values, box },
    });
    expect(await restore(t, withBox({ label: "Kept" }))).toEqual({
      restored: true,
      id,
    });
    // An empty group, which the rule allows.
    expect(await restore(t, withBox({}))).toEqual({ restored: true, id });

    // Given as nothing, or left out, the group is written as nothing, which
    // the rule refuses.
    for (const box of [null, undefined]) {
      expect(await restore(t, withBox(box))).toMatchObject({
        restored: false,
        issues: ["en", "de"].map(locale => ({
          path: "box",
          code: "FIELD_NOT_WRITABLE",
          locale,
        })),
      });
    }
  });

  it("takes the fields a Single's running configuration declares over an older registry row", async () => {
    const t = await boot(dialect);
    const id = "1d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5d";
    const base = postInTwoLanguages(id);
    const { createdBy: _author, versions: _none, ...rest } = base;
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
    type Registry = {
      getSingleBySlug(
        slug: string,
        executor?: unknown
      ): Promise<{ fields: { name?: string }[] } | null>;
    };
    const registry = t.getService(
      "singleRegistryService" as never
    ) as unknown as Registry;
    const read = registry.getSingleBySlug.bind(registry);
    // The registry row an earlier build wrote, before `headline` was declared:
    // a production start writes no registry row.
    const older = vi
      .spyOn(registry, "getSingleBySlug")
      .mockImplementation(async (slug, executor) => {
        const record = await read(slug, executor);
        return record && slug === SITE
          ? {
              ...record,
              fields: record.fields.filter(field => field.name !== "headline"),
            }
          : record;
      });
    try {
      expect(await restore(t, single)).toEqual({ restored: true, id });
    } finally {
      older.mockRestore();
    }
    expect(
      await t.nextly.findSingle({ slug: SITE, locale: "de" })
    ).toMatchObject({ headline: "Willkommen" });
  });

  it("refuses to drop a language whose field-group values no update may change", async () => {
    const t = await boot(dialect);
    const id = "2e3f4a5b-6c7d-4e8f-9a0b-1c2d3e4f5a6e";
    const base = postInTwoLanguages(id);
    const instance = "3f4a5b6c-7d8e-4f9a-8b0c-2d3e4f5a6b7f";
    const pinned: RestoredEntry = {
      ...base,
      values: { ...base.values, seo: { id: instance, weight: 1 } },
      languages: {
        en: {
          ...base.languages.en,
          values: {
            title: "Hello",
            seo: { metaTitle: "Hello SEO", pinned: "Fixed" },
          },
        },
        de: {
          ...base.languages.de,
          values: {
            title: "Hallo",
            seo: { metaTitle: "Hallo SEO", pinned: "Fest" },
          },
        },
      },
    };
    expect(await restore(t, pinned)).toEqual({ restored: true, id });

    expect(
      await restore(t, { ...pinned, languages: { en: pinned.languages.en } })
    ).toMatchObject({
      restored: false,
      issues: [
        { path: "seo.pinned", code: "FIELD_NOT_WRITABLE", locale: "de" },
      ],
    });
    expect(
      await t.nextly.findByID({ collection: POSTS, id, locale: "de" })
    ).toMatchObject({ seo: { pinned: "Fest" } });
  });

  it("refuses to drop a language of a Single with no translation table whose field-group values no update may change", async () => {
    const t = await boot(dialect);
    const id = "4a5b6c7d-8e9f-4a0b-9c1d-3e4f5a6b7c80";
    const base = postInTwoLanguages(id);
    const { createdBy: _author, versions: _none, ...rest } = base;
    const banner: RestoredEntry = {
      ...rest,
      kind: "single",
      slug: BANNER,
      status: null,
      firstPublishedAt: null,
      values: { title: "Banner", slug: BANNER, rank: 1, seo: { weight: 2 } },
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
    };
    expect(await restore(t, banner)).toEqual({ restored: true, id });
    const held = (await t.nextly.findSingle({
      slug: BANNER,
      locale: "de",
    })) as {
      seo: { id: string };
    };
    // A value no person's save may change, set in German by a trusted write.
    await t.nextly.updateSingle({
      slug: BANNER,
      locale: "de",
      data: {
        seo: { id: held.seo.id, weight: 2, metaTitle: "Hallo", pinned: "Fest" },
        _overwrite: true,
      },
    });
    expect(
      await t.nextly.findSingle({ slug: BANNER, locale: "de" })
    ).toMatchObject({ seo: { pinned: "Fest" } });

    expect(
      await restore(t, {
        ...banner,
        values: { ...banner.values, seo: { id: held.seo.id, weight: 2 } },
        languages: { en: banner.languages.en },
      })
    ).toMatchObject({
      restored: false,
      issues: [
        { path: "seo.pinned", code: "FIELD_NOT_WRITABLE", locale: "de" },
      ],
    });
  });

  it("refuses to remove many-to-many links no update may change", async () => {
    const t = await boot(dialect);
    await seedBuilderCollection(t.adapter, {
      slug: TOPICS,
      fields: [{ name: "name", type: "text" }],
    });
    const topics = {
      name: "topics",
      type: "relationship",
      options: { relationType: "manyToMany", target: TOPICS },
    };
    await seedBuilderCollection(t.adapter, { slug: STORIES, fields: [topics] });
    // Set when a story is made, and never changed by an update.
    registerFieldFunctions("collection", STORIES, [
      { ...topics, access: { update: () => false } },
    ]);
    const topicIds: string[] = [];
    for (const name of ["Alpha", "Beta"]) {
      const created = (await t.nextly.create({
        collection: TOPICS,
        data: { title: name, slug: name.toLowerCase(), name },
      } as never)) as unknown as { item: { id: unknown } };
      topicIds.push(String(created.item.id));
    }
    const id = "5b6c7d8e-9f0a-4b1c-8d2e-4f5a6b7c8d91";
    const { versions: _none, ...base } = postInTwoLanguages(id);
    const story: RestoredEntry = {
      ...base,
      slug: STORIES,
      status: null,
      firstPublishedAt: null,
      values: { title: "Story", slug: "story", topics: topicIds },
      languages: {},
    };
    await prepareRestore([story]);
    expect(await restore(t, story)).toEqual({ restored: true, id });
    // The control: given back as held, in any order, they are written.
    expect(await restore(t, story)).toEqual({ restored: true, id });
    expect(
      await restore(t, {
        ...story,
        values: { ...story.values, topics: [...topicIds].reverse() },
      })
    ).toEqual({ restored: true, id });

    const { topics: _links, ...withoutLinks } = story.values;
    expect(await restore(t, { ...story, values: withoutLinks })).toMatchObject({
      restored: false,
      issues: [{ path: "topics", code: "FIELD_NOT_WRITABLE", locale: null }],
    });
  });

  it("bases a Single's restored working draft on the live document it sits over, and publishes it at once", async () => {
    const t = await boot(dialect);
    const singles = t.getService("singleEntryService" as never) as unknown as {
      update(
        slug: string,
        data: Record<string, unknown>,
        options: { locale: string; overrideAccess: boolean }
      ): Promise<{ success: boolean; publicData?: unknown }>;
    };
    const id = "6c7d8e9f-0a1b-4c2d-9e3f-5a6b7c8d9ea2";
    const base = postInTwoLanguages(id);
    const { createdBy: _author, versions: _none, ...rest } = base;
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
    // An English change, begun over the year 2024.
    expect(
      (
        await singles.update(
          SITE,
          { headline: "Pending", _overwrite: true },
          { locale: "en", overrideAccess: true }
        )
      ).success
    ).toBe(true);
    const [pending] = (await versionRowsOf(t, id)).filter(
      row => row.versionNo == null && !row.isAutosave && row.locale === "en"
    );

    // A backup whose live year is 2030, with an English change of its own.
    expect(
      await restore(t, {
        ...single,
        values: { ...single.values, year: 2030 },
        workingDrafts: [
          {
            locale: "en",
            snapshot: { ...snapshotOf(pending), headline: "Backup change" },
            createdBy: null,
            createdAt: at("2024-02-01T08:00:00.000Z"),
            updatedAt: at("2024-02-02T08:00:00.000Z"),
          },
        ],
      })
    ).toEqual({ restored: true, id });

    // Its base is the live document it sits over, not the one the change it
    // replaced began from.
    expect(await draftBaseOf(t, id, "en")).toMatchObject({ year: 2030 });
    const published = await singles.update(
      SITE,
      { status: "published", _overwrite: true },
      { locale: "en", overrideAccess: true }
    );
    expect(published.publicData ?? null).toBeNull();
    expect(published.success).toBe(true);
    expect(
      await t.nextly.findSingle({ slug: SITE, locale: "en" })
    ).toMatchObject({ year: 2030, headline: "Backup change" });
  });

  it("bases an entry's restored working draft on the live document it sits over, and publishes it at once", async () => {
    const t = await boot(dialect);
    const entries = (
      t.getService("collectionsHandler" as never) as unknown as {
        getEntryService(): {
          updateEntry(
            params: Record<string, unknown>,
            body: Record<string, unknown>
          ): Promise<{ success: boolean; publicData?: unknown }>;
        };
      }
    ).getEntryService();
    const id = "7d8e9f0a-1b2c-4d3e-8f4a-6b7c8d9e0fb3";
    const save = (body: Record<string, unknown>) =>
      entries.updateEntry(
        {
          collectionName: POSTS,
          entryId: id,
          overrideAccess: true,
          locale: "en",
        },
        { ...body, _overwrite: true }
      );
    const entry = postInTwoLanguages(id);
    expect(await restore(t, entry)).toEqual({ restored: true, id });
    // An English change, begun over rank 3.
    expect((await save({ title: "Pending" })).success).toBe(true);
    const [pending] = (await versionRowsOf(t, id)).filter(
      row => row.versionNo == null && !row.isAutosave && row.locale === "en"
    );

    // A backup whose live rank is 5, with an English change of its own.
    expect(
      await restore(t, {
        ...entry,
        values: { ...entry.values, rank: 5 },
        workingDrafts: [
          {
            locale: "en",
            snapshot: { ...snapshotOf(pending), title: "Backup" },
            createdBy: null,
            createdAt: at("2024-02-01T08:00:00.000Z"),
            updatedAt: at("2024-02-02T08:00:00.000Z"),
          },
        ],
      })
    ).toEqual({ restored: true, id });

    // Its base is the live document it sits over, not the one the change it
    // replaced began from.
    expect(await draftBaseOf(t, id, "en")).toMatchObject({ rank: 5 });
    const published = await save({ status: "published" });
    expect(published.publicData ?? null).toBeNull();
    expect(published.success).toBe(true);
    expect(
      await t.nextly.findByID({ collection: POSTS, id, locale: "en" })
    ).toMatchObject({ rank: 5, title: "Backup" });
  });

  // SQLite runs one writing transaction at a time, so no save commits while
  // a restore's transaction is open; PostgreSQL and MySQL let one.
  const concurrent = dialect === "sqlite" ? it.skip : it;

  /**
   * `restored` written in a transaction that, before it writes, has read
   * (which on MySQL, where it is opened at REPEATABLE READ, fixes the snapshot
   * its plain reads answer from), while `meanwhile` commits on a connection of
   * its own.
   */
  async function restoreAround(
    t: TestNextly,
    restored: RestoredEntry,
    meanwhile: () => Promise<void>
  ): Promise<RestoreWriteAnswer> {
    await prepareRestore([restored]);
    let began!: () => void;
    let failedFirst!: (error: unknown) => void;
    const begun = new Promise<void>((resolve, reject) => {
      began = resolve;
      failedFirst = reject;
    });
    let release!: (go: boolean) => void;
    const released = new Promise<boolean>(resolve => (release = resolve));
    const restoring = t.adapter.transaction(async tx => {
      await tx.select(VERSIONS_TABLE, { columns: ["id"], limit: 1 });
      began();
      if (!(await released)) {
        throw new Error("the write made meanwhile failed");
      }
      return restoreEntry(tx, restored, runOf());
    }, keptSnapshot(dialect));
    // A transaction that fails before its first read settles the wait too.
    restoring.catch(failedFirst);
    await begun;
    try {
      await meanwhile();
    } catch (error) {
      // Rolled back, and settled before the test ends.
      release(false);
      await restoring.catch(() => undefined);
      throw error;
    }
    release(true);
    return restoring;
  }

  concurrent(
    "moves a translation's counter past one saved after its transaction began",
    async () => {
      const t = await boot(dialect);
      const id = "9f0a1b2c-3d4e-4f5a-8b6c-8d9e0f1a2bd5";
      const entry = postInTwoLanguages(id);
      expect(await restore(t, entry)).toEqual({ restored: true, id });
      let token: unknown;

      expect(
        await restoreAround(t, entry, async () => {
          // German published, moving its own counter.
          await t.nextly.update({
            collection: POSTS,
            id,
            locale: "de",
            data: { title: "Neu", status: "published", _overwrite: true },
          });
          token = (
            (await t.nextly.findByID({
              collection: POSTS,
              id,
              locale: "de",
            })) as { _rev?: unknown }
          )._rev;
        })
      ).toEqual({ restored: true, id });

      // German's own counter moved past the one the save left, not onto it.
      const germanCounter = (rev: unknown) =>
        Number(/(?:^|\.)de:(\d+)/.exec(String(rev))?.[1]);
      const after = (
        (await t.nextly.findByID({
          collection: POSTS,
          id,
          locale: "de",
        })) as { _rev?: unknown }
      )._rev;
      expect(germanCounter(after)).toBeGreaterThan(germanCounter(token));
      await expect(
        t.nextly.update({
          collection: POSTS,
          id,
          locale: "de",
          data: { title: "Stale", _rev: token },
        })
      ).rejects.toMatchObject({ code: "STALE_VERSION" });
    }
  );

  concurrent(
    "keeps a working draft saved after its transaction began in history before it clears it",
    async () => {
      const t = await boot(dialect);
      const id = "8c9d0e1f-2a3b-4c4d-9e5f-7a8b9c0d1e6e";
      const entry = postInTwoLanguages(id);
      expect(await restore(t, entry)).toEqual({ restored: true, id });

      expect(
        await restoreAround(t, entry, async () => {
          // A pending English change over the published entry.
          await t.nextly.update({
            collection: POSTS,
            id,
            locale: "en",
            data: { title: "Pending late", _overwrite: true },
          });
        })
      ).toEqual({ restored: true, id });

      expect(await draftLocalesOf(t, id)).toEqual([]);
      expect(
        (await versionRowsOf(t, id)).some(
          row =>
            row.label === "Before restore" &&
            JSON.stringify(snapshotOf(row)).includes("Pending late")
        )
      ).toBe(true);
    }
  );

  concurrent(
    "refuses to remove a many-to-many link no update may change made after its transaction began",
    async () => {
      const t = await boot(dialect);
      await seedBuilderCollection(t.adapter, {
        slug: TOPICS,
        fields: [{ name: "name", type: "text" }],
      });
      const topics = {
        name: "topics",
        type: "relationship",
        options: { relationType: "manyToMany", target: TOPICS },
      };
      await seedBuilderCollection(t.adapter, {
        slug: STORIES,
        fields: [topics],
      });
      registerFieldFunctions("collection", STORIES, [
        { ...topics, access: { update: () => false } },
      ]);
      const created = (await t.nextly.create({
        collection: TOPICS,
        data: { title: "Alpha", slug: "alpha", name: "Alpha" },
      } as never)) as unknown as { item: { id: unknown } };
      const alpha = String(created.item.id);
      const id = "9d0e1f2a-3b4c-4d5e-8f6a-8b9c0d1e2f7f";
      const { versions: _none, ...base } = postInTwoLanguages(id);
      const story: RestoredEntry = {
        ...base,
        slug: STORIES,
        status: null,
        firstPublishedAt: null,
        values: { title: "Story", slug: "story", topics: [] },
        languages: {},
      };
      expect(await restore(t, story)).toEqual({ restored: true, id });

      expect(
        await restoreAround(t, story, async () => {
          // A trusted write links it meanwhile.
          await t.nextly.update({
            collection: STORIES,
            id,
            data: { topics: [alpha], _overwrite: true },
          } as never);
        })
      ).toMatchObject({
        restored: false,
        issues: [{ path: "topics", code: "FIELD_NOT_WRITABLE", locale: null }],
      });
    }
  );

  concurrent(
    "judges an entry against a translation no update may change saved after its transaction began",
    async () => {
      const t = await boot(dialect);
      const id = "3c4d5e6f-7a8b-4c9d-8e0f-2a3b4c5d6ed5";
      const base = postInTwoLanguages(id);
      const entry: RestoredEntry = {
        ...base,
        languages: {
          ...base.languages,
          en: {
            ...base.languages.en,
            values: { ...base.languages.en.values, tag: "news" },
          },
        },
      };
      expect(await restore(t, entry)).toEqual({ restored: true, id });

      expect(
        await restoreAround(t, entry, async () => {
          // A trusted write changes it meanwhile.
          await t.nextly.update({
            collection: POSTS,
            id,
            locale: "en",
            data: { tag: "breaking", status: "published", _overwrite: true },
          });
        })
      ).toMatchObject({
        restored: false,
        issues: [{ path: "tag", code: "FIELD_NOT_WRITABLE", locale: "en" }],
      });
    }
  );

  concurrent(
    "judges an entry against a field-group value no update may change saved after its transaction began",
    async () => {
      const t = await boot(dialect);
      const id = "4d5e6f7a-8b9c-4d0e-9f1a-3b4c5d6e7fe6";
      const instance = "5e6f7a8b-9c0d-4e1f-8a2b-4c5d6e7f8af7";
      const base = postInTwoLanguages(id);
      const entry: RestoredEntry = {
        ...base,
        values: { ...base.values, seo: { id: instance, weight: 1, fixed: 5 } },
      };
      expect(await restore(t, entry)).toEqual({ restored: true, id });

      expect(
        await restoreAround(t, entry, async () => {
          await t.nextly.update({
            collection: POSTS,
            id,
            locale: "en",
            data: {
              seo: {
                id: instance,
                weight: 1,
                fixed: 6,
                metaTitle: "Hello SEO",
              },
              status: "published",
              _overwrite: true,
            },
          });
        })
      ).toMatchObject({
        restored: false,
        issues: expect.arrayContaining([
          expect.objectContaining({
            path: "seo.fixed",
            code: "FIELD_NOT_WRITABLE",
          }),
        ]),
      });
    }
  );

  concurrent(
    "judges a Single against a field-group value no update may change saved after its transaction began",
    async () => {
      const t = await boot(dialect);
      const id = "6f7a8b9c-0d1e-4f2a-9b3c-5d6e7f8a9b08";
      const base = postInTwoLanguages(id);
      const { createdBy: _author, versions: _none, ...rest } = base;
      const banner: RestoredEntry = {
        ...rest,
        kind: "single",
        slug: BANNER,
        status: null,
        firstPublishedAt: null,
        values: { title: "Banner", slug: BANNER, rank: 1, seo: { weight: 2 } },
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
      };
      expect(await restore(t, banner)).toEqual({ restored: true, id });
      const held = (await t.nextly.findSingle({
        slug: BANNER,
        locale: "en",
      })) as { seo: { id: string } };
      const setFixed = (fixed: number) =>
        t.nextly.updateSingle({
          slug: BANNER,
          locale: "en",
          data: {
            seo: { id: held.seo.id, weight: 2, metaTitle: "Hello", fixed },
            _overwrite: true,
          },
        });
      // A value no person's save may change, set by a trusted write.
      await setFixed(1);
      const backup: RestoredEntry = {
        ...banner,
        values: {
          ...banner.values,
          seo: { id: held.seo.id, weight: 2, fixed: 1 },
        },
      };

      expect(
        await restoreAround(t, backup, async () => {
          await setFixed(2);
        })
      ).toMatchObject({
        restored: false,
        issues: expect.arrayContaining([
          expect.objectContaining({
            path: "seo.fixed",
            code: "FIELD_NOT_WRITABLE",
          }),
        ]),
      });
    }
  );

  concurrent(
    "refuses to remove a Single's link no update may change made after its transaction began",
    async () => {
      const t = await boot(dialect);
      await seedBuilderCollection(t.adapter, {
        slug: TOPICS,
        fields: [{ name: "name", type: "text" }],
      });
      const topics = {
        name: "topics",
        type: "relationship",
        options: { relationType: "manyToMany", target: TOPICS },
      };
      await seedBuilderSingle(t.adapter, { slug: BOARD, fields: [topics] });
      registerFieldFunctions("single", BOARD, [
        { ...topics, access: { update: () => false } },
      ]);
      const created = (await t.nextly.create({
        collection: TOPICS,
        data: { title: "Alpha", slug: "alpha", name: "Alpha" },
      } as never)) as unknown as { item: { id: unknown } };
      const alpha = String(created.item.id);
      const id = "7a8b9c0d-1e2f-4a3b-8c4d-6e7f8a9b0c19";
      const {
        createdBy: _author,
        versions: _none,
        ...base
      } = postInTwoLanguages(id);
      const board: RestoredEntry = {
        ...base,
        kind: "single",
        slug: BOARD,
        status: null,
        firstPublishedAt: null,
        // No link: a Single's save is judged as an update, which may set none.
        values: { title: "Board", slug: BOARD },
        languages: {},
      };
      expect(await restore(t, board)).toEqual({ restored: true, id });

      expect(
        await restoreAround(t, board, async () => {
          // A trusted write links it meanwhile.
          await t.nextly.updateSingle({
            slug: BOARD,
            data: { topics: [alpha], _overwrite: true },
          } as never);
        })
      ).toMatchObject({
        restored: false,
        issues: [{ path: "topics", code: "FIELD_NOT_WRITABLE", locale: null }],
      });
    }
  );

  concurrent(
    "judges a Single against a value no update may change saved after its transaction began",
    async () => {
      const t = await boot(dialect);
      const id = "2c3d4e5f-6a7b-4c8d-9e9f-1a2b3c4d5e08";
      const base = postInTwoLanguages(id);
      const { createdBy: _author, versions: _none, ...rest } = base;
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
      // A value no person's save may change, set by a trusted write.
      const setMotto = (motto: string) =>
        t.nextly.updateSingle({
          slug: SITE,
          locale: "en",
          data: { motto, status: "published", _overwrite: true },
        });
      await setMotto("Old");
      // The backup holds the value as it was.
      const backup: RestoredEntry = {
        ...single,
        languages: {
          ...single.languages,
          en: {
            ...single.languages.en,
            values: { headline: "Welcome", motto: "Old" },
          },
        },
      };

      expect(
        await restoreAround(t, backup, async () => {
          await setMotto("New");
        })
      ).toMatchObject({
        restored: false,
        issues: [{ path: "motto", code: "FIELD_NOT_WRITABLE", locale: "en" }],
      });
      expect(
        await t.nextly.findSingle({ slug: SITE, locale: "en" })
      ).toMatchObject({ motto: "New" });
    }
  );

  concurrent(
    "removes a field-group instance saved after its transaction began that the backup does not hold",
    async () => {
      const t = await boot(dialect);
      const id = "0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e";
      const kept = "1c2d3e4f-5a6b-4c7d-9e8f-0a1b2c3d4e5f";
      const base = postInTwoLanguages(id);
      const backup: RestoredEntry = {
        ...base,
        values: { ...base.values, links: [{ id: kept, weight: 0 }] },
        languages: {
          en: {
            ...base.languages.en,
            values: {
              ...base.languages.en.values,
              links: [{ id: kept, metaTitle: "Link" }],
            },
          },
          de: {
            ...base.languages.de,
            values: {
              ...base.languages.de.values,
              links: [{ id: kept, metaTitle: "Verweis" }],
            },
          },
        },
      };
      expect(await restore(t, backup)).toEqual({ restored: true, id });

      expect(
        await restoreAround(t, backup, async () => {
          await t.nextly.update({
            collection: POSTS,
            id,
            locale: "en",
            data: {
              links: [
                { id: kept, weight: 0, metaTitle: "Link" },
                { weight: 1, metaTitle: "Added" },
              ],
              status: "published",
              _overwrite: true,
            },
          });
        })
      ).toEqual({ restored: true, id });

      expect(
        (
          (await t.nextly.findByID({
            collection: POSTS,
            id,
            locale: "en",
          })) as { links: { id: string }[] }
        ).links.map(link => link.id)
      ).toEqual([kept]);
    }
  );

  concurrent(
    "writes over a field-group instance another restore stored after its transaction began, under the id the backup gives it",
    async () => {
      const t = await boot(dialect);
      const id = "6f7a8b9c-0d1e-4f2a-8b3c-4d5e6f7a8b9d";
      const kept = "7a8b9c0d-1e2f-4a3b-9c4d-5e6f7a8b9c0e";
      const added = "8b9c0d1e-2f3a-4b4c-8d5e-6f7a8b9c0d1f";
      const base = postInTwoLanguages(id);
      const withLinks = (links: string[]): RestoredEntry => ({
        ...base,
        values: {
          ...base.values,
          links: links.map((link, weight) => ({ id: link, weight })),
        },
        languages: {
          en: {
            ...base.languages.en,
            values: {
              ...base.languages.en.values,
              links: links.map(link => ({ id: link, metaTitle: "Link" })),
            },
          },
          de: {
            ...base.languages.de,
            values: {
              ...base.languages.de.values,
              links: links.map(link => ({ id: link, metaTitle: "Verweis" })),
            },
          },
        },
      });
      expect(await restore(t, withLinks([kept]))).toEqual({
        restored: true,
        id,
      });
      const backup = withLinks([kept, added]);

      expect(
        await restoreAround(t, backup, async () => {
          // The same backup, restored and committed meanwhile, stores the
          // instance the backup adds under its own id.
          expect(await restore(t, backup)).toEqual({ restored: true, id });
        })
      ).toEqual({ restored: true, id });

      expect(
        (
          (await t.nextly.findByID({
            collection: POSTS,
            id,
            locale: "de",
          })) as { links: { id: string; metaTitle: string }[] }
        ).links
      ).toEqual([
        expect.objectContaining({ id: kept, metaTitle: "Verweis" }),
        expect.objectContaining({ id: added, metaTitle: "Verweis" }),
      ]);
    }
  );

  concurrent(
    "keeps a Single's version saved after its transaction began, rather than the backup's of that number",
    async () => {
      const t = await boot(dialect);
      const singles = t.getService(
        "singleEntryService" as never
      ) as unknown as {
        update(
          slug: string,
          data: Record<string, unknown>,
          options: { locale: string; overrideAccess: boolean }
        ): Promise<{ success: boolean }>;
      };
      const id = "0a1b2c3d-4e5f-4a6b-9c7d-9e0f1a2b3ce6";
      const base = postInTwoLanguages(id);
      const { createdBy: _author, versions: _none, ...rest } = base;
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
      // The number the next version takes.
      const next =
        Math.max(
          0,
          ...(await versionRowsOf(t, id)).map(row => Number(row.versionNo ?? 0))
        ) + 1;
      const backupVersion = {
        versionNo: next,
        status: "published",
        locale: "en",
        snapshot: { headline: "From the backup" },
        label: null,
        sourceVersionNo: null,
        createdBy: null,
        createdAt: at("2024-02-01T08:00:00.000Z"),
        updatedAt: at("2024-02-01T08:00:00.000Z"),
      };

      const versionNext = async () =>
        (await versionRowsOf(t, id)).find(
          row => Number(row.versionNo) === next
        );
      expect(
        await restoreAround(
          t,
          { ...single, versions: [backupVersion] },
          async () => {
            // A save of the Single records that version first.
            expect(
              (
                await singles.update(
                  SITE,
                  {
                    headline: "Saved",
                    status: "published",
                    _overwrite: true,
                  },
                  { locale: "en", overrideAccess: true }
                )
              ).success
            ).toBe(true);
            const saved = await versionNext();
            expect(JSON.stringify(snapshotOf(saved ?? {}))).toContain("Saved");
          }
        )
      ).toEqual({ restored: true, id });
      // The save's version stands, and the backup's of that number was
      // never written.
      const kept = await versionNext();
      expect(kept).toBeDefined();
      expect(JSON.stringify(snapshotOf(kept ?? {}))).toContain("Saved");
      expect(
        (await versionRowsOf(t, id)).some(row =>
          JSON.stringify(snapshotOf(row)).includes("From the backup")
        )
      ).toBe(false);
    }
  );

  it("leaves untouched the rows an entry keeps in a language the site no longer configures", async () => {
    const t = await boot(dialect);
    const id = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4cb3";
    const entry = postInTwoLanguages(id);
    expect(await restore(t, entry)).toEqual({ restored: true, id });
    const translations = `${await tableOf(t, POSTS)}_locales`;
    const rowsIn = (locale: string) =>
      t.adapter.select<Record<string, unknown>>(translations, {
        where: {
          and: [
            { column: "_parent", op: "=", value: id },
            { column: "_locale", op: "=", value: locale },
          ],
        },
      });
    // A row in French, a language the site configured once and no longer does.
    const [english] = await rowsIn("en");
    const { id: _rowId, ...french } = english;
    await t.adapter.insert(
      translations,
      {
        ...french,
        ...(_rowId === undefined
          ? {}
          : { id: "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5dc4" }),
        _locale: "fr",
        title: "Bonjour",
      },
      { returning: [] }
    );

    expect(await restore(t, entry)).toEqual({ restored: true, id });

    expect(await rowsIn("fr")).toEqual([
      expect.objectContaining({ title: "Bonjour" }),
    ]);
  });

  it("leaves a Single's row in a language the site no longer configures as it was", async () => {
    const t = await boot(dialect);
    const id = "8b9c0d1e-2f3a-4b4c-9d5e-7f8a9b0c1d2a";
    const base = postInTwoLanguages(id);
    const { createdBy: _author, versions: _none, ...rest } = base;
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
    const registry = t.getService(
      "singleRegistryService" as never
    ) as unknown as {
      getSingleBySlug(slug: string): Promise<{ tableName: string }>;
    };
    const translations = `${(await registry.getSingleBySlug(SITE)).tableName}_locales`;
    await copyTranslation(t, translations, id, "fr", { headline: "Bonjour" });

    expect(await restore(t, single)).toEqual({ restored: true, id });

    expect(await translationRows(t, translations, id, "fr")).toEqual([
      expect.objectContaining({ headline: "Bonjour" }),
    ]);
  });

  it("keeps a field-group instance's translation in a language the site no longer configures where the restore keeps the instance", async () => {
    const t = await boot(dialect);
    const id = "9c0d1e2f-3a4b-4c5d-8e6f-8a9b0c1d2e3b";
    const instance = "0d1e2f3a-4b5c-4d6e-9f7a-9b0c1d2e3f4c";
    const base = postInTwoLanguages(id);
    const entry: RestoredEntry = {
      ...base,
      values: { ...base.values, seo: { id: instance, weight: 1 } },
    };
    expect(await restore(t, entry)).toEqual({ restored: true, id });
    const translations = await fieldGroupTranslations(t, SEO);
    await copyTranslation(t, translations, instance, "fr", {
      meta_title: "Bonjour SEO",
    });

    expect(await restore(t, entry)).toEqual({ restored: true, id });

    expect(await translationRows(t, translations, instance, "fr")).toEqual([
      expect.objectContaining({ meta_title: "Bonjour SEO" }),
    ]);
    expect(
      await t.nextly.findByID({ collection: POSTS, id, locale: "de" })
    ).toMatchObject({ seo: { id: instance, metaTitle: "Hallo SEO" } });
  });

  it("puts back a row under an id no text keeps, which a backup holds as it was stored", async () => {
    // Saved before such ids were refused: the backup holds it, and the restore writes what it
    // holds, never refusing it as a writer's own.
    const t = await boot(dialect);
    const id = "5e6f7a8b-9c0d-4ebf-8a1b-2c3d4e5f6a7b";
    const { versions: _none, ...base } = postInTwoLanguages(id);
    const lines = [{ id: "bell\u0007", caption: "kept" }];
    const entry: RestoredEntry = {
      ...base,
      slug: LINES,
      values: { slug: "lines" },
      languages: {
        en: {
          ...base.languages.en,
          status: null,
          values: { title: "Lines", lines },
        },
        de: {
          ...base.languages.de,
          status: null,
          values: { title: "Linien", lines },
        },
      },
    };
    expect(await restore(t, entry)).toEqual({ restored: true, id });
    expect(await t.nextly.findByID({ collection: LINES, id })).toMatchObject({
      lines: [{ id: "bell\u0007", caption: "kept" }],
    });
  });

  it("puts back a Single's row under an id no text keeps, which a backup holds as it was stored", async () => {
    const t = await boot(dialect);
    const id = "6f7a8b9c-0d1e-4fca-9b2c-3d4e5f6a7b8c";
    const {
      versions: _none,
      createdBy: _author,
      ...base
    } = postInTwoLanguages(id);
    const lines = [{ id: "bell\u0007", caption: "kept" }];
    const single: RestoredEntry = {
      ...base,
      kind: "single",
      slug: STRIP,
      values: { slug: STRIP },
      languages: {
        en: {
          ...base.languages.en,
          status: null,
          values: { title: "Strip", lines },
        },
        de: {
          ...base.languages.de,
          status: null,
          values: { title: "Streifen", lines },
        },
      },
    };
    expect(await restore(t, single)).toEqual({ restored: true, id });
    expect(await t.nextly.findSingle({ slug: STRIP })).toMatchObject({
      lines: [{ id: "bell\u0007", caption: "kept" }],
    });
  });

  it("puts back a list whose rows its own id field names by number, in every language", async () => {
    const t = await boot(dialect);
    const id = "4d5e6f7a-8b9c-4dad-8ebf-3a4b5c6d7e8f";
    const base = postInTwoLanguages(id);
    const steps = (caption: string) => [{ id: 7, caption }];
    const entry: RestoredEntry = {
      ...base,
      slug: STEPS,
      values: { slug: "steps" },
      languages: {
        en: {
          ...base.languages.en,
          values: { title: "Hello", steps: steps("First") },
        },
        de: {
          ...base.languages.de,
          values: { title: "Hallo", steps: steps("Erstens") },
        },
      },
    };

    expect(await restore(t, entry)).toEqual({ restored: true, id });

    for (const [locale, caption] of [
      ["en", "First"],
      ["de", "Erstens"],
    ] as const) {
      expect(
        await t.nextly.findByID({ collection: STEPS, id, locale })
      ).toMatchObject({ steps: [{ id: 7, caption }] });
    }
  });

  it("refuses a field group one language gives as nothing where another gives its instances, and writes nothing", async () => {
    const t = await boot(dialect);
    const id = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
    const link = "3c4d5e6f-7a8b-4c9d-8e0f-2a3b4c5d6e7f";
    const base = postInTwoLanguages(id);
    const entry: RestoredEntry = {
      ...base,
      languages: {
        en: {
          ...base.languages.en,
          values: {
            ...base.languages.en.values,
            links: [{ id: link, weight: 0, metaTitle: "Link" }],
          },
        },
        de: {
          ...base.languages.de,
          values: { ...base.languages.de.values, links: null },
        },
      },
    };

    expect(await restore(t, entry)).toMatchObject({
      restored: false,
      entry: { kind: "collection", slug: POSTS, id },
      issues: [
        expect.objectContaining({
          path: "links",
          code: "DIFFERS_FROM_DEFAULT_LANGUAGE",
          locale: "de",
        }),
      ],
    });
    const table = await tableOf(t, POSTS);
    expect(
      await t.adapter.select(table, {
        where: { and: [{ column: "id", op: "=", value: id }] },
      })
    ).toEqual([]);
  });

  it("removes a field-group instance the backup does not hold, with its translations", async () => {
    const t = await boot(dialect);
    const id = "1e2f3a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5d";
    const kept = "2f3a4b5c-6d7e-4f8a-9b0c-1d2e3f4a5b6e";
    const dropped = "3a4b5c6d-7e8f-4a9b-8c0d-2e3f4a5b6c7f";
    const base = postInTwoLanguages(id);
    const withLinks = (ids: string[]): RestoredEntry => ({
      ...base,
      values: {
        ...base.values,
        links: ids.map((link, index) => ({ id: link, weight: index })),
      },
      languages: {
        en: {
          ...base.languages.en,
          values: {
            ...base.languages.en.values,
            links: ids.map(link => ({ id: link, metaTitle: "Link" })),
          },
        },
        de: {
          ...base.languages.de,
          values: {
            ...base.languages.de.values,
            links: ids.map(link => ({ id: link, metaTitle: "Verweis" })),
          },
        },
      },
    });
    expect(await restore(t, withLinks([kept, dropped]))).toEqual({
      restored: true,
      id,
    });
    const translations = await fieldGroupTranslations(t, SEO);
    for (const link of [kept, dropped]) {
      await copyTranslation(t, translations, link, "fr", {
        meta_title: "Bonjour",
      });
    }

    expect(await restore(t, withLinks([kept]))).toEqual({ restored: true, id });

    expect(await translationRows(t, translations, kept, "fr")).toEqual([
      expect.objectContaining({ meta_title: "Bonjour" }),
    ]);
    expect(await translationRows(t, translations, dropped, "fr")).toEqual([]);
    expect(
      (
        (await t.nextly.findByID({ collection: POSTS, id, locale: "en" })) as {
          links: { id: string }[];
        }
      ).links.map(link => link.id)
    ).toEqual([kept]);
  });

  it("empties a column of a Single's row the restored document gives no value for, writing over it in place", async () => {
    const t = await boot(dialect);
    const id = "4b5c6d7e-8f9a-4b0c-9d1e-3f4a5b6c7d8a";
    const base = postInTwoLanguages(id);
    const { createdBy: _author, versions: _none, ...rest } = base;
    const banner = (values: Record<string, unknown>): RestoredEntry => ({
      ...rest,
      kind: "single",
      slug: BANNER,
      status: null,
      firstPublishedAt: null,
      values: { title: "Banner", slug: BANNER, ...values },
      languages: {
        en: { ...base.languages.en, status: null, values: {} },
        de: { ...base.languages.de, status: null, values: {} },
      },
    });
    expect(await restore(t, banner({ rank: 1 }))).toEqual({
      restored: true,
      id,
    });

    expect(await restore(t, banner({}))).toEqual({ restored: true, id });

    expect(await t.nextly.findSingle({ slug: BANNER })).toMatchObject({
      id,
      rank: null,
    });
  });

  it("empties a field of a kept field-group instance the restored instance gives no value for", async () => {
    const t = await boot(dialect);
    const id = "5c6d7e8f-9a0b-4c1d-8e2f-4a5b6c7d8e9b";
    const instance = "6d7e8f9a-0b1c-4d2e-9f3a-5b6c7d8e9f0c";
    const base = postInTwoLanguages(id);
    const withSeo = (seo: Record<string, unknown>): RestoredEntry => ({
      ...base,
      values: { ...base.values, seo: { id: instance, ...seo } },
    });
    expect(await restore(t, withSeo({ weight: 1 }))).toEqual({
      restored: true,
      id,
    });

    expect(await restore(t, withSeo({}))).toEqual({ restored: true, id });

    expect(
      await t.nextly.findByID({ collection: POSTS, id, locale: "en" })
    ).toMatchObject({
      seo: { id: instance, weight: null, metaTitle: "Hello SEO" },
    });
  });

  it("writes a field group over with the instance the backup holds under its own id, removing the one held under another", async () => {
    const t = await boot(dialect);
    const id = "7e8f9a0b-1c2d-4e3f-8a4b-6c7d8e9f0a1d";
    const held = "8f9a0b1c-2d3e-4f4a-9b5c-7d8e9f0a1b2e";
    const given = "9a0b1c2d-3e4f-4a5b-8c6d-8e9f0a1b2c3f";
    const base = postInTwoLanguages(id);
    const withSeo = (instance: string): RestoredEntry => ({
      ...base,
      values: { ...base.values, seo: { id: instance, weight: 1 } },
    });
    expect(await restore(t, withSeo(held))).toEqual({ restored: true, id });

    expect(await restore(t, withSeo(given))).toEqual({ restored: true, id });

    expect(
      await t.nextly.findByID({ collection: POSTS, id, locale: "de" })
    ).toMatchObject({ seo: { id: given, metaTitle: "Hallo SEO" } });
    const translations = await fieldGroupTranslations(t, SEO);
    expect(await translationRows(t, translations, held, "en")).toEqual([]);
  });

  it("keeps the change time of a language given no translated values", async () => {
    const t = await boot(dialect);
    const id = "0f1a2b3c-4d5e-4f6a-9b7c-8d9e0f1a2b3c";
    const entry = postInTwoLanguages(id);

    expect(
      await restore(t, {
        ...entry,
        languages: {
          en: entry.languages.en,
          de: { ...entry.languages.de, values: {} },
        },
      })
    ).toEqual({ restored: true, id });

    const table = await tableOf(t, POSTS);
    const kept = await languageColumns(t, dialect, `${table}_locales`, id);
    expect(kept.de?.updatedAt).toBe(entry.languages.de.updatedAt.getTime());
  });

  it("puts back a field group whose shared fields come with the shared values, in every language", async () => {
    const t = await boot(dialect);
    const id = "4f5a6b7c-8d9e-4f0a-9b1c-2d3e4f5a6b7c";
    const entry = postInTwoLanguages(id);

    expect(
      await restore(t, {
        ...entry,
        values: { ...entry.values, seo: { weight: 5 } },
      })
    ).toEqual({ restored: true, id });

    for (const [locale, metaTitle] of [
      ["en", "Hello SEO"],
      ["de", "Hallo SEO"],
    ] as const) {
      expect(
        await t.nextly.findByID({ collection: POSTS, id, locale })
      ).toMatchObject({ seo: { metaTitle, weight: 5 } });
    }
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

  it("writes over the document a Single holds under the same id, keeping its versions and adding one per language for the run; a document new to it stores its history as given", async () => {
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
      (await versionRowsOf(t, id))
        .map(row => ({
          versionNo: Number(row.versionNo),
          run: row.importRunId ?? null,
        }))
        .sort((a, b) => a.versionNo - b.versionNo);

    expect(await restore(t, single(first))).toEqual({
      restored: true,
      id: first,
    });
    // The Single lost its second version since.
    await t.adapter.delete(VERSIONS_TABLE, {
      and: [
        { column: "entryId", op: "=", value: first },
        { column: "versionNo", op: "=", value: 2 },
      ],
    });
    expect(
      await restore(t, single(first), { ...runOf(), runId: "run-2" })
    ).toEqual({ restored: true, id: first });
    expect(await versionsOf(first)).toEqual([
      { versionNo: 1, run: null },
      { versionNo: 2, run: null },
      { versionNo: 3, run: "run-2" },
    ]);

    expect(await restore(t, single(second))).toEqual({
      restored: true,
      id: second,
    });
    expect(await versionsOf(first)).toHaveLength(3);
    expect(await versionsOf(second)).toEqual([
      { versionNo: 1, run: null },
      { versionNo: 2, run: null },
    ]);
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

  it("holds the event of a Single it replaced, and hands the replaced document to the early stop", async () => {
    const t = await boot(dialect);
    const first = "9a0b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
    const base = postInTwoLanguages(first);
    const { createdBy: _author, versions: _none, ...rest } = base;
    const single = (id: string, headline: string): RestoredEntry => ({
      ...rest,
      id,
      kind: "single",
      slug: SITE,
      values: { title: "Site", slug: SITE, year: 2024 },
      languages: { en: { ...base.languages.en, values: { headline } } },
    });
    expect(await restore(t, single(first, "First"))).toMatchObject({
      restored: true,
    });
    const second = "0b1c2d3e-4f5a-4b6c-9d7e-8f9a0b1c2d3e";

    expect(await restore(t, single(second, "Second"))).toMatchObject({
      restored: true,
    });

    // No event of its own; held for the run's end as a Single it updated.
    expect(await outboxTypesOf(t, second)).toEqual([]);
    expect(await heldActionsOf(t, second)).toEqual(["updated"]);
    // A scheduled release holding the replaced document is checked once the
    // restore commits, as one holding a saved Single is.
    await vi.waitFor(() =>
      expect(releaseStops).toContainEqual({
        documents: expect.arrayContaining([
          { scopeKind: "single", scopeSlug: SITE, entryId: first },
        ]),
      })
    );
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
        // The field group's shared field comes with the shared values.
        values: { title: "Banner", slug: BANNER, rank: 1, seo: { weight: 2 } },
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
        { id, rank: 1, seo: { metaTitle, weight: 2 } }
      );
    }
  });
});
