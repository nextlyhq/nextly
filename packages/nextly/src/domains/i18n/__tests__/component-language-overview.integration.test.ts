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
  state: "translated" | "missing"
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
