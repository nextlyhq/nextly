/**
 * The per-language overview (`_translations`) of a document whose language holds text only in a
 * top-level component: the component's instances are rows of their own tables, and each
 * language's text of one is on the component's own translation table, so the language is
 * translated though the document's own translation row holds nothing — and out of date once the
 * default language's component text is written after it. Read on a collection entry and on a
 * Single, on every configured dialect.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { sql, type SQL } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  text,
} from "../../../config";
import { container } from "../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { TRANSLATION_PROVENANCE_TABLE } from "../../../schemas/translation-provenance";
import type { CollectionsHandler } from "../../../services/collections-handler";
import type { SingleEntryService } from "../../../services/singles/single-entry-service";
import type { LocaleTranslationMeta } from "../companion-join";

// Each test boots its own site, which on MySQL alone takes most of the default 30 seconds.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

let t: TestNextly | undefined;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

async function boot(dialect: TestDialect): Promise<void> {
  t = await createTestNextly({
    dialect,
    localization: { locales: ["en", "es", "fr"], defaultLocale: "en" },
    fieldGroups: [
      defineFieldGroup({
        slug: "clo_seo",
        localized: true,
        fields: [text({ name: "metaTitle" })],
      }),
    ],
    collections: [
      defineCollection({
        slug: "clo_pages",
        localized: true,
        fields: [
          text({ name: "title", localized: true }),
          fieldGroup({ name: "seo", component: "clo_seo" }),
        ],
      }),
    ],
    singles: [
      defineSingle({
        slug: "clo_home",
        localized: true,
        fields: [
          text({ name: "title", localized: true }),
          fieldGroup({ name: "seo", component: "clo_seo" }),
        ],
      }),
    ],
  });
}

const handler = () => container.get<CollectionsHandler>("collectionsHandler");
const singles = () => container.get<SingleEntryService>("singleEntryService");

type Document = { kind: "collection"; id: string } | { kind: "single" };

/** The document, written in English with its title and its component's text. */
async function made(kind: Document["kind"]): Promise<Document> {
  const data = { title: "A page", seo: { metaTitle: "Meta" } };
  if (kind === "single") {
    const saved = await singles().update(
      "clo_home",
      { ...data, _overwrite: true },
      { overrideAccess: true, locale: "en" }
    );
    expect(saved).toMatchObject({ success: true });
    return { kind };
  }
  const created = (await t!.nextly.create({
    collection: "clo_pages",
    locale: "en",
    data,
  } as never)) as unknown as { item: { id: string } };
  return { kind, id: created.item.id };
}

/** A person's save of `data` in `locale`. */
async function save(
  document: Document,
  locale: string,
  data: Record<string, unknown>
): Promise<void> {
  const as = { overrideAccess: true, locale, user: { id: "ann" } };
  const body = { ...data, _overwrite: true };
  const saved =
    document.kind === "single"
      ? await singles().update("clo_home", body, as)
      : await handler().updateEntry(
          { collectionName: "clo_pages", entryId: document.id, ...as },
          body
        );
  expect(saved, JSON.stringify(saved)).toMatchObject({ success: true });
}

/** The document's per-language overview, as the admin reads it. */
async function overviewOf(
  document: Document
): Promise<Record<string, LocaleTranslationMeta>> {
  const read =
    document.kind === "single"
      ? await singles().get("clo_home", {
          overrideAccess: true,
          translationStatus: true,
        })
      : await handler().getEntry({
          collectionName: "clo_pages",
          entryId: document.id,
          translationStatus: true,
          overrideAccess: true,
        });
  expect(read.success, JSON.stringify(read)).toBe(true);
  return (read.data as Record<string, unknown>)._translations as Record<
    string,
    LocaleTranslationMeta
  >;
}

const SITES = getConfiguredTestDialects().flatMap(dialect =>
  (["collection", "single"] as const).map(kind => ({ dialect, kind }))
);

