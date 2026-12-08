/**
 * The text of a top-level component held in a draft: its record follows the instance it belongs
 * to, by the id the instance is saved with once the draft goes live, and an instance a held edit
 * leaves out stays live, its records with it, until the draft is published.
 *
 * The plausible broken implementations record a draft's added instance before the component save
 * gives it its id (no record at the path the instance is saved under once live), or forget an
 * instance's records in every language when a held edit leaves it out, though a held edit writes
 * no component rows and the instance is still live.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { resetSessionStandingForTests } from "../../../../auth/session/session-standing";
import {
  userWhoMay,
} from "../../../../__tests__/fixtures/permission-holders";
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
import type { CollectionsHandler } from "../../../../services/collections-handler";
import type { SingleEntryService } from "../../../../services/singles/single-entry-service";
import type { TranslatedDocument } from "../document-access";
import { valueFingerprint } from "../../provenance/value-fingerprint";
import { unitProvenancePath } from "../unit-address";

/**
 * The only email the guarded text's rule admits, which no caller the tests
 * sign in carries: the fixture's users are named by their id.
 */
const AUTHOR_EMAIL = "author@example.test";
const onlyAuthor = ({ user }: { user: unknown }) =>
  (user as { email?: string } | null)?.email === AUTHOR_EMAIL;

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

/** A site whose collection and Single both hold an edit to a published document as a draft. */
async function boot(dialect: TestDialect): Promise<void> {
  t = await createTestNextly({
    dialect,
    localization: { locales: ["en", "es", "fr"], defaultLocale: "en" },
    fieldGroups: [
      // A repeatable component, whose instances each hold two texts of their own.
      defineFieldGroup({
        slug: "chd_feature",
        localized: true,
        fields: [
          text({ name: "label" }),
          text({ name: "note" }),
          // One a caller the rule does not admit may not change: a held edit
          // of it keeps what the draft replaces.
          text({ name: "locked", access: { update: onlyAuthor } }),
        ],
      }),
      // A single component holding one text, for a collection whose only text
      // is that component's.
      defineFieldGroup({
        slug: "cu_seo",
        localized: true,
        fields: [text({ name: "metaTitle" })],
      }),
    ],
    collections: [
      defineCollection({
        slug: "pages",
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title", localized: true }),
          fieldGroup({
            name: "features",
            component: "chd_feature",
            repeatable: true,
          }),
        ],
      }),
      // Its only text is a top-level component's: it has no translation table
      // of its own.
      defineCollection({
        slug: "cu_seo_only",
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [fieldGroup({ name: "seo", component: "cu_seo" })],
      }),
    ],
    singles: [
      defineSingle({
        slug: "home",
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title", localized: true }),
          fieldGroup({
            name: "features",
            component: "chd_feature",
            repeatable: true,
          }),
        ],
      }),
    ],
  });
}

const handler = () => container.get<CollectionsHandler>("collectionsHandler");
const singles = () => container.get<SingleEntryService>("singleEntryService");

/** The path a feature instance's label is recorded under. */
const labelPath = (id: string): string =>
  unitProvenancePath([{ field: "features" }, { row: id }, { field: "label" }]);

/** The saved ids of the document's live feature instances, in order, as read in `locale`. */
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

/** The records of the document's language. */
async function recordsOf(
  document: TranslatedDocument,
  locale: string
): Promise<
  {
    fieldPath: string;
    partState: string;
    origin: string;
    engine: string | null;
    sourceLocale: string | null;
    valueFingerprint: string | null;
  }[]
> {
  const rows = await t!.adapter.select<{
    scopeSlug: string;
    entryId: string;
    locale: string;
    fieldPath: string;
    partState: string;
    origin: string;
    engine: string | null;
    sourceLocale: string | null;
    valueFingerprint: string | null;
  }>(PROVENANCE);
  return rows.filter(
    row =>
      row.scopeSlug === document.slug &&
      row.locale === locale &&
      (document.kind === "single" || row.entryId === document.id)
  );
}

/**
 * The document's record of one text path in one language and part, or none
 * where it has no record there.
 */
async function recordAt(
  document: TranslatedDocument,
  locale: string,
  fieldPath: string,
  partState: string
): Promise<
  | {
      fieldPath: string;
      partState: string;
      origin: string;
      engine: string | null;
      sourceLocale: string | null;
    }
  | undefined
> {
  return (await recordsOf(document, locale)).find(
    row => row.fieldPath === fieldPath && row.partState === partState
  );
}

