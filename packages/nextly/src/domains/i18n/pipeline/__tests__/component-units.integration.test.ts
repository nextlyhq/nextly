/**
 * The text of a component placed at the top level of a document, as units of translation work:
 * each text listed and addressable by the instance's saved id, its origin recorded when it is
 * saved in another language and read out of date when its source moves, the source text kept
 * beside it, and the same permission checks beside it as beside any other unit.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../../__tests__/fixtures/permission-holders";
import { resetSessionStandingForTests } from "../../../../auth/session/session-standing";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  text,
} from "../../../../config";
import { container } from "../../../../di/container";
import { definePlugin } from "../../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import type { CollectionService } from "../../../../services/collections";
import type { CollectionsHandler } from "../../../../services/collections-handler";
import type { SingleEntryService } from "../../../../services/singles/single-entry-service";
import { SOURCE_FINGERPRINT_MOVED } from "../../../../schemas/translation-provenance";
import { TRANSLATION_SOURCES_TABLE } from "../../../../schemas/translation-sources";
import { TRANSLATION_SUGGESTIONS_TABLE } from "../../../../schemas/translation-suggestions";
import { valueFingerprint } from "../../provenance/value-fingerprint";
import type { DocumentCaller, TranslatedDocument } from "../document-access";
import {
  acceptSuggestion,
  dismissSuggestion,
  submitSuggestion,
} from "../suggestions";
import { unitProvenancePath, type UnitAddress } from "../unit-address";
import { translationUnits } from "../units";

/** The collection branch of `TranslatedDocument`, whose entries carry an id. */
type CollectionDocument = Extract<TranslatedDocument, { kind: "collection" }>;

// Each test boots its own site, which on MySQL alone takes most of the default 30 seconds.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const PROVENANCE = "nextly_translation_provenance";

let t: TestNextly | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  resetSessionStandingForTests();
  await t?.destroy();
  t = undefined;
});

const notSpanish = ({ locale }: { locale?: string }) => locale !== "es";

async function boot(dialect: TestDialect): Promise<void> {
  t = await createTestNextly({
    dialect,
    localization: { locales: ["en", "es", "fr"], defaultLocale: "en" },
    fieldGroups: [
      // A single component holding one text.
      defineFieldGroup({
        slug: "cu_seo",
        localized: true,
        fields: [text({ name: "metaTitle" })],
      }),
      // A repeatable one, whose instances each hold a text of their own.
      defineFieldGroup({
        slug: "cu_feature",
        localized: true,
        fields: [
          text({ name: "label" }),
          // Each rule told the language the field is read or written in.
          text({ name: "guarded", access: { update: notSpanish } }),
        ],
      }),
      // A component whose text is one for every language: no unit lists it.
      defineFieldGroup({
        slug: "cu_plain",
        fields: [text({ name: "label", localized: false })],
      }),
    ],
    collections: [
      defineCollection({
        slug: "pages",
        localized: true,
        fields: [
          text({ name: "title", localized: true }),
          fieldGroup({ name: "seo", component: "cu_seo" }),
          fieldGroup({
            name: "features",
            component: "cu_feature",
            repeatable: true,
          }),
          fieldGroup({ name: "plain", component: "cu_plain" }),
        ],
      }),
      // Its only text is a top-level component's: it has no translation table
      // of its own.
      defineCollection({
        slug: "cu_seo_only",
        localized: true,
        fields: [fieldGroup({ name: "seo", component: "cu_seo" })],
      }),
      // One that keeps no text per language at all: its only component's text
      // is one for every language, so no `_translated` filter of it can be
      // answered.
      defineCollection({
        slug: "cu_shared_only",
        localized: true,
        fields: [fieldGroup({ name: "plain", component: "cu_plain" })],
      }),
    ],
    singles: [
      defineSingle({
        slug: "home",
        localized: true,
        fields: [
          text({ name: "title", localized: true }),
          fieldGroup({ name: "seo", component: "cu_seo" }),
          fieldGroup({
            name: "features",
            component: "cu_feature",
            repeatable: true,
          }),
        ],
      }),
    ],
  });
  await userWhoMay(t, "ann", "read", ["pages", "home"]);
  await grantTo(t, "ann", "update", ["pages", "home"]);
  // May read, and change nothing.
  await userWhoMay(t, "ben", "read", ["pages", "home"]);
}

const ANN: DocumentCaller = {
  user: { id: "ann", email: "ann@x.test", roles: [] },
};
const BEN: DocumentCaller = {
  user: { id: "ben", email: "ben@x.test", roles: [] },
};
const TRUSTED: DocumentCaller = { overrideAccess: true };

const handler = () => container.get<CollectionsHandler>("collectionsHandler");
const singles = () => container.get<SingleEntryService>("singleEntryService");

/** Every dialect, with a collection entry and with a Single. */
const SITES = getConfiguredTestDialects().flatMap(dialect =>
  (["collection", "single"] as const).map(kind => ({ dialect, kind }))
);

/** The document of one site kind, written in English. */
async function made(
  kind: "collection" | "single",
  data: Record<string, unknown>
): Promise<TranslatedDocument> {
  // The Single declares no `plain` field, so what both kinds share is what
  // either holds, and each kind's own fields travel with it alone.
  const { plain, ...shared } = data;
  if (kind === "single") {
    const as = { overrideAccess: true, locale: "en" };
    const saved = await singles().update(
      "home",
      { ...shared, _overwrite: true },
      as
    );
    expect(saved).toMatchObject({ success: true });
    return { kind, slug: "home" };
  }
  const created = (await t!.nextly.create({
    collection: "pages",
    locale: "en",
    data,
  } as never)) as unknown as { item: { id: string } };
  return { kind: "collection", slug: "pages", id: created.item.id };
}

/** The saved ids of the document's feature instances, in order, as read in `locale`. */
async function featureIds(
  document: TranslatedDocument,
  locale = "en"
): Promise<string[]> {
  const as = { overrideAccess: true, locale };
  const read =
    document.kind === "single"
      ? await singles().get(document.slug, as)
      : await handler().getEntry({
          collectionName: document.slug,
          entryId: document.id,
          ...as,
        });
  const rows = read.data as unknown as { features: { id: string }[] };
  return rows.features.map(row => row.id);
}

/** The document's unit paths, in the order they are listed. */
async function pathsOf(
  document: TranslatedDocument,
  caller: DocumentCaller = TRUSTED
): Promise<string[]> {
  const { units } = await translationUnits(document, caller, { locale: "es" });
  return units.map(unit => unit.path);
}

/** The unit at `path`. */
async function unitAt(
  document: TranslatedDocument,
  path: string,
  caller: DocumentCaller = TRUSTED
) {
  const { units } = await translationUnits(document, caller, { locale: "es" });
  const unit = units.find(each => each.path === path);
  expect(unit).toBeDefined();
  return unit as NonNullable<typeof unit>;
}

/** The records of the document's language, live before draft. */
async function recordsOf(
  document: TranslatedDocument,
  locale: string
): Promise<
  {
    fieldPath: string;
    partState: string;
    origin: string;
    sourceLocale: string | null;
    sourceFingerprint: string | null;
  }[]
> {
  const rows = await t!.adapter.select<{
    scopeSlug: string;
    entryId: string;
    locale: string;
    fieldPath: string;
    partState: string;
    origin: string;
    sourceLocale: string | null;
    sourceFingerprint: string | null;
  }>(PROVENANCE);
  return rows
    .filter(
      row =>
        row.scopeSlug === document.slug &&
        row.locale === locale &&
        (document.kind === "single" || row.entryId === document.id)
    )
    .sort((a, b) => b.partState.localeCompare(a.partState));
}

/**
 * The fingerprint the document's live record of `path` names in `locale`, or
 * none where it has no record.
 */