describe("the language overview of a document translated only in a top-level component", () => {
  it.each(SITES)(
    "$kind ($dialect): reads a language whose only text is the component's as translated, and stale once the default language's text moves",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind);

      // Spanish holds the component's text alone; its own translation row holds no title.
      await save(document, "es", { seo: { metaTitle: "Meta es" } });
      const translated = await overviewOf(document);
      expect(translated.en.translated).toBe(true);
      expect(translated.es.translated).toBe(true);
      // CONTROL: French holds nothing anywhere.
      expect(translated.fr.translated).toBe(false);
      // Written after the English: not out of date.
      expect(translated.es.stale).toBeUndefined();

      // A second later, so the English change is written after the Spanish on a dialect whose
      // timestamps keep whole seconds.
      await new Promise(resolve => setTimeout(resolve, 1100));
      await save(document, "en", { seo: { metaTitle: "Meta, changed" } });
      const moved = await overviewOf(document);
      expect(moved.es.translated).toBe(true);
      expect(moved.es.stale).toBe(true);
      // Nothing to be out of date in French, and the source is never out of date against itself.
      expect(moved.fr.stale).toBeUndefined();
      expect(moved.en.stale).toBeUndefined();
    }
  );
});

/** A collection entry's id. */
const idOf = (document: Document): string | undefined =>
  document.kind === "collection" ? document.id : undefined;

/** The ids of the collection's entries the list's language filter keeps for `state` in Spanish. */
async function listedInSpanish(
  state: "translated" | "missing" | "stale"
): Promise<string[]> {
  const answer = await handler().listEntries({
    collectionName: "clo_pages",
    where: { _translated: { locale: "es", state } },
    overrideAccess: true,
    limit: 50,
  } as never);
  expect(answer.success, JSON.stringify(answer)).toBe(true);
  return (answer.data as { docs: { id: string }[] }).docs
    .map(doc => doc.id)
    .sort();
}

describe.each(getConfiguredTestDialects())(
  "the language filter of a collection translated only in a top-level component (%s)",
  dialect => {
    // Broken by the filter reading the entry's own translation rows alone, as it did: the entry
    // whose Spanish is only its component's text was listed as not translated, while its overview
    // read it as translated.
    it("lists an entry whose only Spanish text is its component's as translated, as its overview reads it", async () => {
      await boot(dialect);
      const inComponent = await made("collection");
      // Spanish holds the component's text alone; the entry's own translation row holds no title.
      await save(inComponent, "es", { seo: { metaTitle: "Meta es" } });
      // CONTROL: an entry with no Spanish anywhere.
      const untouched = await made("collection");
      expect((await overviewOf(inComponent)).es.translated).toBe(true);
      expect((await overviewOf(untouched)).es.translated).toBe(false);

      expect(await listedInSpanish("translated")).toEqual([idOf(inComponent)]);
      expect(await listedInSpanish("missing")).toEqual([idOf(untouched)]);
    });
  }
);

/** A second later: the next write's stamp is later even where a dialect keeps whole seconds. */
const aSecondLater = () => new Promise(resolve => setTimeout(resolve, 1100));

/** Runs a statement that returns no rows, as each driver takes one. */
async function run(dialect: TestDialect, statement: SQL): Promise<void> {
  const db = t!.adapter.getDrizzle<{
    run(query: SQL): unknown;
    execute(query: SQL): Promise<unknown>;
  }>();
  if (dialect === "sqlite") await db.run(statement);
  else await db.execute(statement);
}

/**
 * The entry's language as written before origins were recorded: its provenance records gone, so
 * its stamps alone judge it.
 */
async function forgetOrigins(
  dialect: TestDialect,
  document: Document,
  locale: string
): Promise<void> {
  await run(
    dialect,
    sql`DELETE FROM ${sql.identifier(TRANSLATION_PROVENANCE_TABLE)} WHERE ${sql.identifier("scope_slug")} = ${"clo_pages"} AND ${sql.identifier("entry_id")} = ${idOf(document)} AND ${sql.identifier("locale")} = ${locale}`
  );
}

/** The entry's own translation row in `locale` removed: the language's own stamp is then NULL. */
async function dropOwnRow(
  dialect: TestDialect,
  document: Document,
  locale: string
): Promise<void> {
  await run(
    dialect,
    sql`DELETE FROM ${sql.identifier("dc_clo_pages_locales")} WHERE ${sql.identifier("_parent")} = ${idOf(document)} AND ${sql.identifier("_locale")} = ${locale}`
  );
}

