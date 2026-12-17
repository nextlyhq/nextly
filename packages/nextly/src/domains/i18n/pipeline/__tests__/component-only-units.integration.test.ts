/**
 * A translated document whose only text is a top-level component's: no field of its own keeps a
 * column in a translation table, so it has none, and its texts are still units of translation
 * work, read from the components' own tables, that a suggestion may be submitted for, accepted and
 * dismissed.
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
  text,
} from "../../../../config";
import { container } from "../../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { TRANSLATION_SOURCES_TABLE } from "../../../../schemas/translation-sources";
import type { CollectionsHandler } from "../../../../services/collections-handler";
import type { SingleEntryService } from "../../../../services/singles/single-entry-service";
import type { LocaleTranslationMeta } from "../../companion-join";
import { valueFingerprint } from "../../provenance/value-fingerprint";
import type { DocumentCaller, TranslatedDocument } from "../document-access";
import {
  acceptSuggestion,
  dismissSuggestion,
  submitSuggestion,
} from "../suggestions";
import type { UnitAddress } from "../unit-address";
import { translationUnits } from "../units";

// Each test boots its own site, which on MySQL alone takes most of the default 30 seconds.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const SUGGESTIONS = "nextly_translation_suggestions";
const PROVENANCE = "nextly_translation_provenance";

let t: TestNextly | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  resetSessionStandingForTests();
  await t?.destroy();
  t = undefined;
});

/** The fields both kinds declare: one shared value, and the components' text alone to translate. */
const fields = () => [
  text({ name: "code", localized: false }),
  fieldGroup({ name: "seo", component: "co_seo" }),
  fieldGroup({ name: "features", component: "co_feature", repeatable: true }),
];

async function boot(dialect: TestDialect): Promise<void> {
  t = await createTestNextly({
    dialect,
    localization: { locales: ["en", "es", "fr"], defaultLocale: "en" },
    fieldGroups: [
      // A single component holding one text.
      defineFieldGroup({
        slug: "co_seo",
        localized: true,
        fields: [text({ name: "metaTitle" })],
      }),
      // A repeatable one, whose instances each hold a text of their own.
      defineFieldGroup({
        slug: "co_feature",
        localized: true,
        fields: [text({ name: "label" })],
      }),
    ],
    collections: [
      defineCollection({ slug: "articles", localized: true, fields: fields() }),
    ],
    singles: [
      defineSingle({ slug: "landing", localized: true, fields: fields() }),
    ],
  });
  await userWhoMay(t, "ann", "read", ["articles", "landing"]);
  await grantTo(t, "ann", "update", ["articles", "landing"]);
}

const ANN: DocumentCaller = {
  user: { id: "ann", email: "ann@x.test", roles: [] },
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
  if (kind === "single") {
    const saved = await singles().update(
      "landing",
      { ...data, _overwrite: true },
      { overrideAccess: true, locale: "en" }
    );
    expect(saved).toMatchObject({ success: true });
    return { kind, slug: "landing" };
  }
  const created = (await t!.nextly.create({
    collection: "articles",
    locale: "en",
    data,
  } as never)) as unknown as { item: { id: string } };
  return { kind: "collection", slug: "articles", id: created.item.id };
}

/** The saved ids of the document's feature instances, in order. */
async function featureIds(document: TranslatedDocument): Promise<string[]> {
  const as = { overrideAccess: true, locale: "en" };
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

/** The document's units in Spanish. */
async function unitsOf(document: TranslatedDocument) {
  const { units } = await translationUnits(document, TRUSTED, { locale: "es" });
  return units;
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

describe("translation units of a document whose only text is a component's", () => {
  it.each(SITES)(
    "$kind: lists each component text by the instance's id",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind, {
        code: "a-1",
        seo: { metaTitle: "Meta" },
        features: [{ label: "Fast" }, { label: "Small" }],
      });
      const ids = await featureIds(document);
      expect((await unitsOf(document)).map(unit => unit.path)).toEqual([
        "seo#.metaTitle",
        `features#${ids[0]}.label`,
        `features#${ids[1]}.label`,
      ]);
    }
  );

  it.each(SITES)(
    "$kind: submits and accepts a suggestion for a component text, leaving the other instance's text as it was",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind, {
        code: "a-1",
        seo: { metaTitle: "Meta" },
        features: [{ label: "Fast" }, { label: "Small" }],
      });
      const [first, second] = await featureIds(document);
      const before = (await unitsOf(document)).find(
        unit => unit.path === `features#${second}.label`
      )?.value;
      const id = await submitSuggestion(
        document,
        TRUSTED,
        suggested(
          [{ field: "features" }, { row: first }, { field: "label" }],
          "rápido",
          "Fast"
        )
      );
      const offered = (await unitsOf(document)).find(
        unit => unit.path === `features#${first}.label`
      );
      expect(offered?.suggestion?.id).toBe(id);
      await acceptSuggestion(document, ANN, { locale: "es", id });
      const after = await unitsOf(document);
      const accepted = after.find(
        unit => unit.path === `features#${first}.label`
      );
      expect(accepted?.value).toBe("rápido");
      expect(accepted?.suggestion).toBeNull();
      expect(
        after.find(unit => unit.path === `features#${second}.label`)?.value
      ).toEqual(before);
      expect(await t!.adapter.select<{ id: string }>(SUGGESTIONS)).toHaveLength(
        0
      );
    }
  );

  it.each(SITES)(
    "$kind: accepts a suggestion for a single component's text",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind, {
        code: "a-1",
        seo: { metaTitle: "Meta" },
      });
      const id = await submitSuggestion(
        document,
        TRUSTED,
        suggested([{ field: "seo" }, { field: "metaTitle" }], "Meta es", "Meta")
      );
      await acceptSuggestion(document, ANN, { locale: "es", id });
      expect(
        (await unitsOf(document)).find(unit => unit.path === "seo#.metaTitle")
          ?.value
      ).toBe("Meta es");
    }
  );

  it.each(SITES)(
    "$kind: dismisses a suggestion for a component text",
    async ({ dialect, kind }) => {
      await boot(dialect);
      const document = await made(kind, {
        code: "a-1",
        features: [{ label: "Fast" }],
      });
      const [first] = await featureIds(document);
      const id = await submitSuggestion(
        document,
        TRUSTED,
        suggested(
          [{ field: "features" }, { row: first }, { field: "label" }],
          "rápido",
          "Fast"
        )
      );
      await dismissSuggestion(document, ANN, { locale: "es", id });
      expect(await t!.adapter.select<{ id: string }>(SUGGESTIONS)).toHaveLength(
        0
      );
      expect(
        (await unitsOf(document)).find(
          unit => unit.path === `features#${first}.label`
        )?.suggestion
      ).toBeNull();
    }
  );
});