async function liveFingerprintOf(
  document: TranslatedDocument,
  locale: string,
  path: string
): Promise<string | undefined> {
  const rows = await t!.adapter.select<{
    scopeSlug: string;
    entryId: string;
    locale: string;
    fieldPath: string;
    partState: string;
    valueFingerprint: string;
  }>(PROVENANCE);
  return rows.find(
    row =>
      row.scopeSlug === document.slug &&
      row.locale === locale &&
      row.fieldPath === path &&
      row.partState === "live" &&
      (document.kind === "single" || row.entryId === document.id)
  )?.valueFingerprint;
}

/** The document's records whose path begins with `prefix`, in every language and part. */
async function recordsUnder(
  document: TranslatedDocument,
  prefix: string
): Promise<{ locale: string; partState: string; fieldPath: string }[]> {
  const rows = await t!.adapter.select<{
    scopeSlug: string;
    entryId: string;
    locale: string;
    partState: string;
    fieldPath: string;
  }>(PROVENANCE);
  return rows.filter(
    row =>
      row.scopeSlug === document.slug &&
      row.fieldPath.startsWith(prefix) &&
      (document.kind === "single" || row.entryId === document.id)
  );
}

/**
 * The document's suggestions for the texts of its component field, in every
 * language; with `row`, only those of that instance, which an address names.
 */
async function suggestionsOn(
  document: TranslatedDocument,
  field: string,
  row?: string
): Promise<unknown[]> {
  const rows = await t!.adapter.select<{
    scopeSlug: string;
    entryId: string;
    fieldPath: string;
    unitAddress: unknown;
  }>(TRANSLATION_SUGGESTIONS_TABLE);
  return rows.filter(
    suggestion =>
      suggestion.scopeSlug === document.slug &&
      suggestion.fieldPath === field &&
      (row === undefined ||
        JSON.stringify(suggestion.unitAddress).includes(row)) &&
      (document.kind === "single" || suggestion.entryId === document.id)
  );
}

/** A suggestion for one text of the document, made from its English value. */
function suggested(
  address: UnitAddress,
  value: string,
  from: string
): Parameters<typeof submitSuggestion>[2] {
  return {
    locale: "es",
    address,
    value,
    origin: "machine" as const,
    engine: "e1",
    sourceLocale: "en",
    sourceFingerprint: valueFingerprint(from),
  };
}

/**
 * The fingerprint the units list offers for `path`'s English text, as a translation page would
 * name it: what the text is stored as, which a component's own write may have tidied.
 */
async function offeredFingerprint(
  document: TranslatedDocument,
  path: string
): Promise<string> {
  const { units } = await translationUnits(document, TRUSTED, { locale: "es" });
  const fingerprint = units
    .find(each => each.path === path)
    ?.sources?.find(each => each.locale === "en")?.fingerprint;
  if (fingerprint === undefined) {
    throw new Error(`The unit ${path} offers no English source.`);
  }
  return fingerprint;
}