describe.each(getConfiguredTestDialects())(
  "the stale filter of a collection translated in a top-level component (%s)",
  dialect => {
    // Broken by the stale arm reading the entry's own translation rows alone, as it did: the
    // entry whose Spanish is only its component's text was never listed as stale, while its
    // overview read it as stale.
    it("lists an entry whose only Spanish text is its component's as stale once the English component text moves, as its overview reads it", async () => {
      await boot(dialect);
      const inComponent = await made("collection");
      await save(inComponent, "es", { seo: { metaTitle: "Meta es" } });
      // CONTROL: an entry with no Spanish anywhere, which nothing can be stale in.
      const untouched = await made("collection");
      expect((await overviewOf(inComponent)).es.stale).toBeUndefined();
      expect(await listedInSpanish("stale")).toEqual([]);

      await aSecondLater();
      await save(inComponent, "en", { seo: { metaTitle: "Meta, changed" } });
      expect((await overviewOf(inComponent)).es.stale).toBe(true);
      expect((await overviewOf(untouched)).es.stale).toBeUndefined();
      expect(await listedInSpanish("stale")).toEqual([idOf(inComponent)]);
    });

    // The target's own stamp NULL: Spanish has no row of its own, only its component's text, and
    // the English row moves after it. Broken by the stale arm asking for the Spanish row itself.
    it("lists an entry stale whose Spanish has no row of its own once the English row moves after its component text", async () => {
      await boot(dialect);
      const document = await made("collection");
      await save(document, "es", { seo: { metaTitle: "Meta es" } });
      await forgetOrigins(dialect, document, "es");
      await dropOwnRow(dialect, document, "es");

      await aSecondLater();
      await save(document, "en", { title: "A page, changed" });
      const overview = await overviewOf(document);
      expect(overview.es.translated).toBe(true);
      expect(overview.es.stale).toBe(true);
      expect(await listedInSpanish("stale")).toEqual([idOf(document)]);
    });

    // The source's own stamp NULL: English has no row of its own, and its component text moves
    // after the Spanish row; Spanish has no component text, so its component stamp is NULL too.
    // Broken by the stale arm reading the entry's own rows alone, which see no English row.
    it("lists an entry stale whose English has no row of its own once the English component text moves after the Spanish row", async () => {
      await boot(dialect);
      const document = await made("collection");
      await save(document, "es", { title: "Una página" });
      await forgetOrigins(dialect, document, "es");

      await aSecondLater();
      await save(document, "en", { seo: { metaTitle: "Meta, changed" } });
      await dropOwnRow(dialect, document, "en");
      expect((await overviewOf(document)).es.stale).toBe(true);
      expect(await listedInSpanish("stale")).toEqual([idOf(document)]);
    });

    // An entry with no component text is judged by its own rows alone, exactly as before.
    it("judges an entry with no component text by its own rows alone", async () => {
      await boot(dialect);
      const created = (await t!.nextly.create({
        collection: "clo_pages",
        locale: "en",
        data: { title: "A page" },
      } as never)) as unknown as { item: { id: string } };
      const document: Document = { kind: "collection", id: created.item.id };
      await save(document, "es", { title: "Una página" });
      await forgetOrigins(dialect, document, "es");
      expect((await overviewOf(document)).es.stale).toBeUndefined();
      expect(await listedInSpanish("stale")).toEqual([]);

      await aSecondLater();
      await save(document, "en", { title: "A page, changed" });
      expect((await overviewOf(document)).es.stale).toBe(true);
      expect(await listedInSpanish("stale")).toEqual([idOf(document)]);
    });

    // The direction: Spanish component text written after every English text is up to date.
    it("does not list an entry whose Spanish component text is newer than its English text", async () => {
      await boot(dialect);
      const document = await made("collection");
      await aSecondLater();
      await save(document, "es", { seo: { metaTitle: "Meta es" } });
      await forgetOrigins(dialect, document, "es");
      await dropOwnRow(dialect, document, "es");
      const overview = await overviewOf(document);
      expect(overview.es.translated).toBe(true);
      expect(overview.es.stale).toBeUndefined();
      expect(await listedInSpanish("stale")).toEqual([]);
    });
  }
);

/**
 * A site whose collection and Single keep no translatable text of their own, only their
 * component's: neither has a translation table, so the overview is read from the component alone.
 */