describe.each(getConfiguredTestDialects())(
  "a Single whose only text is a top-level component (%s)",
  dialect => {
    it("records a component text saved in Spanish, and keeps the source text it was made from", async () => {
      await boot(dialect);
      await made("single", { code: "a-1", seo: { metaTitle: "Meta" } });
      const saved = await singles().update(
        "landing",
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
        },
        { overrideAccess: true, locale: "es", user: { id: "ann" } }
      );
      expect(saved).toMatchObject({ success: true });
      // The Single has no translation table, yet the Spanish save of its
      // component's text is recorded in Spanish, as made from the English.
      const records = await t!.adapter.select<{
        scopeSlug: string;
        locale: string;
        fieldPath: string;
        sourceLocale: string | null;
      }>(PROVENANCE);
      expect(records).toContainEqual(
        expect.objectContaining({
          scopeSlug: "landing",
          locale: "es",
          fieldPath: "seo#.metaTitle",
          sourceLocale: "en",
        })
      );
      const kept = await t!.adapter.select<{
        scopeSlug: string;
        fieldPath: string;
        sourceLocale: string;
      }>(TRANSLATION_SOURCES_TABLE);
      expect(kept).toContainEqual(
        expect.objectContaining({
          scopeSlug: "landing",
          fieldPath: "seo#.metaTitle",
          sourceLocale: "en",
        })
      );
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a Single without the localized flag, its text kept per language (%s)",
  dialect => {
    // Broken by the overview asking for the Single's own flag, as it did: a site that keeps every
    // translatable value per language stores such a Single's component text in each language, and
    // its read carried no overview at all.
    it("gives it an overview of its component text", async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: true,
        localization: { locales: ["en", "es", "fr"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "co_unflagged_feature",
            localized: true,
            fields: [text({ name: "label" })],
          }),
        ],
        singles: [
          defineSingle({
            slug: "co_unflagged",
            fields: [
              fieldGroup({
                name: "features",
                component: "co_unflagged_feature",
                repeatable: true,
              }),
            ],
          }),
        ],
      });
      const as = { overrideAccess: true, user: { id: "ann" } };
      const write = async (
        locale: string,
        data: Record<string, unknown>
      ): Promise<void> => {
        const saved = await singles().update(
          "co_unflagged",
          { ...data, _overwrite: true },
          { ...as, locale }
        );
        expect(saved, JSON.stringify(saved)).toMatchObject({ success: true });
      };
      const overviewOf = async (): Promise<
        Record<string, LocaleTranslationMeta>
      > => {
        const read = await singles().get("co_unflagged", {
          overrideAccess: true,
          translationStatus: true,
        });
        expect(read.success, JSON.stringify(read)).toBe(true);
        const overview = (read.data as Record<string, unknown>)
          ._translations as Record<string, LocaleTranslationMeta> | undefined;
        expect(overview, "the read carries a language overview").toBeDefined();
        return overview!;
      };

      await write("en", { features: [{ label: "Fast" }] });
      const made_ = await singles().get("co_unflagged", {
        overrideAccess: true,
        locale: "en",
      });
      const [id] = (
        made_.data as unknown as { features: { id: string }[] }
      ).features.map(row => row.id);
      // Spanish holds the component's text alone.
      await write("es", { features: [{ id, label: "rápido" }] });

      const translated = await overviewOf();
      expect(translated.en.translated).toBe(true);
      expect(translated.es.translated).toBe(true);
      // CONTROL: French holds nothing anywhere.
      expect(translated.fr.translated).toBe(false);
      // Written after the English: not out of date.
      expect(translated.es.stale).toBeUndefined();

      // A second later, so the English change is written after the Spanish on a dialect whose
      // timestamps keep whole seconds.
      await new Promise(resolve => setTimeout(resolve, 1100));
      await write("en", { features: [{ id, label: "Quick" }] });
      const moved = await overviewOf();
      expect(moved.es.translated).toBe(true);
      expect(moved.es.stale).toBe(true);
      expect(moved.fr.stale).toBeUndefined();
      expect(moved.en.stale).toBeUndefined();
    });
  }
);