describe("translation units of a top-level component", () => {
  it.each(SITES)(
    "$kind: lists each text by the instance's id, in the order the fields stand in",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind, {
        title: "A page",
        seo: { metaTitle: " meta " },
        features: [{ label: "Fast" }, { label: "Small" }],
        plain: { label: "Shared" },
      });
      const ids = await featureIds(document);
      expect(await pathsOf(document)).toEqual([
        "title",
        // A text one step inside a component is spelled with the separator,
        // as a group's text beside the document's fields is (`seo#.metaTitle`).
        "seo#.metaTitle",
        `features#${ids[0]}.label`,
        `features#${ids[0]}.guarded`,
        `features#${ids[1]}.label`,
        `features#${ids[1]}.guarded`,
      ]);
      // The shared component's text is no unit: one value for every language.
      expect(await pathsOf(document)).not.toContain("plain#.label");
    }
  );

  it.each(SITES)(
    "$kind: records where a saved text came from, and reads it out of date once its source moves",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind, {
        title: "A page",
        seo: { metaTitle: " meta " },
        features: [{ label: "Fast" }],
      });
      const [id] = await featureIds(document);
      // The component's texts are saved in Spanish, made from their English ones.
      const seoId = await submitSuggestion(
        document,
        TRUSTED,
        suggested(
          [{ field: "seo" }, { field: "metaTitle" }],
          "título",
          " meta "
        )
      );
      await acceptSuggestion(document, ANN, { locale: "es", id: seoId });
      const open = await submitSuggestion(
        document,
        TRUSTED,
        suggested(
          [{ field: "features" }, { row: id }, { field: "label" }],
          "rápido",
          "Fast"
        )
      );
      await acceptSuggestion(document, ANN, { locale: "es", id: open });
      const saved = (await recordsOf(document, "es")).find(
        row =>
          row.fieldPath ===
          unitProvenancePath([
            { field: "features" },
            { row: id },
            { field: "label" },
          ])
      );
      expect(saved).toMatchObject({
        partState: "live",
        origin: "machine",
        sourceLocale: "en",
      });
      const unit = await unitAt(document, `features#${id}.label`);
      expect(unit.origin).toBe("machine");
      expect(unit.outOfDate).toBe(false);
      // The English source moves; the Spanish text reads out of date.
      await (document.kind === "single"
        ? singles().update(
            document.slug,
            {
              features: [{ id, label: "Quick" }],
              _overwrite: true,
            },
            { overrideAccess: true, locale: "en" }
          )
        : handler().updateEntry(
            {
              collectionName: document.slug,
              entryId: document.id,
              overrideAccess: true,
              locale: "en",
            },
            { features: [{ id, label: "Quick" }], _overwrite: true }
          ));
      const moved = await unitAt(document, `features#${id}.label`);
      expect(moved.outOfDate).toBe(true);
    }
  );

  it.each(SITES)(
    "$kind: keeps the source text a component translation was made from",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind, {
        title: "A page",
        seo: { metaTitle: " meta " },
      });
      // Made from the text as the page offers it, which the component's own
      // write may have tidied of its padding.
      const fingerprint = await offeredFingerprint(document, "seo#.metaTitle");
      const id = await submitSuggestion(document, TRUSTED, {
        locale: "es",
        address: [{ field: "seo" }, { field: "metaTitle" }],
        value: "título",
        origin: "machine",
        engine: "e1",
        sourceLocale: "en",
        sourceFingerprint: fingerprint,
      });
      await acceptSuggestion(document, ANN, { locale: "es", id });
      const kept = await t!.adapter.select<{
        fieldPath: string;
        sourceLocale: string;
      }>(TRANSLATION_SOURCES_TABLE);
      expect(kept).toContainEqual(
        expect.objectContaining({
          scopeSlug: document.slug,
          fieldPath: "seo#.metaTitle",
          sourceLocale: "en",
        })
      );
    }
  );

  // Broken by the component's own source reader decoding every column: a
  // plain text that reads as JSON was turned into the value it encodes, so
  // the source read back differed from the one the save recorded, and the
  // source text was not kept for later translations.
  it.each(SITES)(
    "$kind: keeps a component text that reads as JSON the text it was saved as",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind, {
        title: "A page",
        seo: { metaTitle: "[1, 2]" },
      });
      // The fingerprint the page offers is the one the save recorded: the
      // text, not the value it encodes.
      expect(await offeredFingerprint(document, "seo#.metaTitle")).toBe(
        valueFingerprint("[1, 2]")
      );
      // A translation made from it keeps the source text it was made from.
      const id = await submitSuggestion(document, TRUSTED, {
        locale: "es",
        address: [{ field: "seo" }, { field: "metaTitle" }],
        value: "título",
        origin: "machine",
        engine: "e1",
        sourceLocale: "en",
        sourceFingerprint: await offeredFingerprint(document, "seo#.metaTitle"),
      });
      await acceptSuggestion(document, ANN, { locale: "es", id });
      const kept = await t!.adapter.select<{
        fieldPath: string;
        sourceLocale: string;
      }>(TRANSLATION_SOURCES_TABLE);
      expect(kept).toContainEqual(
        expect.objectContaining({
          scopeSlug: document.slug,
          fieldPath: "seo#.metaTitle",
          sourceLocale: "en",
        })
      );
    }
  );

  it.each(SITES)(
    "$kind: refuses a person the checks refuse, and tells the rest what they may do",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind, {
        title: "A page",
        seo: { metaTitle: " meta " },
        features: [{ label: "Fast", guarded: "held" }],
      });
      const [id] = await featureIds(document);
      // A reader who may change nothing is told canEdit false, and is refused.
      for (const path of ["seo#.metaTitle", `features#${id}.label`]) {
        expect((await unitAt(document, path, BEN)).canEdit).toBe(false);
      }
      // A suggestion the reader may read is refused on its own id for lack of
      // edit access — not refused as unknown before that check is reached —
      // and stays open for the person who may act on it.
      const open = await submitSuggestion(
        document,
        TRUSTED,
        suggested(
          [{ field: "features" }, { row: id }, { field: "label" }],
          "rápido",
          "Fast"
        )
      );
      // The page offers it to the reader too, so the refusals below are the
      // edit-access check's, not the search for the suggestion's.
      expect(
        (await unitAt(document, `features#${id}.label`, BEN)).suggestion
      ).toMatchObject({ id: open });
      await expect(
        acceptSuggestion(document, BEN, { locale: "es", id: open })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        dismissSuggestion(document, BEN, { locale: "es", id: open })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await suggestionsOn(document, "features")).toHaveLength(1);
      // The control: the person who may change the text accepts it.
      await acceptSuggestion(document, ANN, { locale: "es", id: open });
      expect(await suggestionsOn(document, "features")).toEqual([]);
      // The field rule that refuses Spanish refuses the text in Spanish alone,
      // asked of the person it refuses, while the field beside it stays theirs.
      expect(
        (await unitAt(document, `features#${id}.guarded`, ANN)).canEdit
      ).toBe(false);
      expect(
        (await unitAt(document, `features#${id}.label`, ANN)).canEdit
      ).toBe(true);
    }
  );

  it.each(SITES)(
    "$kind: dismisses a suggestion for a component text",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind, {
        title: "A page",
        features: [{ label: "Fast" }],
      });
      const [id] = await featureIds(document);
      const open = await submitSuggestion(
        document,
        TRUSTED,
        suggested(
          [{ field: "features" }, { row: id }, { field: "label" }],
          "rápido",
          "Fast"
        )
      );
      await dismissSuggestion(document, ANN, { locale: "es", id: open });
      const left = await t!.adapter.select<{ id: string }>(
        "nextly_translation_suggestions"
      );
      expect(left).toHaveLength(0);
      const { units } = await translationUnits(document, TRUSTED, {
        locale: "es",
      });
      expect(
        units.find(each => each.path === `features#${id}.label`)?.suggestion
      ).toBeNull();
    }
  );

  it.each(SITES)(
    "$kind: records the text of an instance a save adds, by the id it is saved with",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind, {
        title: "A page",
        features: [{ label: "Fast" }],
      });
      const [first] = await featureIds(document);
      // A Spanish save adds an instance the write gives its id.
      const as = { overrideAccess: true, locale: "es", user: { id: "ann" } };
      const body = {
        features: [{ id: first, label: "rápido" }, { label: "nuevo" }],
        _overwrite: true,
      };
      const saved =
        document.kind === "single"
          ? await singles().update(document.slug, body, as)
          : await handler().updateEntry(
              { collectionName: document.slug, entryId: document.id, ...as },
              body
            );
      expect(saved).toMatchObject({ success: true });
      const ids = await featureIds(document, "es");
      const added = ids.find(each => each !== first);
      expect(added).toBeDefined();
      expect(
        (await recordsOf(document, "es")).map(row => row.fieldPath)
      ).toContain(
        unitProvenancePath([
          { field: "features" },
          { row: added as string },
          { field: "label" },
        ])
      );
    }
  );

  it.each(SITES)(
    "$kind: forgets every language's record and suggestion of an instance a save removes",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind, {
        title: "A page",
        features: [{ label: "Fast" }, { label: "Slow" }],
      });
      const [kept, removed] = await featureIds(document);
      const address = (id: string): UnitAddress => [
        { field: "features" },
        { row: id },
        { field: "label" },
      ];
      // Both texts are translated into Spanish, and one more suggestion for
      // the text of the instance about to go waits.
      for (const [id, from] of [
        [kept, "Fast"],
        [removed, "Slow"],
      ] as const) {
        const made_ = await submitSuggestion(
          document,
          TRUSTED,
          suggested(address(id), `${from} es`, from)
        );
        await acceptSuggestion(document, ANN, { locale: "es", id: made_ });
      }
      await submitSuggestion(
        document,
        TRUSTED,
        suggested(address(removed), "lento", "Slow")
      );
      const under = `features#${removed}`;
      expect(
        (await recordsOf(document, "es")).some(row =>
          row.fieldPath.startsWith(under)
        )
      ).toBe(true);
      // An English save keeps the one instance alone.
      const body = {
        features: [{ id: kept, label: "Fast" }],
        _overwrite: true,
      };
      const as = { overrideAccess: true, locale: "en" };
      const saved =
        document.kind === "single"
          ? await singles().update(document.slug, body, as)
          : await handler().updateEntry(
              { collectionName: document.slug, entryId: document.id, ...as },
              body
            );
      expect(saved).toMatchObject({ success: true });
      const records = await t!.adapter.select<{
        scopeSlug: string;
        fieldPath: string;
      }>(PROVENANCE);
      expect(
        records.filter(
          row =>
            row.scopeSlug === document.slug && row.fieldPath.startsWith(under)
        )
      ).toEqual([]);
      const suggestions = await t!.adapter.select<{
        scopeSlug: string;
        unitAddress: unknown;
      }>(TRANSLATION_SUGGESTIONS_TABLE);
      expect(
        suggestions.filter(
          row =>
            row.scopeSlug === document.slug &&
            JSON.stringify(row.unitAddress).includes(removed)
        )
      ).toEqual([]);
      // The instance kept keeps its own.
      expect(
        (await recordsOf(document, "es")).some(row =>
          row.fieldPath.startsWith(`features#${kept}`)
        )
      ).toBe(true);
    }
  );

  it.each(SITES)(
    "$kind: keeps the record of a text a save leaves out of an instance",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind, {
        title: "A page",
        features: [{ label: "Fast", guarded: "G" }],
      });
      const [id] = await featureIds(document);
      const save = async (locale: string, body: Record<string, unknown>) => {
        const as = { overrideAccess: true, locale };
        const saved =
          document.kind === "single"
            ? await singles().update(
                document.slug,
                { ...body, _overwrite: true },
                as
              )
            : await handler().updateEntry(
                { collectionName: document.slug, entryId: document.id, ...as },
                { ...body, _overwrite: true }
              );
        expect(saved).toMatchObject({ success: true });
      };
      const guarded = `features#${id}.guarded`;
      const fingerprintOf = async (locale: string) =>
        (
          await t!.adapter.select<{
            scopeSlug: string;
            locale: string;
            fieldPath: string;
            partState: string;
            valueFingerprint: string;
          }>(PROVENANCE)
        ).find(
          row =>
            row.scopeSlug === document.slug &&
            row.locale === locale &&
            row.fieldPath === guarded &&
            row.partState === "live"
        )?.valueFingerprint;
      // Both texts are saved in Spanish; then a patch gives the label alone.
      await save("es", {
        features: [{ id, label: "rápido", guarded: "g-es" }],
      });
      expect(await fingerprintOf("es")).toBe(valueFingerprint("g-es"));
      await save("es", { features: [{ id, label: "veloz" }] });
      expect(await fingerprintOf("es")).toBe(valueFingerprint("g-es"));
      // The same in the default language: the text left out keeps its own. The
      // record is named first, so a save that leaves no English record cannot
      // keep one by comparing nothing with nothing.
      const english = await fingerprintOf("en");
      expect(english).toBe(valueFingerprint("G"));
      await save("en", { features: [{ id, label: "Quick" }] });
      expect(await fingerprintOf("en")).toBe(english);
    }
  );

  // Broken by a patch that holds no text of its own being read as a field the
  // language holds nothing in: the instance's whole record went, with the
  // records of the texts the patch had left out, whose values stayed live.
  it.each(SITES)(
    "$kind: keeps the records of a text a patch leaves out when the patch holds no text",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind, {
        title: "A page",
        features: [{ label: "Fast", guarded: "G" }],
      });
      const [id] = await featureIds(document);
      const save = async (body: Record<string, unknown>) => {
        const as = { overrideAccess: true, locale: "es" };
        const saved =
          document.kind === "single"
            ? await singles().update(
                document.slug,
                { ...body, _overwrite: true },
                as
              )
            : await handler().updateEntry(
                { collectionName: document.slug, entryId: document.id, ...as },
                { ...body, _overwrite: true }
              );
        expect(saved).toMatchObject({ success: true });
      };
      /** The instance's texts as they are stored in Spanish. */
      const storedInSpanish = async () => {
        const as = { overrideAccess: true, locale: "es" };
        const read =
          document.kind === "single"
            ? await singles().get(document.slug, as)
            : await handler().getEntry({
                collectionName: document.slug,
                entryId: document.id,
                ...as,
              });
        const rows = read.data as unknown as {
          features: { id: string; guarded?: string }[];
        };
        return rows.features.find(row => row.id === id);
      };
      const label = `features#${id}.label`;
      const guarded = `features#${id}.guarded`;
      // Spanish holds both texts.
      await save({ features: [{ id, label: "rápido", guarded: "g-es" }] });
      // CONTROL: each has its record.
      expect(await liveFingerprintOf(document, "es", label)).toBe(
        valueFingerprint("rápido")
      );
      expect(await liveFingerprintOf(document, "es", guarded)).toBe(
        valueFingerprint("g-es")
      );

      // A patch that names the instance and holds no text.
      await save({ features: [{ id }] });
      expect(await liveFingerprintOf(document, "es", guarded)).toBe(
        valueFingerprint("g-es")
      );
      expect((await storedInSpanish())?.guarded).toBe("g-es");

      // The form that gives one text as blank: that one is cleared, and the
      // other keeps its record.
      await save({ features: [{ id, label: "" }] });
      expect(await liveFingerprintOf(document, "es", label)).toBeUndefined();
      expect(await liveFingerprintOf(document, "es", guarded)).toBe(
        valueFingerprint("g-es")
      );
      expect((await storedInSpanish())?.guarded).toBe("g-es");
    }
  );

  // Broken by the bodies behind every `*InTransaction` method and the batch
  // writes, `createEntryWrite` and `updateEntryWrite`, saving a component's
  // text without recording it, as they did: its source had no record, and a
  // translation of it could not be told out of date.
  it.each(getConfiguredTestDialects())(
    "collection (%s): records a component text saved through a transaction, and one updated through one",
    async dialect => {
      await boot(dialect);
      const service = container.get<CollectionService>("collectionService");
      const context = { overrideAccess: true };
      await service.warmLocalizedReadiness("pages");
      /**
       * A document's data, new each time: a create shapes the object it is
       * given in place, writing its instance's id into it.
       */
      const data = (title: string) => ({
        title,
        features: [{ label: "Fast", guarded: "G" }],
      });
      /** The entry's first instance, and its two texts' paths. */
      const textsOf = async (id: string) => {
        const document: TranslatedDocument = {
          kind: "collection",
          slug: "pages",
          id,
        };
        const [instance] = await featureIds(document);
        return {
          document,
          instance,
          label: `features#${instance}.label`,
          guarded: `features#${instance}.guarded`,
        };
      };
      const recorded = {
        label: valueFingerprint("Quick"),
        // A text the patch leaves out keeps the record of the text it keeps.
        guarded: valueFingerprint("G"),
      };

      // A caller's transaction.
      const entry = await service.withTransaction(tx =>
        service.createEntryInTransaction(tx, "pages", data("A page"), context)
      );
      const inTransaction = await textsOf(entry.id);
      expect(
        await liveFingerprintOf(
          inTransaction.document,
          "en",
          inTransaction.guarded
        )
      ).toBe(valueFingerprint("G"));
      await service.withTransaction(tx =>
        service.updateEntryInTransaction(
          tx,
          "pages",
          entry.id,
          {
            features: [{ id: inTransaction.instance, label: "Quick" }],
            _overwrite: true,
          },
          context
        )
      );
      expect(
        await liveFingerprintOf(
          inTransaction.document,
          "en",
          inTransaction.label
        )
      ).toBe(recorded.label);
      expect(
        await liveFingerprintOf(
          inTransaction.document,
          "en",
          inTransaction.guarded
        )
      ).toBe(recorded.guarded);

      // A batch.
      const created = await service.createMany(
        "pages",
        [data("Another page")],
        context
      );
      expect(created.errors).toEqual([]);
      const inBatch = await textsOf(created.ids[0]);
      expect(
        await liveFingerprintOf(inBatch.document, "en", inBatch.guarded)
      ).toBe(valueFingerprint("G"));
      const updated = await service.updateMany(
        "pages",
        [
          {
            id: created.ids[0],
            data: {
              features: [{ id: inBatch.instance, label: "Quick" }],
              _overwrite: true,
            },
          },
        ],
        context
      );
      expect(updated.errors).toEqual([]);
      expect(
        await liveFingerprintOf(inBatch.document, "en", inBatch.label)
      ).toBe(recorded.label);
      expect(
        await liveFingerprintOf(inBatch.document, "en", inBatch.guarded)
      ).toBe(recorded.guarded);
    }
  );

  // Broken by the body behind every `*InTransaction` method and the batch
  // updates, `updateEntryWrite`, saving the instances an update keeps and
  // never forgetting those it removes, as it did: their records and
  // suggestions stayed, for texts no document holds.
  it.each(getConfiguredTestDialects())(
    "collection (%s): forgets the records of an instance a transaction update removes",
    async dialect => {
      await boot(dialect);
      const service = container.get<CollectionService>("collectionService");
      const context = { overrideAccess: true };
      await service.warmLocalizedReadiness("pages");
      /**
       * An entry of two instances, created through a transaction, both saved in
       * Spanish, with a suggestion left open on the second's other text.
       */
      const withTwo = async (title: string) => {
        const entry = await service.withTransaction(tx =>
          service.createEntryInTransaction(
            tx,
            "pages",
            { title, features: [{ label: "Fast" }, { label: "Slow" }] },
            context
          )
        );
        const document: TranslatedDocument = {
          kind: "collection",
          slug: "pages",
          id: entry.id,
        };
        const [first, second] = await featureIds(document);
        const saved = await handler().updateEntry(
          {
            collectionName: "pages",
            entryId: entry.id,
            overrideAccess: true,
            locale: "es",
            user: { id: "ann" },
          },
          {
            features: [
              { id: first, label: "rápido" },
              { id: second, label: "lento" },
            ],
            _overwrite: true,
          }
        );
        expect(saved).toMatchObject({ success: true });
        await submitSuggestion(
          document,
          TRUSTED,
          suggested(
            [{ field: "features" }, { row: second }, { field: "guarded" }],
            "lento",
            "Slow"
          )
        );
        return { document, id: entry.id, first, second };
      };
      /**
       * What remains under the removed instance's row: records in every
       * language, and suggestions (which name the instance in their address).
       */
      const leftUnder = async (entry: { id: string; second: string }) => {
        const prefix = `features#${entry.second}`;
        const ofEntry = (row: { scopeSlug: string; entryId: string }) =>
          row.scopeSlug === "pages" && row.entryId === entry.id;
        const records = await t!.adapter.select<{
          scopeSlug: string;
          entryId: string;
          fieldPath: string;
        }>(PROVENANCE);
        const suggestions = await t!.adapter.select<{
          scopeSlug: string;
          entryId: string;
          unitAddress: unknown;
        }>(TRANSLATION_SUGGESTIONS_TABLE);
        return {
          records: records.filter(
            row => ofEntry(row) && row.fieldPath.startsWith(prefix)
          ).length,
          suggestions: suggestions.filter(
            row =>
              ofEntry(row) &&
              JSON.stringify(row.unitAddress).includes(entry.second)
          ).length,
        };
      };

      // A caller's transaction.
      const inTransaction = await withTwo("A page");
      // CONTROL: the second instance has records and an open suggestion.
      const before = await leftUnder(inTransaction);
      expect(before.records).toBeGreaterThan(0);
      expect(before.suggestions).toBe(1);
      await service.withTransaction(tx =>
        service.updateEntryInTransaction(
          tx,
          "pages",
          inTransaction.id,
          {
            features: [{ id: inTransaction.first, label: "Fast" }],
            _overwrite: true,
          },
          context
        )
      );
      expect(await leftUnder(inTransaction)).toEqual({
        records: 0,
        suggestions: 0,
      });
      // The instance kept keeps its own.
      expect(
        await liveFingerprintOf(
          inTransaction.document,
          "es",
          `features#${inTransaction.first}.label`
        )
      ).toBe(valueFingerprint("rápido"));

      // A batch.
      const inBatch = await withTwo("Another page");
      expect((await leftUnder(inBatch)).suggestions).toBe(1);
      const updated = await service.updateMany(
        "pages",
        [
          {
            id: inBatch.id,
            data: {
              features: [{ id: inBatch.first, label: "Fast" }],
              _overwrite: true,
            },
          },
        ],
        context
      );
      expect(updated.errors).toEqual([]);
      expect(await leftUnder(inBatch)).toEqual({
        records: 0,
        suggestions: 0,
      });
    }
  );

  /** A person's save of `data` in `locale`, as either kind of document takes it. */
  async function saveAs(
    document: TranslatedDocument,
    locale: string,
    data: Record<string, unknown>
  ): Promise<void> {
    const as = { overrideAccess: true, locale, user: { id: "ann" } };
    const body = { ...data, _overwrite: true };
    const saved =
      document.kind === "single"
        ? await singles().update(document.slug, body, as)
        : await handler().updateEntry(
            { collectionName: document.slug, entryId: document.id, ...as },
            body
          );
    expect(saved, JSON.stringify(saved)).toMatchObject({ success: true });
  }

  // Broken by a save that clears a component field being read as a patch of
  // the stored instances, as it was: the instance was deleted, and the record
  // of its text was kept as a text left out, with its open suggestion.
  it.each(SITES)(
    "$kind: forgets the records of a component a save clears",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind, {
        title: "A page",
        seo: { metaTitle: "Home" },
      });
      // Spanish is saved for the component's text, and a suggestion is left
      // open on it in French.
      await saveAs(document, "es", { seo: { metaTitle: "Casa" } });
      await submitSuggestion(document, TRUSTED, {
        locale: "fr",
        address: [{ field: "seo" }, { field: "metaTitle" }],
        value: "Accueil",
        origin: "machine",
        engine: "e1",
        sourceLocale: "en",
        sourceFingerprint: valueFingerprint("Home"),
      });
      // CONTROL: each language holds a record of the text, and French a
      // suggestion on it.
      const before = await recordsUnder(document, "seo#");
      expect(before.map(row => row.locale).sort()).toEqual(["en", "es"]);
      expect(await suggestionsOn(document, "seo")).toHaveLength(1);

      await saveAs(document, "en", { seo: null });

      const read =
        document.kind === "single"
          ? await singles().get(document.slug, {
              overrideAccess: true,
              locale: "en",
            })
          : await handler().getEntry({
              collectionName: document.slug,
              entryId: document.id,
              overrideAccess: true,
              locale: "en",
            });
      expect((read.data as { seo: unknown }).seo).toBeNull();
      expect(await recordsUnder(document, "seo#")).toEqual([]);
      expect(await suggestionsOn(document, "seo")).toEqual([]);
    }
  );

  // The repeater's form of the same clear: an empty list.
  it.each(SITES)(
    "$kind: forgets the records of a repeater a save empties",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind, {
        title: "A page",
        features: [{ label: "Fast" }],
      });
      const [id] = await featureIds(document);
      await saveAs(document, "es", {
        features: [{ id, label: "rápido" }],
      });
      await submitSuggestion(document, TRUSTED, {
        locale: "fr",
        address: [{ field: "features" }, { row: id }, { field: "label" }],
        value: "Rapide",
        origin: "machine",
        engine: "e1",
        sourceLocale: "en",
        sourceFingerprint: valueFingerprint("Fast"),
      });
      const under = `features#${id}`;
      // CONTROL: each language holds a record of the instance's text, and
      // French a suggestion on it.
      expect(
        (await recordsUnder(document, under)).map(row => row.locale).sort()
      ).toEqual(["en", "es"]);
      expect(await suggestionsOn(document, "features", id)).toHaveLength(1);

      await saveAs(document, "en", { features: [] });

      expect(await recordsUnder(document, under)).toEqual([]);
      expect(await suggestionsOn(document, "features", id)).toEqual([]);
    }
  );

  // Broken by the default language's fixed states being answered without
  // reading the collection: the guards that leave an unfilterable one alone
  // were skipped, so the default language's `missing` built `1=0` for a
  // collection with no translation table of its own and no component whose
  // text a language keeps its own of — where every other language leaves the
  // list unchanged.
  it.each(getConfiguredTestDialects())(
    "collection (%s): leaves a `_translated` filter of a collection nothing translates unchanged",
    async dialect => {
      await boot(dialect);
      const created = (await t!.nextly.create({
        collection: "cu_shared_only",
        locale: "en",
        data: { plain: { label: "Shared" } },
      } as never)) as unknown as { item: { id: string } };
      const listed = async (locale: string) => {
        const answer = await handler().listEntries({
          collectionName: "cu_shared_only",
          where: { _translated: { locale, state: "missing" } } as never,
          overrideAccess: true,
          limit: 50,
        });
        expect(answer.success).toBe(true);
        return ((answer.data?.docs ?? []) as { id: string }[]).map(
          row => row.id
        );
      };
      // The default language's fixed states are answered only where the
      // collection has something to filter by — a translation table, or a
      // component whose text a language keeps its own of. This one has
      // neither, so the filter adds nothing, as in any other language.
      expect(await listed("en")).toEqual([created.item.id]);
      expect(await listed("es")).toEqual([created.item.id]);
    }
  );

  it.each(SITES)(
    "$kind: records a component text saved with a claim of its own",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind, {
        title: "A page",
        seo: { metaTitle: " meta " },
      });
      // Claimed against the text as the page offers it, which the component's
      // own write may have tidied of its padding.
      const fingerprint = await offeredFingerprint(document, "seo#.metaTitle");
      const as = {
        overrideAccess: true,
        locale: "es",
        user: { id: "ann" },
      };
      const body = {
        seo: { metaTitle: "título" },
        _provenance: {
          "seo#.metaTitle": {
            origin: "translated",
            sourceLocale: "en",
            ...(fingerprint === undefined
              ? {}
              : { sourceFingerprint: fingerprint }),
          },
        },
        _overwrite: true,
      };
      const saved_ =
        document.kind === "single"
          ? await singles().update(document.slug, body, as)
          : await handler().updateEntry(
              { collectionName: document.slug, entryId: document.id, ...as },
              body
            );
      expect(saved_).toMatchObject({ success: true });
      const record = (await recordsOf(document, "es")).find(
        row => row.fieldPath === "seo#.metaTitle"
      );
      expect(record).toMatchObject({
        partState: "live",
        sourceLocale: "en",
      });
      expect(record?.origin).not.toBe("original");
      expect((await unitAt(document, "seo#.metaTitle")).outOfDate).toBe(false);
    }
  );
});

