/**
 * The version a Single's save is judged by, in a transaction its caller opened.
 *
 * A save made inside a plugin's `ctx.db.transaction` joins it. Under its row lock the save compares
 * the Single's version, and that of the languages it is judged on, as committed now
 * (`lockingReads`): a save another writer committed since the transaction's first read is seen,
 * whatever snapshot the transaction reads from.
 *
 * - An overwrite's values are judged on the Single as the transaction reads it. At REPEATABLE READ
 *   (MySQL) that is the snapshot, so where another writer's save is newer the overwrite is refused
 *   with 409 and nothing of it is written. At READ COMMITTED (PostgreSQL) they are judged on the
 *   newest Single, and the overwrite is made.
 * - A save that names its version is refused as out of date on both.
 *
 * On MySQL the plugin's transaction is opened REPEATABLE READ by name, so each case keeps its
 * meaning whatever level Nextly's own transactions take. SQLite has one connection, which the
 * plugin's transaction holds, so it runs the control alone: the same save with no other writer.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { storedEpochRevision } from "../../../__tests__/fixtures/epoch-row";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { defineCollection, defineSingle, text } from "../../../config";
import { NextlyError } from "../../../errors/nextly-error";
import { DOCUMENT_VERSION_KEY } from "../../../lib/system-columns";
import {
  definePlugin,
  type PluginContext,
} from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";

perLanguageStorageSuite();

const NOTES = "svct_notes";
/** Written in place: every save goes live, and is kept as a version. */
const SITE = "svct_site";
/** Each language published on its own, with drafts: a live language's save is held. */
const PAGE = "svct_page";
const LOCALES = ["en", "fr", "de"];

type Doc = Record<string, unknown>;

let current: TestNextly | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

/** A site, the plugin context it started, and a note for the plugin to read. */
async function boot(
  dialect: TestDialect,
  { languages }: { languages: boolean }
): Promise<{ t: TestNextly; ctx: PluginContext; note: string }> {
  let ctx: PluginContext | undefined;
  const anyone = { read: () => true, update: () => true };
  current = await createTestNextly({
    dialect,
    ...(languages
      ? { localization: { locales: LOCALES, defaultLocale: "en" } }
      : {}),
    plugins: [
      definePlugin({
        name: "@test/single-version-in-a-callers-transaction",
        version: "1.0.0",
        nextly: ">=0.0.0",
        init(captured) {
          ctx = captured;
        },
      }),
    ],
    collections: [
      defineCollection({
        slug: NOTES,
        access: { create: () => true, read: () => true },
        fields: [text({ name: "title" })],
      }),
    ],
    singles: [
      defineSingle({
        slug: SITE,
        localized: languages,
        versions: true,
        access: anyone,
        fields: [
          text({ name: "title", localized: languages }),
          text({ name: "tagline", localized: false }),
        ],
      }),
      defineSingle({
        slug: PAGE,
        localized: languages,
        status: true,
        versions: { drafts: true },
        access: { ...anyone, publish: () => true, unpublish: () => true },
        fields: [text({ name: "title", localized: languages })],
      }),
    ],
  });
  if (!ctx) throw new Error("the plugin never started");
  const made = (await current.nextly.create({
    collection: NOTES,
    overrideAccess: true,
    data: { title: "a note" },
  } as never)) as unknown as { item: { id: string | number } };
  return { t: current, ctx, note: String(made.item.id) };
}

/** A save of a Single by trusted code, in `locale` where one is named. */
function save(t: TestNextly, slug: string, data: Doc, locale?: string) {
  return t.nextly.updateSingle({
    slug,
    data,
    overrideAccess: true,
    ...(locale === undefined ? {} : { locale }),
  } as never);
}

/** The live Single in `locale`, no other language's text filling in. */
async function live(
  t: TestNextly,
  slug: string,
  locale?: string
): Promise<Doc> {
  return (await t.nextly.findSingle({
    slug,
    overrideAccess: true,
    ...(locale === undefined ? {} : { locale, fallbackLocale: false }),
  } as never)) as unknown as Doc;
}

/** How many versions and working drafts of the Single are stored. */
async function recorded(t: TestNextly, slug: string): Promise<number> {
  const rows = await t.adapter.select("nextly_versions", {
    where: {
      and: [
        { column: "scopeKind", op: "=", value: "single" },
        { column: "scopeSlug", op: "=", value: slug },
      ],
    },
  });
  return rows.length;
}

/**
 * A plugin's transaction that reads a note through a core service, waits while `meanwhile` commits
 * on another connection, then makes `then`. What `then` is refused with is caught inside: on
 * PostgreSQL the transaction then commits, and anything the refused save left would be stored; on
 * MySQL a save that fails inside a transaction ends it, and the transaction is refused with the
 * same error. Answers "saved" or the refusal.
 */
