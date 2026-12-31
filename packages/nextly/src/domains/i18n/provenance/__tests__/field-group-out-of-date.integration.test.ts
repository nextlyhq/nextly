/**
 * A field group's text in a language other than the default is judged out of date by its own
 * record, in the translation queue, the worklist's stale tab and the language overview's badges
 * (`_translations`), whatever the rest of its document's language says: a save of the document's
 * other fields neither clears it nor hides it, and a save of the text itself clears it. A text
 * written before records existed stays out of date across a partial save of its language, as a
 * top-level field written then does, until it is saved itself.
 *
 * Each case runs for a collection entry and a Single, on the earlier storage layout and on the
 * per-language one every installation runs.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { sql, type SQL } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../auth/middleware", async importActual => {
  const actual =
    await importActual<typeof import("../../../../auth/middleware")>();
  return {
    ...actual,
    // The queue and the worklist are asked by one signed-in person, whose
    // read grants are set below.
    requireAuthentication: vi.fn(async () => ({
      userId: "u1",
      userEmail: "u@x.test",
      userName: "U",
      authMethod: "session" as const,
      permissions: [] as string[],
      claims: {},
    })),
  };
});

import { userWhoMay } from "../../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  text,
} from "../../../../config";
import { container } from "../../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { TRANSLATION_PROVENANCE_TABLE } from "../../../../schemas/translation-provenance";
import type { CollectionsHandler } from "../../../../services/collections-handler";
import type { SingleEntryService } from "../../../../services/singles/single-entry-service";
import type { LocaleTranslationMeta } from "../../companion-join/translation-status";

// Each test boots its own site, which on MySQL alone takes most of the default 30 seconds.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const COLLECTION = "fgod_pages";
const SINGLE = "fgod_home";

let t: TestNextly | undefined;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

type Layout = "earlier" | "perLanguage";

async function boot(dialect: TestDialect, layout: Layout): Promise<void> {
  t = await createTestNextly({
    dialect,
    // A boot asking for per-language storage gets it in a file on the earlier layout.
    ...(layout === "perLanguage" ? { perLanguageStorage: true } : {}),
    localization: { locales: ["en", "es", "fr"], defaultLocale: "en" },
    fieldGroups: [
      // A single field group holding one text.
      defineFieldGroup({
        slug: "fgod_seo",
        localized: true,
        fields: [text({ name: "metaTitle" })],
      }),
      // A repeatable one, whose instances each hold a text of their own.
      defineFieldGroup({
        slug: "fgod_feature",
        localized: true,
        fields: [text({ name: "label" })],
      }),
    ],
    collections: [
      defineCollection({
        slug: COLLECTION,
        localized: true,
        access: { read: () => true },
        fields: [
          text({ name: "title", localized: true }),
          fieldGroup({ name: "seo", component: "fgod_seo" }),
          fieldGroup({
            name: "features",
            component: "fgod_feature",
            repeatable: true,
          }),
        ],
      }),
    ],
    singles: [
      defineSingle({
        slug: SINGLE,
        localized: true,
        fields: [
          text({ name: "title", localized: true }),
          fieldGroup({ name: "seo", component: "fgod_seo" }),
          fieldGroup({
            name: "features",
            component: "fgod_feature",
            repeatable: true,
          }),
        ],
      }),
    ],
  });
  await userWhoMay(t, "u1", "read", [COLLECTION, SINGLE]);
}

const handler = () => container.get<CollectionsHandler>("collectionsHandler");
const singles = () => container.get<SingleEntryService>("singleEntryService");

type Document = { kind: "collection"; id: string } | { kind: "single" };

const slugOf = (document: Document): string =>
  document.kind === "single" ? SINGLE : COLLECTION;

/** The document, written in English: its title, its field group's text and one feature. */
async function made(kind: Document["kind"]): Promise<Document> {
  const data = {
    title: "A page",
    seo: { metaTitle: "Meta" },
    features: [{ label: "Fast" }],
  };
  if (kind === "single") {
    const saved = await singles().update(
      SINGLE,
      { ...data, _overwrite: true },
      { overrideAccess: true, locale: "en" }
    );
    expect(saved, JSON.stringify(saved)).toMatchObject({ success: true });
    return { kind };
  }
  const created = (await t!.nextly.create({
    collection: COLLECTION,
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
  const as = { overrideAccess: true, locale, user: { id: "u1" } };
  const body = { ...data, _overwrite: true };
  const saved =
    document.kind === "single"
      ? await singles().update(SINGLE, body, as)
      : await handler().updateEntry(
          { collectionName: COLLECTION, entryId: document.id, ...as },
          body
        );
  expect(saved, JSON.stringify(saved)).toMatchObject({ success: true });
}

/** The saved id of the document's one feature instance, as read in English. */
async function featureId(document: Document): Promise<string> {
  const as = { overrideAccess: true, locale: "en" };
  const read =
    document.kind === "single"
      ? await singles().get(SINGLE, as)
      : await handler().getEntry({
          collectionName: COLLECTION,
          entryId: document.id,
          ...as,
        });
  const features = (read.data as { features: { id: string }[] }).features;
  expect(features).toHaveLength(1);
  return features[0].id;
}

/** The document's per-language overview, as the admin's badges read it. */
async function overviewOf(
  document: Document
): Promise<Record<string, LocaleTranslationMeta>> {
  const read =
    document.kind === "single"
      ? await singles().get(SINGLE, {
          overrideAccess: true,
          translationStatus: true,
        })
      : await handler().getEntry({
          collectionName: COLLECTION,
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

interface QueueField {
  name: string;
  state: string;
  origin?: string;
  sourceLocale?: string;
}

/** A document as the queue's answer lists it. */
interface QueueItem {
  collection: string;
  id: string;
  fields: QueueField[];
  units?: { path: string; state: string; origin?: string }[];
}

/** The document as the translation queue lists it for out-of-date work in Spanish, if it does. */
async function queueItemInSpanish(
  document: Document
): Promise<QueueItem | undefined> {
  const { getTranslationQueue } = await import(
    "../../../../api/translation-queue"
  );
  const res = await getTranslationQueue(
    new Request("http://t/api/translations/fields?locale=es&state=outOfDate")
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    items: QueueItem[];
    meta: { notConsulted?: string[] };
  };
  // Every source answered: a source left unconsulted would list nothing for a wrong reason.
  expect(body.meta.notConsulted ?? []).toEqual([]);
  return body.items.find(
    each =>
      each.collection === slugOf(document) &&
      (document.kind === "single" || each.id === document.id)
  );
}

/**
 * The fields the queue lists for the document as out-of-date work in Spanish, by name; none
 * where the document is not listed.
 */
async function queuedInSpanish(document: Document): Promise<QueueField[]> {
  const item = await queueItemInSpanish(document);
  return (item?.fields ?? [])
    .map(({ name, state, origin, sourceLocale }) => ({
      name,
      state,
      ...(origin === undefined ? {} : { origin }),
      ...(sourceLocale === undefined ? {} : { sourceLocale }),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The texts the queue lists for the document as out-of-date work in Spanish, each by its path
 * with where it came from: a field listed for its texts' records carries no origin of its own.
 */
async function textsQueuedInSpanish(
  document: Document
): Promise<{ path: string; state: string; origin?: string }[]> {
  const item = await queueItemInSpanish(document);
  return (item?.units ?? [])
    .map(({ path, state, origin }) => ({ path, state, origin }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** Whether the worklist's stale tab lists the document in Spanish. */
async function staleInSpanish(document: Document): Promise<boolean> {
  const { getTranslationWorklist } = await import(
    "../../../../api/translations"
  );
  const res = await getTranslationWorklist(
    new Request("http://t/api/translations?locale=es&state=stale")
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    items: { collection: string; id: string }[];
    meta: { notConsulted?: string[]; unanswerable?: string[] };
  };
  expect(body.meta.notConsulted ?? []).toEqual([]);
  expect(body.meta.unanswerable ?? []).toEqual([]);
  return body.items.some(
    each =>
      each.collection === slugOf(document) &&
      (document.kind === "single" || each.id === document.id)
  );
}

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
 * The document's language as written before origins were recorded: its records gone, so only
 * its stamps can judge it. One document of each kind is made per test, so the slug names it.
 */
async function forgetOrigins(
  dialect: TestDialect,
  document: Document,
  locale: string
): Promise<void> {
  await run(
    dialect,
    sql`DELETE FROM ${sql.identifier(TRANSLATION_PROVENANCE_TABLE)} WHERE ${sql.identifier("scope_slug")} = ${slugOf(document)} AND ${sql.identifier("locale")} = ${locale}`
  );
}

/** The document's records in `locale`, by path, live and draft alike. */
async function recordedPaths(
  document: Document,
  locale: string
): Promise<string[]> {
  const rows = await t!.adapter.select<{
    scopeSlug: string;
    entryId: string;
    locale: string;
    fieldPath: string;
  }>(TRANSLATION_PROVENANCE_TABLE);
  return rows
    .filter(
      row =>
        row.scopeSlug === slugOf(document) &&
        row.locale === locale &&
        (document.kind === "single" || row.entryId === document.id)
    )
    .map(row => row.fieldPath)
    .sort();
}

const SITES = getConfiguredTestDialects().flatMap(dialect =>
  (["collection", "single"] as const).flatMap(kind =>
    (["earlier", "perLanguage"] as const).map(layout => ({
      dialect,
      kind,
      layout,
    }))
  )
);

/**
 * The document translated into Spanish by a person, field group texts included; then the English
 * field group texts move; then the Spanish title alone is saved again, so the language's own
 * stamp is newer than its source's while its field group texts were made from an older one.
 */
async function fieldGroupBehindTitleCurrent(
  kind: Document["kind"]
): Promise<{ document: Document; id: string }> {
  const document = await made(kind);
  const id = await featureId(document);
  await save(document, "es", {
    title: "Una página",
    seo: { metaTitle: "Meta es" },
    features: [{ id, label: "Rápido" }],
  });
  await aSecondLater();
  await save(document, "en", {
    seo: { metaTitle: "Meta, changed" },
    features: [{ id, label: "Quick" }],
  });
  await aSecondLater();
  await save(document, "es", { title: "Una página, otra vez" });
  return { document, id };
}

describe("a field group's text judged out of date by its own record", () => {
  // Broken by the overview's per-field answer keeping a text's record only beside a record of its
  // top-level field, which a field group has none of: the queue then judged the field group by
  // its document's language as a whole, and that reads current once the title is saved.
  it.each(SITES)(
    "$kind ($dialect, $layout): lists it in the queue, the stale tab and the badges once its source moves, though the rest of its language is saved after",
    async ({ dialect, kind, layout }) => {
      await boot(dialect, layout);
      const { document, id } = await fieldGroupBehindTitleCurrent(kind);

      const overview = await overviewOf(document);
      expect(overview.es.fields?.seo?.outOfDate).toBe(true);
      expect(overview.es.fields?.features?.outOfDate).toBe(true);
      // The title was saved after its source: current by its own record.
      expect(overview.es.fields?.title?.outOfDate).toBe(false);
      expect(overview.es.stale).toBe(true);
      expect(await staleInSpanish(document)).toBe(true);
      expect(await queuedInSpanish(document)).toEqual([
        { name: "features", state: "outOfDate" },
        { name: "seo", state: "outOfDate" },
      ]);
      expect(await textsQueuedInSpanish(document)).toEqual([
        {
          path: `features#${id}.label`,
          state: "outOfDate",
          origin: "person",
        },
        { path: "seo#.metaTitle", state: "outOfDate", origin: "person" },
      ]);
      // CONTROL: French was never written, so nothing of it is out of date.
      expect(overview.fr.stale).toBeUndefined();
    }
  );

  it.each(SITES)(
    "$kind ($dialect, $layout): clears it once the text itself is saved, and judges each field group alone",
    async ({ dialect, kind, layout }) => {
      await boot(dialect, layout);
      const { document } = await fieldGroupBehindTitleCurrent(kind);
      // CONTROL: both field groups are out-of-date work before either is saved.
      expect((await queuedInSpanish(document)).map(f => f.name)).toEqual([
        "features",
        "seo",
      ]);

      await save(document, "es", { seo: { metaTitle: "Meta es, nuevo" } });
      const oneSaved = await overviewOf(document);
      expect(oneSaved.es.fields?.seo?.outOfDate).toBe(false);
      // The feature was not saved: it stays out of date on its own record.
      expect(oneSaved.es.fields?.features?.outOfDate).toBe(true);
      expect(oneSaved.es.stale).toBe(true);
      expect((await queuedInSpanish(document)).map(f => f.name)).toEqual([
        "features",
      ]);

      const id = await featureId(document);
      await save(document, "es", { features: [{ id, label: "Veloz" }] });
      const bothSaved = await overviewOf(document);
      expect(bothSaved.es.fields?.features?.outOfDate).toBe(false);
      expect(bothSaved.es.stale).not.toBe(true);
      expect(await staleInSpanish(document)).toBe(false);
      expect(await queuedInSpanish(document)).toEqual([]);
    }
  );
});

describe("a field group's text written before records existed", () => {
  /**
   * The document translated into Spanish, then its English moved, then the Spanish records
   * forgotten: its Spanish reads as written before origins were recorded, behind its source.
   */
  async function legacySpanishBehind(
    dialect: TestDialect,
    kind: Document["kind"],
    /** What of the English moves: the title with the field groups, or the field groups alone. */
    moved: "everything" | "fieldGroupsAlone"
  ): Promise<{ document: Document; id: string }> {
    const document = await made(kind);
    const id = await featureId(document);
    await save(document, "es", {
      title: "Una página",
      seo: { metaTitle: "Meta es" },
      features: [{ id, label: "Rápido" }],
    });
    await aSecondLater();
    await save(document, "en", {
      ...(moved === "everything" ? { title: "A page, changed" } : {}),
      seo: { metaTitle: "Meta, changed" },
      features: [{ id, label: "Quick" }],
    });
    await forgetOrigins(dialect, document, "es");
    // CONTROL: by its stamp, the whole language is behind before any partial save.
    expect((await overviewOf(document)).es.stale).toBe(true);
    await aSecondLater();
    return { document, id };
  }

  // Broken by the write-time pin taking the document's own fields and containers alone: the
  // partial save moved the stamp the field group's text was judged by, and nothing else held it.
  it.each(
    SITES.flatMap(site =>
      (["everything", "fieldGroupsAlone"] as const).map(moved => ({
        ...site,
        moved,
      }))
    )
  )(
    "$kind ($dialect, $layout, English moved $moved): keeps it out of date across a save of the title alone, until it is saved",
    async ({ dialect, kind, layout, moved }) => {
      await boot(dialect, layout);
      const { document, id } = await legacySpanishBehind(dialect, kind, moved);

      await save(document, "es", { title: "Una página, cambiada" });
      const afterTitle = await overviewOf(document);
      expect(afterTitle.es.stale).toBe(true);
      expect(await staleInSpanish(document)).toBe(true);
      // Made from a source that moved, of unknown origin: maybe out of date, not known to be.
      expect(await queuedInSpanish(document)).toEqual([
        {
          name: "features",
          state: "mayBeOutOfDate",
          origin: "unknown",
          sourceLocale: "en",
        },
        {
          name: "seo",
          state: "mayBeOutOfDate",
          origin: "unknown",
          sourceLocale: "en",
        },
      ]);

      await save(document, "es", {
        seo: { metaTitle: "Meta es, nuevo" },
        features: [{ id, label: "Veloz" }],
      });
      expect((await overviewOf(document)).es.stale).not.toBe(true);
      expect(await staleInSpanish(document)).toBe(false);
      expect(await queuedInSpanish(document)).toEqual([]);
    }
  );
});

describe("a default-language save of a field group's text", () => {
  it.each(SITES)(
    "$kind ($dialect, $layout): records the source its translations are judged against, and nothing for the other languages",
    async ({ dialect, kind, layout }) => {
      await boot(dialect, layout);
      const document = await made(kind);
      const id = await featureId(document);
      await save(document, "en", { seo: { metaTitle: "Meta, changed" } });

      expect(await recordedPaths(document, "en")).toEqual(
        expect.arrayContaining(["seo#.metaTitle", `features#${id}.label`])
      );
      expect(await recordedPaths(document, "es")).toEqual([]);
      expect(await recordedPaths(document, "fr")).toEqual([]);
    }
  );
});