describe.each(getConfiguredTestDialects())(
  "a collection whose only text is a top-level component (%s)",
  dialect => {
    /** A page of `cu_seo_only` written in English, then saved in Spanish as made from it. */
    async function savedInSpanish(): Promise<TranslatedDocument> {
      await boot(dialect);
      const created = (await t!.nextly.create({
        collection: "cu_seo_only",
        locale: "en",
        data: { seo: { metaTitle: "Meta" } },
      } as never)) as unknown as { item: { id: string } };
      const document: TranslatedDocument = {
        kind: "collection",
        slug: "cu_seo_only",
        id: created.item.id,
      };
      const saved = await handler().updateEntry(
        {
          collectionName: document.slug,
          entryId: document.id,
          overrideAccess: true,
          locale: "es",
          user: { id: "ann" },
        },
        {
          seo: { metaTitle: "Meta es" },
          _provenance: {
            "seo#.metaTitle": {
              origin: "translated",
              sourceLocale: "en",
              sourceFingerprint: valueFingerprint("Meta"),
            },
          },
          _overwrite: true,
        }
      );
      expect(saved).toMatchObject({ success: true });
      return document;
    }

    it("records a text saved in Spanish as Spanish", async () => {
      const document = await savedInSpanish();
      // Filed under the language the component was saved in, never the
      // default one, though the collection has no translation row to name it.
      expect(await recordsOf(document, "es")).toContainEqual(
        expect.objectContaining({
          fieldPath: "seo#.metaTitle",
          partState: "live",
          sourceLocale: "en",
        })
      );
      // The English text keeps a record of its own writing, made from no
      // other language: the Spanish save's is not filed there.
      expect(await recordsOf(document, "en")).not.toContainEqual(
        expect.objectContaining({
          fieldPath: "seo#.metaTitle",
          sourceLocale: "en",
        })
      );
    });

    it("keeps the source text a Spanish save was made from", async () => {
      const document = await savedInSpanish();
      const kept = await t!.adapter.select<{
        scopeSlug: string;
        entryId: string;
        fieldPath: string;
        sourceLocale: string;
      }>(TRANSLATION_SOURCES_TABLE);
      expect(kept).toContainEqual(
        expect.objectContaining({
          scopeSlug: "cu_seo_only",
          entryId: document.kind === "collection" ? document.id : undefined,
          fieldPath: "seo#.metaTitle",
          sourceLocale: "en",
        })
      );
    });

    it("judges a copy by the source as it stands, with no translation row to count it", async () => {
      await boot(dialect);
      const created = (await t!.nextly.create({
        collection: "cu_seo_only",
        locale: "en",
        data: { seo: { metaTitle: "Meta" } },
      } as never)) as unknown as { item: { id: string } };
      const document: TranslatedDocument = {
        kind: "collection",
        slug: "cu_seo_only",
        id: created.item.id,
      };
      // The version of the source the copy says it read: this collection
      // keeps no translation row, so the version is the document's own.
      const english = await handler().getEntry({
        collectionName: "cu_seo_only",
        entryId: document.id,
        locale: "en",
        overrideAccess: true,
      });
      const saved = await handler().updateEntry(
        {
          collectionName: "cu_seo_only",
          entryId: document.id,
          overrideAccess: true,
          locale: "es",
        },
        {
          seo: { metaTitle: "Meta es" },
          _provenance: {
            "seo#.metaTitle": {
              origin: "copy",
              sourceLocale: "en",
              sourceRevision: (english.data as Record<string, unknown>)._rev,
            },
          },
          _overwrite: true,
        }
      );
      expect(saved).toMatchObject({ success: true });
      // Of the source as it stands: the fingerprint of what it was made from,
      // never the marker that reads as out of date.
      expect(await recordsOf(document, "es")).toContainEqual(
        expect.objectContaining({
          fieldPath: "seo#.metaTitle",
          partState: "live",
          origin: "copy",
          sourceLocale: "en",
          sourceFingerprint: valueFingerprint("Meta"),
        })
      );
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a component placed inside a group with no name (%s)",
  dialect => {
    // A group with no name only lays its fields out, so the placement it
    // holds is stored where the group sits, as "seo" at the top level. The
    // configuration a "define" call declares refuses one, so the site is
    // contributed by a plugin, as a plain config is (the Builder's definition
    // file takes one the same way).
    const groupedPlugin = definePlugin({
      name: "@test/grouped",
      version: "1.0.0",
      nextly: ">=0.0.1",
      contributes: {
        collections: [
          {
            slug: "grouped",
            localized: true,
            labels: { singular: "Grouped", plural: "Grouped" },
            fields: [
              {
                type: "group",
                fields: [fieldGroup({ name: "seo", component: "cu_seo" })],
              },
            ],
          } as never,
        ],
      },
    });

    /** A page of the contributed collection, written in English. */
    async function booted(): Promise<{
      document: TranslatedDocument;
      id: string;
    }> {
      t = await createTestNextly({
        dialect,
        localization: { locales: ["en", "es"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "cu_seo",
            localized: true,
            fields: [text({ name: "metaTitle" })],
          }),
        ],
        plugins: [groupedPlugin],
      });
      const created = (await t.nextly.create({
        collection: "grouped",
        locale: "en",
        data: { seo: { metaTitle: "Meta" } },
      } as never)) as unknown as { item: { id: string } };
      return {
        document: { kind: "collection", slug: "grouped", id: created.item.id },
        id: created.item.id,
      };
    }

    it("records the component's text by its own path", async () => {
      const { document, id } = await booted();
      const saved = await handler().updateEntry(
        {
          collectionName: "grouped",
          entryId: id,
          overrideAccess: true,
          locale: "es",
        },
        { seo: { metaTitle: "Meta es" }, _overwrite: true }
      );
      expect(saved).toMatchObject({ success: true });
      expect(await recordsOf(document, "es")).toContainEqual(
        expect.objectContaining({
          fieldPath: "seo#.metaTitle",
          partState: "live",
        })
      );
    });

    it("recovers the English source a Spanish save is made from, though nothing recorded it", async () => {
      const { document, id } = await booted();
      // The English value stands with no record of it, as one written before
      // origins were recorded has.
      await t!.adapter.delete(PROVENANCE, {
        and: [
          { column: "scopeSlug", op: "=", value: "grouped" },
          { column: "entryId", op: "=", value: id },
        ],
      });

      const saved = await handler().updateEntry(
        {
          collectionName: "grouped",
          entryId: id,
          overrideAccess: true,
          locale: "es",
        },
        { seo: { metaTitle: "Meta es" }, _overwrite: true }
      );
      expect(saved).toMatchObject({ success: true });
      // Made from the English source as it stands, read out of the component's
      // own table: the translation is then found out of date once it moves,
      // rather than left of an unknown source for good.
      expect(await recordsOf(document, "es")).toContainEqual(
        expect.objectContaining({
          fieldPath: "seo#.metaTitle",
          partState: "live",
          sourceLocale: "en",
          sourceFingerprint: valueFingerprint("Meta"),
        })
      );
    });

    it("answers the language filter for the placement the group holds", async () => {
      const { id } = await booted();
      const saved = await handler().updateEntry(
        {
          collectionName: "grouped",
          entryId: id,
          overrideAccess: true,
          locale: "es",
        },
        { seo: { metaTitle: "Meta es" }, _overwrite: true }
      );
      expect(saved).toMatchObject({ success: true });
      // A second page with no component text anywhere.
      const empty = (await t!.nextly.create({
        collection: "grouped",
        locale: "en",
        data: {},
      } as never)) as unknown as { item: { id: string } };

      const listed = async (
        state: "translated" | "missing",
        locale: string
      ): Promise<string[]> => {
        const answer = await handler().listEntries({
          collectionName: "grouped",
          where: { _translated: { locale, state } },
          overrideAccess: true,
          limit: 50,
        } as never);
        expect(answer.success, JSON.stringify(answer)).toBe(true);
        return (answer.data as { docs: { id: string }[] }).docs
          .map(doc => doc.id)
          .sort();
      };

      // Spanish: the page whose component holds the text is translated, the
      // one with none is missing.
      expect(await listed("translated", "es")).toEqual([id]);
      expect(await listed("missing", "es")).toEqual([empty.item.id]);
      // The default language is never missing, and the filter is still asked:
      // dropped instead of answered, it would list every page as missing in
      // English.
      expect(await listed("missing", "en")).toEqual([]);
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a patch that clears a container inside a component instance (%s)",
  dialect => {
    /** The path the nested component's text is recorded under. */
    const nestedPath = (instanceId: string): string =>
      unitProvenancePath([
        { field: "cards" },
        { row: instanceId },
        { field: "seo" },
        { field: "metaTitle" },
      ]);

    /**
     * A page of one repeatable component whose instance holds a nested
     * component, written in English, with the instance's saved id.
     */
    async function booted(): Promise<{
      document: CollectionDocument;
      instanceId: string;
    }> {
      t = await createTestNextly({
        dialect,
        localization: { locales: ["en", "es"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "pc_seo",
            localized: true,
            fields: [text({ name: "metaTitle" })],
          }),
          defineFieldGroup({
            slug: "pc_card",
            localized: true,
            fields: [fieldGroup({ name: "seo", component: "pc_seo" })],
          }),
        ],
        collections: [
          defineCollection({
            slug: "cards",
            localized: true,
            fields: [
              fieldGroup({
                name: "cards",
                component: "pc_card",
                repeatable: true,
              }),
            ],
          }),
        ],
      });
      const created = (await t.nextly.create({
        collection: "cards",
        locale: "en",
        data: { cards: [{ seo: { metaTitle: "A" } }] },
      } as never)) as unknown as { item: { id: string } };
      const read = await handler().getEntry({
        collectionName: "cards",
        entryId: created.item.id,
        locale: "en",
        overrideAccess: true,
      });
      const [instanceId] = (
        read.data as unknown as { cards: { id: string }[] }
      ).cards.map(row => row.id);
      return {
        document: { kind: "collection", slug: "cards", id: created.item.id },
        instanceId,
      };
    }

    /** Spanish goes live with its own text for the nested component. */
    async function savedInSpanish(
      document: CollectionDocument,
      instanceId: string
    ): Promise<void> {
      const live = await handler().updateEntry(
        {
          collectionName: document.slug,
          entryId: document.id,
          overrideAccess: true,
          locale: "es",
        },
        {
          cards: [{ id: instanceId, seo: { metaTitle: "A es" } }],
          _overwrite: true,
        }
      );
      expect(live).toMatchObject({ success: true });
      expect(await recordsOf(document, "es")).toContainEqual(
        expect.objectContaining({
          fieldPath: nestedPath(instanceId),
          partState: "live",
        })
      );
    }

    it("forgets the record of a text the patch cleared with its container", async () => {
      const { document, instanceId } = await booted();
      await savedInSpanish(document, instanceId);
      // The patch names the nested container as null: the text inside it is
      // cleared, and its record goes with the value.
      const cleared = await handler().updateEntry(
        {
          collectionName: document.slug,
          entryId: document.id,
          overrideAccess: true,
          locale: "es",
        },
        { cards: [{ id: instanceId, seo: null }], _overwrite: true }
      );
      expect(cleared).toMatchObject({ success: true });
      expect(await recordsOf(document, "es")).not.toContainEqual(
        expect.objectContaining({ fieldPath: nestedPath(instanceId) })
      );
    });

    it("keeps the record of a text the patch leaves out", async () => {
      const { document, instanceId } = await booted();
      await savedInSpanish(document, instanceId);
      // The patch names the instance alone: the nested container is left out,
      // stored as it was, and its text's record stands.
      const kept = await handler().updateEntry(
        {
          collectionName: document.slug,
          entryId: document.id,
          overrideAccess: true,
          locale: "es",
        },
        { cards: [{ id: instanceId }], _overwrite: true }
      );
      expect(kept).toMatchObject({ success: true });
      expect(await recordsOf(document, "es")).toContainEqual(
        expect.objectContaining({
          fieldPath: nestedPath(instanceId),
          partState: "live",
        })
      );
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a component-only save on a Single with a translation table (%s)",
  dialect => {
    /** The Single's translation rows, by language. */
    async function translationRows(): Promise<
      { _locale: string; _revision: number }[]
    > {
      return t!.adapter.select<{ _locale: string; _revision: number }>(
        "single_home_locales"
      );
    }

    /** The version a Spanish read publishes, to save from. */
    async function spanishRev(): Promise<string> {
      const read = await singles().get("home", {
        overrideAccess: true,
        locale: "es",
      });
      expect(read, JSON.stringify(read)).toMatchObject({ success: true });
      const rev = read.data?._rev;
      expect(
        rev,
        "a Spanish read publishes the version its saves are made from"
      ).toEqual(expect.any(String));
      return rev as string;
    }

    it("writes no translation row of its own", async () => {
      await boot(dialect);
      const english = await singles().update(
        "home",
        { title: "Home", features: [{ label: "Fast" }], _overwrite: true },
        { overrideAccess: true, locale: "en" }
      );
      expect(english).toMatchObject({ success: true });
      // POPULATION CONTROL: the English save seeds no Spanish row.
      expect((await translationRows()).some(row => row._locale === "es")).toBe(
        false
      );

      // A save of a top-level component's text alone puts nothing on the
      // translation row: it invents no row there, as a translation nobody
      // made is one nothing can be out of date against. The save is made
      // from the version a Spanish read publishes, as an admin's save is —
      // the claim an overwrite never makes — so a save that answered it by
      // inventing the row fails the control below.
      const saved = await singles().update(
        "home",
        { features: [{ label: "Fast" }], _rev: await spanishRev() },
        { overrideAccess: true, locale: "es" }
      );
      expect(saved).toMatchObject({ success: true });
      expect((await translationRows()).some(row => row._locale === "es")).toBe(
        false
      );
    });

    it("leaves the translation row's version alone", async () => {
      await boot(dialect);
      const english = await singles().update(
        "home",
        { title: "Home", features: [{ label: "Fast" }], _overwrite: true },
        { overrideAccess: true, locale: "en" }
      );
      expect(english).toMatchObject({ success: true });
      const spanish = await singles().update(
        "home",
        { title: "Inicio", features: [{ label: "rápido" }], _overwrite: true },
        { overrideAccess: true, locale: "es" }
      );
      expect(spanish).toMatchObject({ success: true });
      const revisionOf = async () => {
        const sql = t!.adapter as unknown as {
          executeQuery(statement: string): Promise<{ _revision: number }[]>;
        };
        const rows = await sql.executeQuery(
          "SELECT _revision FROM single_home_locales WHERE _locale = 'es'"
        );
        return rows[0]?._revision;
      };
      const before = await revisionOf();
      expect(before).toBeDefined();

      // The component save claims no version of a language it writes nothing
      // to: its counter stays as the translation left it. The save is made
      // from the version a Spanish read publishes, as an admin's save is —
      // the claim an overwrite never makes — so a save that answered it by
      // moving the counter fails the control below.
      const componentOnly = await singles().update(
        "home",
        { features: [{ label: "rápido" }], _rev: await spanishRev() },
        { overrideAccess: true, locale: "es" }
      );
      expect(componentOnly).toMatchObject({ success: true });
      expect(await revisionOf()).toBe(before);
    });

    // A component-only save moves the document's own revision — components
    // are covered by it — and no language's counter. A copy of a component's
    // text is therefore judged against that revision, never against a counter
    // the edit left where it was: one naming the revision read before the
    // edit was made from a value that no longer stands.
    it("judges a component copy against a revision component edits move", async () => {
      await boot(dialect);
      const document: TranslatedDocument = { kind: "single", slug: "home" };
      expect(
        await singles().update(
          "home",
          { title: "Home", features: [{ label: "Fast" }], _overwrite: true },
          { overrideAccess: true, locale: "en" }
        )
      ).toMatchObject({ success: true });
      const [id] = await featureIds(document);
      // The version of the source the copy will say it read, before the edit.
      const before = (
        (await singles().get("home", { overrideAccess: true, locale: "en" }))
          .data as Record<string, unknown>
      )._rev as string;
      expect(typeof before).toBe("string");

      // A component-only save in English: the source's text moves, and no
      // language's counter does.
      expect(
        await singles().update(
          "home",
          { features: [{ id, label: "Slow" }], _overwrite: true },
          { overrideAccess: true, locale: "en" }
        )
      ).toMatchObject({ success: true });

      // A copy into Spanish naming the pre-edit revision: it was made from
      // "Fast", which no longer stands, so it reads out of date — never as
      // made from the source as it stands now.
      expect(
        await singles().update(
          "home",
          {
            features: [{ id, label: "Fast" }],
            _provenance: {
              [`features#${id}.label`]: {
                origin: "copy",
                sourceLocale: "en",
                sourceRevision: before,
              },
            },
            _overwrite: true,
          },
          { overrideAccess: true, locale: "es" }
        )
      ).toMatchObject({ success: true });
      expect(await recordsOf(document, "es")).toContainEqual(
        expect.objectContaining({
          fieldPath: `features#${id}.label`,
          partState: "live",
          origin: "copy",
          sourceLocale: "en",
          sourceFingerprint: SOURCE_FINGERPRINT_MOVED,
        })
      );

      // The control: a copy naming the revision the source stands at now is
      // made from it as it is, and keeps the fingerprint of what it was made
      // from.
      const current = (
        (await singles().get("home", { overrideAccess: true, locale: "en" }))
          .data as Record<string, unknown>
      )._rev as string;
      expect(
        await singles().update(
          "home",
          {
            features: [{ id, label: "Lento" }],
            _provenance: {
              [`features#${id}.label`]: {
                origin: "copy",
                sourceLocale: "en",
                sourceRevision: current,
              },
            },
            _overwrite: true,
          },
          { overrideAccess: true, locale: "es" }
        )
      ).toMatchObject({ success: true });
      expect(await recordsOf(document, "es")).toContainEqual(
        expect.objectContaining({
          fieldPath: `features#${id}.label`,
          partState: "live",
          origin: "copy",
          sourceLocale: "en",
          sourceFingerprint: valueFingerprint("Slow"),
        })
      );
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a patch that clears a group inside a component instance (%s)",
  dialect => {
    /** The path the cleared group's text is recorded under. */
    const textPath = (instanceId: string): string =>
      unitProvenancePath([
        { field: "cards" },
        { row: instanceId },
        { field: "detail" },
        { field: "title" },
      ]);

    /**
     * A page of one repeatable component whose instance holds a group, written
     * in English, with the instance's saved id.
     */
    async function booted(): Promise<{
      document: CollectionDocument;
      instanceId: string;
    }> {
      t = await createTestNextly({
        dialect,
        localization: { locales: ["en", "es"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "gc_card",
            localized: true,
            fields: [
              group({ name: "detail", fields: [text({ name: "title" })] }),
            ],
          }),
        ],
        collections: [
          defineCollection({
            slug: "gcards",
            localized: true,
            fields: [
              fieldGroup({
                name: "cards",
                component: "gc_card",
                repeatable: true,
              }),
            ],
          }),
        ],
      });
      const created = (await t.nextly.create({
        collection: "gcards",
        locale: "en",
        data: { cards: [{ detail: { title: "A" } }] },
      } as never)) as unknown as { item: { id: string } };
      const read = await handler().getEntry({
        collectionName: "gcards",
        entryId: created.item.id,
        locale: "en",
        overrideAccess: true,
      });
      const [instanceId] = (
        read.data as unknown as { cards: { id: string }[] }
      ).cards.map(row => row.id);
      return {
        document: { kind: "collection", slug: "gcards", id: created.item.id },
        instanceId,
      };
    }

    /** Spanish goes live with its own text for the group. */
    async function savedInSpanish(
      document: CollectionDocument,
      instanceId: string
    ): Promise<void> {
      const live = await handler().updateEntry(
        {
          collectionName: document.slug,
          entryId: document.id,
          overrideAccess: true,
          locale: "es",
        },
        {
          cards: [{ id: instanceId, detail: { title: "A es" } }],
          _overwrite: true,
        }
      );
      expect(live).toMatchObject({ success: true });
      expect(await recordsOf(document, "es")).toContainEqual(
        expect.objectContaining({
          fieldPath: textPath(instanceId),
          partState: "live",
        })
      );
    }

    // Broken by the walk that tells a cleared container from a text left out
    // taking the instance's list for something no row can be selected from:
    // the cleared text read as one the patch left out, and kept its record.
    it("forgets the record of a text the patch cleared with its group", async () => {
      const { document, instanceId } = await booted();
      await savedInSpanish(document, instanceId);
      // The patch names the group as null: the text inside it is cleared, and
      // its record goes with the value.
      const cleared = await handler().updateEntry(
        {
          collectionName: document.slug,
          entryId: document.id,
          overrideAccess: true,
          locale: "es",
        },
        { cards: [{ id: instanceId, detail: null }], _overwrite: true }
      );
      expect(cleared).toMatchObject({ success: true });
      expect(await recordsOf(document, "es")).not.toContainEqual(
        expect.objectContaining({ fieldPath: textPath(instanceId) })
      );
    });

    it("keeps the record of a text the patch leaves out with its group", async () => {
      const { document, instanceId } = await booted();
      await savedInSpanish(document, instanceId);
      // The patch names the instance alone: the group is left out, stored as
      // it was, and its text's record stands.
      const kept = await handler().updateEntry(
        {
          collectionName: document.slug,
          entryId: document.id,
          overrideAccess: true,
          locale: "es",
        },
        { cards: [{ id: instanceId }], _overwrite: true }
      );
      expect(kept).toMatchObject({ success: true });
      expect(await recordsOf(document, "es")).toContainEqual(
        expect.objectContaining({
          fieldPath: textPath(instanceId),
          partState: "live",
        })
      );
    });
  }
);