async function inAPluginsTransaction(
  { t, ctx, note }: { t: TestNextly; ctx: PluginContext; note: string },
  dialect: TestDialect,
  meanwhile: () => Promise<unknown>,
  then: () => Promise<unknown>
): Promise<unknown> {
  let opened!: () => void;
  const isOpen = new Promise<void>(resolve => (opened = resolve));
  let release!: () => void;
  const gate = new Promise<void>(resolve => (release = resolve));
  if (dialect === "mysql") {
    const adapter = t.adapter as unknown as {
      transaction(work: unknown, options?: object): Promise<unknown>;
    };
    const original = adapter.transaction.bind(adapter);
    vi.spyOn(adapter, "transaction").mockImplementationOnce((work, options) =>
      original(work, { ...options, isolationLevel: "repeatable read" })
    );
  }
  const done = ctx.db.transaction(async () => {
    await ctx.services.collections.findEntryById(NOTES, note, {
      as: "system",
    });
    // The snapshot is taken here at the latest, by a plain read known to run on the transaction.
    await t.adapter.transaction((tx: { getDrizzle(): unknown }) =>
      storedEpochRevision(t.adapter, tx)
    );
    opened();
    await gate;
    return then().then(
      () => "saved",
      (error: unknown) => error
    );
  });
  // A transaction that fails before it opens the gate ends the wait too.
  await Promise.race([isOpen, done]);
  await meanwhile();
  release();
  return done.catch((error: unknown) => error);
}

/** The refusal of an overwrite whose Single another writer saved: 409, and to be made again. */
function expectRefusedOverwrite(outcome: unknown): void {
  expect(outcome).toBeInstanceOf(NextlyError);
  expect(outcome).toMatchObject({ code: "CONFLICT", statusCode: 409 });
}

describe.each(getConfiguredTestDialects())(
  "a Single saved in its caller's transaction is judged by its version as committed (integration, %s)",
  dialect => {
    it.each([
      ["without languages", false, undefined],
      ["with languages", true, "en"],
    ] as const)(
      "saves an overwrite no other writer came before, %s",
      async (_name, languages, locale) => {
        const site = await boot(dialect, { languages });
        await save(site.t, SITE, { title: "first", _overwrite: true }, locale);

        const outcome = await inAPluginsTransaction(
          site,
          dialect,
          () => Promise.resolve(),
          () =>
            save(
              site.t,
              SITE,
              { title: "the plugin's", _overwrite: true },
              locale
            )
        );

        expect(outcome).toBe("saved");
        expect((await live(site.t, SITE, locale)).title).toBe("the plugin's");
      },
      60_000
    );

    it.skipIf(dialect === "sqlite").each([
      ["a Single without languages", false, undefined, "title"],
      ["a value every language shares", true, "en", "tagline"],
      ["the text of the language written", true, "en", "title"],
      ["the text of another language than the default", true, "fr", "title"],
    ] as const)(
      "judges an overwrite by what another writer saved after the transaction read, %s",
      async (_name, languages, locale, field) => {
        const site = await boot(dialect, { languages });
        const { t } = site;
        await save(
          t,
          SITE,
          { title: "first", tagline: "first", _overwrite: true },
          locale
        );

        let before = 0;
        const outcome = await inAPluginsTransaction(
          site,
          dialect,
          async () => {
            await save(
              t,
              SITE,
              { [field]: "another writer's", _overwrite: true },
              locale
            );
            before = await recorded(t, SITE);
          },
          () =>
            save(t, SITE, { [field]: "the plugin's", _overwrite: true }, locale)
        );

        if (dialect === "mysql") {
          expectRefusedOverwrite(outcome);
          expect((await live(t, SITE, locale))[field]).toBe("another writer's");
          expect(await recorded(t, SITE)).toBe(before);
        } else {
          expect(outcome).toBe("saved");
          expect((await live(t, SITE, locale))[field]).toBe("the plugin's");
        }
      },
      60_000
    );

    // French is live, so a save of it that names no status is held as a draft. It writes no
    // translation row, so its language is judged by the comparison under the row lock alone.
    it.skipIf(dialect === "sqlite")(
      "refuses a held save at a version another writer's save of its language left behind",
      async () => {
        const site = await boot(dialect, { languages: true });
        const { t } = site;
        for (const locale of ["en", "fr"]) {
          await save(
            t,
            PAGE,
            { title: locale, status: "published", _overwrite: true },
            locale
          );
        }
        const version = (await live(t, PAGE, "fr"))[DOCUMENT_VERSION_KEY];

        let before = 0;
        const outcome = await inAPluginsTransaction(
          site,
          dialect,
          async () => {
            await save(
              t,
              PAGE,
              { title: "deux", status: "published", _overwrite: true },
              "fr"
            );
            before = await recorded(t, PAGE);
          },
          () =>
            save(
              t,
              PAGE,
              { title: "the plugin's", [DOCUMENT_VERSION_KEY]: version },
              "fr"
            )
        );

        expect(outcome).toBeInstanceOf(NextlyError);
        expect(outcome).toMatchObject({
          code: "STALE_VERSION",
          statusCode: 409,
        });
        expect((await live(t, PAGE, "fr")).title).toBe("deux");
        expect(await recorded(t, PAGE)).toBe(before);
      },
      60_000
    );
  }
);