/** The stored text of a collection's `seo` component in `locale`, as it is kept there. */
async function storedSeoTitle(
  document: TranslatedDocument,
  locale: string
): Promise<string | undefined> {
  if (document.kind !== "collection") {
    throw new Error("The seo component is a collection's field.");
  }
  const read = await handler().getEntry({
    collectionName: document.slug,
    entryId: document.id,
    overrideAccess: true,
    locale,
    fallbackLocale: false,
  });
  return (read.data as unknown as { seo: { metaTitle?: string } }).seo
    ?.metaTitle;
}

/** The languages the document holds a pending change for. */
async function pendingLocales(document: TranslatedDocument): Promise<string[]> {
  const rows = await t!.adapter.select<{
    locale: string | null;
    entryId: string;
  }>("nextly_versions", {
    where: {
      and: [
        { column: "scopeSlug", op: "=", value: document.slug },
        { column: "isAutosave", op: "=", value: false },
        { column: "versionNo", op: "IS NULL" },
        { column: "status", op: "=", value: "draft" },
      ],
    },
  });
  return rows
    .filter(row => document.kind === "single" || row.entryId === document.id)
    .map(row => row.locale ?? "(none)")
    .sort();
}

describe.each(getConfiguredTestDialects())(
  "a top-level component's text held in a draft (%s)",
  dialect => {
    it("records the text of an instance a held draft added, once Publish all puts it live", async () => {
      await boot(dialect);
      const created = await handler().createEntry(
        { collectionName: "pages", overrideAccess: true, locale: "en" },
        {
          title: "A page",
          features: [{ label: "Fast" }],
          status: "published",
        }
      );
      expect(created.success, JSON.stringify(created)).toBe(true);
      const document: TranslatedDocument = {
        kind: "collection",
        slug: "pages",
        id: (created.data as { id: string }).id,
      };
      const [first] = await featureIds(document);
      const at = { collectionName: "pages", entryId: document.id };
      // Spanish goes live with its own text for the one instance.
      const live = await handler().updateEntry(
        { ...at, overrideAccess: true, locale: "es" },
        {
          title: "Una página",
          features: [{ id: first, label: "rápido" }],
          status: "published",
          _overwrite: true,
        }
      );
      expect(live.success, JSON.stringify(live)).toBe(true);
      // A Spanish edit adding an instance is held, not put live.
      const held = await handler().updateEntry(
        { ...at, overrideAccess: true, locale: "es" },
        {
          features: [{ id: first, label: "rápido" }, { label: "nuevo" }],
          _overwrite: true,
        }
      );
      expect(held.success, JSON.stringify(held)).toBe(true);
      // POPULATION CONTROL: the addition is pending, not live.
      expect(await pendingLocales(document)).toEqual(["es"]);
      expect(await featureIds(document, "es")).toEqual([first]);

      const published = await handler().publishAllLocales({
        ...at,
        overrideAccess: true,
        data: { _overwrite: true },
      });
      expect(published.success, JSON.stringify(published)).toBe(true);
      expect(await pendingLocales(document)).toEqual([]);
      const ids = await featureIds(document, "es");
      const added = ids.find(each => each !== first);
      expect(added).toBeDefined();
      // Recorded by the id the publish saved the instance with, live.
      expect(await recordsOf(document, "es")).toContainEqual(
        expect.objectContaining({
          fieldPath: labelPath(added as string),
          partState: "live",
        })
      );
    });

    it("keeps the live records of an instance a held edit removes", async () => {
      await boot(dialect);
      const document: TranslatedDocument = { kind: "single", slug: "home" };
      const english = await singles().update(
        "home",
        {
          title: "Home",
          features: [{ label: "Fast" }, { label: "Slow" }],
          status: "published",
          _overwrite: true,
        },
        { overrideAccess: true, locale: "en" }
      );
      expect(english).toMatchObject({ success: true });
      const [kept, removed] = await featureIds(document);
      // Both instances' texts go live in Spanish.
      const spanish = await singles().update(
        "home",
        {
          title: "Inicio",
          features: [
            { id: kept, label: "rápido" },
            { id: removed, label: "lento" },
          ],
          status: "published",
          _overwrite: true,
        },
        { overrideAccess: true, locale: "es" }
      );
      expect(spanish).toMatchObject({ success: true });
      const liveAt = async (path: string) =>
        (await recordsOf(document, "es")).some(
          row => row.fieldPath === path && row.partState === "live"
        );
      // POPULATION CONTROL: the instance about to be left out has a live
      // Spanish record.
      expect(await liveAt(labelPath(removed))).toBe(true);

      // A Spanish edit keeping the first instance alone is held.
      const held = await singles().update(
        "home",
        { features: [{ id: kept, label: "rápido" }], _overwrite: true },
        { overrideAccess: true, locale: "es" }
      );
      expect(held).toMatchObject({ success: true });
      expect(await pendingLocales(document)).toEqual(["es"]);
      // The instance is still live, and so are its records.
      expect(await featureIds(document, "es")).toEqual([kept, removed]);
      expect(await liveAt(labelPath(removed))).toBe(true);
      expect(await liveAt(labelPath(kept))).toBe(true);
    });

    // Broken by a published draft's patch that holds no text of its own being read as a field
    // the publish cleared: the live records of the texts it had left out went with the one it
    // cleared, though their values stayed live.
    it("keeps the live records of the texts a published draft's patch leaves out", async () => {
      await boot(dialect);
      const created = await handler().createEntry(
        { collectionName: "pages", overrideAccess: true, locale: "en" },
        {
          title: "A page",
          features: [
            { label: "Fast", note: "F" },
            { label: "Slow", note: "S" },
          ],
          status: "published",
        }
      );
      expect(created.success, JSON.stringify(created)).toBe(true);
      const document: TranslatedDocument = {
        kind: "collection",
        slug: "pages",
        id: (created.data as { id: string }).id,
      };
      const [first, second] = await featureIds(document);
      const at = { collectionName: "pages", entryId: document.id };
      // Spanish goes live with its own two texts for each instance.
      const live = await handler().updateEntry(
        { ...at, overrideAccess: true, locale: "es" },
        {
          title: "Una página",
          features: [
            { id: first, label: "rápido", note: "n-es" },
            { id: second, label: "lento", note: "s-es" },
          ],
          status: "published",
          _overwrite: true,
        }
      );
      expect(live.success, JSON.stringify(live)).toBe(true);
      /** The path a feature instance's note is recorded under. */
      const notePath = (id: string) =>
        unitProvenancePath([
          { field: "features" },
          { row: id },
          { field: "note" },
        ]);
      const liveAt = async (path: string) =>
        (await recordsOf(document, "es")).some(
          row => row.fieldPath === path && row.partState === "live"
        );
      // POPULATION CONTROL: each text of both instances has a live Spanish
      // record.
      expect(await liveAt(labelPath(first))).toBe(true);
      expect(await liveAt(notePath(first))).toBe(true);
      expect(await liveAt(labelPath(second))).toBe(true);
      expect(await liveAt(notePath(second))).toBe(true);

      // A Spanish edit that gives one instance's label as blank, and names the
      // other with no text at all, is held.
      const held = await handler().updateEntry(
        { ...at, overrideAccess: true, locale: "es" },
        {
          features: [{ id: first, label: "" }, { id: second }],
          _overwrite: true,
        }
      );
      expect(held.success, JSON.stringify(held)).toBe(true);
      expect(await pendingLocales(document)).toEqual(["es"]);

      const published = await handler().publishAllLocales({
        ...at,
        overrideAccess: true,
        data: { _overwrite: true },
      });
      expect(published.success, JSON.stringify(published)).toBe(true);
      expect(await pendingLocales(document)).toEqual([]);
      // The label the draft cleared lost its record. The note beside it, and
      // both texts of the instance the patch named alone, were left out: each
      // keeps its own.
      expect(await liveAt(labelPath(first))).toBe(false);
      expect(await liveAt(notePath(first))).toBe(true);
      expect(await liveAt(labelPath(second))).toBe(true);
      expect(await liveAt(notePath(second))).toBe(true);
      // Their values stayed live with their records: the labels as they are
      // stored, the cleared one empty, the one left out still its own — read
      // without a fallback, so a blank is the blank it is stored as.
      const stored = await handler().getEntry({
        ...at,
        overrideAccess: true,
        locale: "es",
        fallbackLocale: false,
      });
      expect(
        (
          stored.data as unknown as {
            features: { label: string | null; note: string }[];
          }
        ).features.map(row => ({ label: row.label, note: row.note }))
      ).toEqual([
        { label: null, note: "n-es" },
        { label: "lento", note: "s-es" },
      ]);
    });

    // Broken by the held edit of a collection with no translation table of its
    // own recording nothing: the recording returned before it looked at the
    // component write, so a publish could not move the saved claim live and
    // recorded the text from the publisher's context instead.
    it("records a held component edit of a collection with no translation table, and moves its claim live on publish", async () => {
      await boot(dialect);
      const created = await handler().createEntry(
        { collectionName: "cu_seo_only", overrideAccess: true, locale: "en" },
        { seo: { metaTitle: "Meta" }, status: "published" }
      );
      expect(created.success, JSON.stringify(created)).toBe(true);
      const document: TranslatedDocument = {
        kind: "collection",
        slug: "cu_seo_only",
        id: (created.data as { id: string }).id,
      };
      const at = { collectionName: "cu_seo_only", entryId: document.id };
      // Spanish goes live with its own text for the component.
      const live = await handler().updateEntry(
        { ...at, overrideAccess: true, locale: "es" },
        { seo: { metaTitle: "Meta es" }, status: "published", _overwrite: true }
      );
      expect(live.success, JSON.stringify(live)).toBe(true);
      // A Spanish edit of the component text alone is held: the collection
      // has no translation table of its own, and the edit names no status.
      // The edit claims its text was made by an engine, which a publish that
      // recorded the text from its own context would not say of it.
      const held = await handler().updateEntry(
        { ...at, overrideAccess: true, locale: "es" },
        {
          seo: { metaTitle: "Meta es 2" },
          _provenance: {
            "seo#.metaTitle": { origin: "machine", engine: "e1" },
          },
          _overwrite: true,
        }
      );
      expect(held.success, JSON.stringify(held)).toBe(true);
      // POPULATION CONTROL: the edit is pending, and the live text stands.
      expect(await pendingLocales(document)).toEqual(["es"]);
      expect(await storedSeoTitle(document, "es")).toBe("Meta es");
      // The held edit's text is recorded as the language's draft, with the
      // claim the held save made.
      expect(
        await recordAt(document, "es", "seo#.metaTitle", "draft")
      ).toMatchObject({
        origin: "machine",
        engine: "e1",
        sourceLocale: "en",
      });

      const published = await handler().publishAllLocales({
        ...at,
        overrideAccess: true,
        data: { _overwrite: true },
      });
      expect(published.success, JSON.stringify(published)).toBe(true);
      expect(await pendingLocales(document)).toEqual([]);
      // The draft's record moved live with its claim: a publish does not
      // record the text from its own context instead.
      expect(
        await recordAt(document, "es", "seo#.metaTitle", "live")
      ).toMatchObject({
        origin: "machine",
        engine: "e1",
        sourceLocale: "en",
      });
      // And the text the record describes is the one the draft held.
      expect(await storedSeoTitle(document, "es")).toBe("Meta es 2");
    });

    /** The path a feature instance's guarded text is recorded under. */
    const lockedPath = (instanceId: string): string =>
      unitProvenancePath([
        { field: "features" },
        { row: instanceId },
        { field: "locked" },
      ]);

    it("records a held draft's component text by what the draft keeps, never by what was sent", async () => {
      await boot(dialect);
      // A caller who may update the Single, and whom the guarded text's rule
      // does not admit.
      const writerId = await userWhoMay(t, "held-writer", "update", ["home"]);
      const document: TranslatedDocument = { kind: "single", slug: "home" };
      const english = await singles().update(
        "home",
        {
          title: "Home",
          features: [{ label: "Fast", locked: "kept" }],
          status: "published",
          _overwrite: true,
        },
        { overrideAccess: true, locale: "en" }
      );
      expect(english).toMatchObject({ success: true });
      const [instance] = await featureIds(document);
      const spanish = await singles().update(
        "home",
        {
          title: "Inicio",
          features: [
            { id: instance, label: "rápido", locked: "guardado" },
          ],
          status: "published",
          _overwrite: true,
        },
        { overrideAccess: true, locale: "es" }
      );
      expect(spanish).toMatchObject({ success: true });

      // The held edit changes both texts. The guarded one is kept at what the
      // draft replaces, so the draft's record of it describes the value the
      // draft holds — the live one — and never the value that was sent.
      const held = await singles().update(
        "home",
        {
          features: [
            { id: instance, label: "rápido 2", locked: "enviado" },
          ],
          _overwrite: true,
        },
        {
          user: { id: writerId, email: "held-writer@example.test", roles: [] },
          locale: "es",
        }
      );
      expect(held).toMatchObject({ success: true });
      const draftRows = (await recordsOf(document, "es")).filter(
        row => row.partState === "draft"
      );
      // The text the caller may change is recorded as this draft's, at the
      // value it was sent.
      expect(draftRows).toContainEqual(
        expect.objectContaining({
          fieldPath: labelPath(instance),
          valueFingerprint: valueFingerprint("rápido 2"),
        })
      );
      // The text the caller may not change is recorded at what the draft
      // keeps — the live value — never at what was sent.
      expect(draftRows).not.toContainEqual(
        expect.objectContaining({
          fieldPath: lockedPath(instance),
          valueFingerprint: valueFingerprint("enviado"),
        })
      );
    });
  }
);