async function bootComponentOnly(dialect: TestDialect): Promise<void> {
  t = await createTestNextly({
    dialect,
    localization: { locales: ["en", "es", "fr"], defaultLocale: "en" },
    fieldGroups: [
      defineFieldGroup({
        slug: "clo_seo",
        localized: true,
        fields: [text({ name: "metaTitle" })],
      }),
    ],
    collections: [
      defineCollection({
        slug: "clo_bare_pages",
        localized: true,
        fields: [
          text({ name: "code", localized: false }),
          fieldGroup({ name: "seo", component: "clo_seo" }),
        ],
      }),
    ],
    singles: [
      defineSingle({
        slug: "clo_bare_home",
        localized: true,
        fields: [
          text({ name: "code", localized: false }),
          fieldGroup({ name: "seo", component: "clo_seo" }),
        ],
      }),
    ],
  });
}

/** The component-only document, written in English with its shared code and its component's text. */
async function madeBare(kind: Document["kind"]): Promise<Document> {
  const data = { code: "a-1", seo: { metaTitle: "Meta" } };
  if (kind === "single") {
    const saved = await singles().update(
      "clo_bare_home",
      { ...data, _overwrite: true },
      { overrideAccess: true, locale: "en" }
    );
    expect(saved).toMatchObject({ success: true });
    return { kind };
  }
  const created = (await t!.nextly.create({
    collection: "clo_bare_pages",
    locale: "en",
    data,
  } as never)) as unknown as { item: { id: string } };
  return { kind, id: created.item.id };
}

/** A person's save of the component-only document's `data` in `locale`. */
async function saveBare(
  document: Document,
  locale: string,
  data: Record<string, unknown>
): Promise<void> {
  const as = { overrideAccess: true, locale, user: { id: "ann" } };
  const body = { ...data, _overwrite: true };
  const saved =
    document.kind === "single"
      ? await singles().update("clo_bare_home", body, as)
      : await handler().updateEntry(
          { collectionName: "clo_bare_pages", entryId: document.id, ...as },
          body
        );
  expect(saved, JSON.stringify(saved)).toMatchObject({ success: true });
}

/** The component-only document's per-language overview, as the admin reads it. */
async function overviewOfBare(
  document: Document
): Promise<Record<string, LocaleTranslationMeta>> {
  const read =
    document.kind === "single"
      ? await singles().get("clo_bare_home", {
          overrideAccess: true,
          translationStatus: true,
        })
      : await handler().getEntry({
          collectionName: "clo_bare_pages",
          entryId: document.id,
          translationStatus: true,
          overrideAccess: true,
        });
  expect(read.success, JSON.stringify(read)).toBe(true);
  const overview = (read.data as Record<string, unknown>)._translations as
    | Record<string, LocaleTranslationMeta>
    | undefined;
  // Broken by the overview returning before it is built for an entity with no translation table
  // of its own, as it did: the read carried no overview at all.
  expect(overview, "the read carries a language overview").toBeDefined();
  return overview!;
}

describe("the language overview of a document whose only translatable text is a top-level component's", () => {
  it.each(SITES)(
    "$kind ($dialect): reads each language from the component alone, and Spanish stale once the English text moves",
    async ({ dialect, kind }) => {
      await bootComponentOnly(dialect);
      const document = await madeBare(kind);

      const untranslated = await overviewOfBare(document);
      expect(untranslated.en.translated).toBe(true);
      expect(untranslated.es.translated).toBe(false);
      expect(untranslated.fr.translated).toBe(false);

      await saveBare(document, "es", { seo: { metaTitle: "Meta es" } });
      const translated = await overviewOfBare(document);
      expect(translated.en.translated).toBe(true);
      expect(translated.es.translated).toBe(true);
      // CONTROL: French holds nothing anywhere.
      expect(translated.fr.translated).toBe(false);
      // Written after the English: not out of date.
      expect(translated.es.stale).toBeUndefined();

      // A second later, so the English change is written after the Spanish on a dialect whose
      // timestamps keep whole seconds.
      await aSecondLater();
      await saveBare(document, "en", { seo: { metaTitle: "Meta, changed" } });
      const moved = await overviewOfBare(document);
      expect(moved.es.translated).toBe(true);
      expect(moved.es.stale).toBe(true);
      // Nothing to be out of date in French, and the source is never out of date against itself.
      expect(moved.fr.stale).toBeUndefined();
      expect(moved.en.stale).toBeUndefined();
    }
  );
});
