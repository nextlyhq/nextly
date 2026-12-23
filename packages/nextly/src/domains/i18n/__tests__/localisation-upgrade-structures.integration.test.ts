/**
 * `nextly migrate`'s data steps bring a repeater or group an earlier release kept whole per
 * language into one structure across languages: where every language's value has the default
 * language's rows, ids, order and shared values, the structure goes to the main table and each
 * language keeps its own text by row; where any language differs, the upgrade refuses, naming the
 * document and field, and a dry run lists it the same way. The Schema Builder's definitions lose
 * `localized` on such a field.
 *
 * The plausible broken upgrades: one that takes the default language's whole value and drops the
 * other languages' text; one that converts a document whose languages differ, so one language's
 * rows or order silently replace another's; one that refuses without naming what differs; one that
 * leaves the flag on a stored definition; and one that converts again on a second run.
 */
import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";

import { LOCALISATION_DATA_STEPS } from "../../../cli/commands/upgrade-steps";
import {
  chips,
  date,
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  group,
  json,
  number,
  relationship,
  repeater,
  richText,
  select,
  text,
} from "../../../config";
import { clearServices } from "../../../di/register";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { parsedValue } from "../../../shared/lib/json-column-value";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { VERSIONS_TABLE } from "../../../schemas/versions/types";
import { WORKING_DRAFT_SHAPE } from "../../versions/versions-repository";
import { workingDraftKey } from "../../versions/working-draft-key";
import { _resetPerLanguageStorage } from "../per-language-storage";

import {
  migrateData,
  openUpgradeDatabase,
  previewMigrateData,
  type UpgradeDatabase,
} from "./helpers/localisation-upgrade-fixture";

// Written for per-language storage, as every installation now runs it; `nextly migrate` then runs
// the localisation data steps.
perLanguageStorageSuite();

const SLUG = "slideshows";
const TABLE = `dc_${SLUG}`;
const LANGUAGES_TABLE = `${TABLE}_locales`;

const SLIDESHOWS = defineCollection({
  slug: SLUG,
  localized: true,
  fields: [
    text({ name: "title" }),
    repeater({
      name: "slides",
      fields: [text({ name: "caption" }), number({ name: "rank" })],
    }),
    group({
      name: "seo",
      fields: [text({ name: "headline" }), number({ name: "weight" })],
    }),
    // A group in a group, each value shared or translated where it stands.
    group({
      name: "frame",
      fields: [
        group({
          name: "inside",
          fields: [
            text({ name: "headline" }),
            number({ name: "weight" }),
            number({ name: "height" }),
          ],
        }),
      ],
    }),
    // Groups sharing one value of another kind beside their text.
    group({
      name: "opening",
      fields: [text({ name: "headline" }), date({ name: "day" })],
    }),
    group({
      name: "season",
      fields: [
        text({ name: "headline" }),
        number({ name: "seats" }),
        date({ name: "day" }),
      ],
    }),
    group({
      name: "ranking",
      fields: [
        text({ name: "headline" }),
        number({ name: "scores", hasMany: true }),
      ],
    }),
    group({
      name: "format",
      fields: [
        text({ name: "headline" }),
        select({
          name: "size",
          options: [
            { label: "Small", value: "small" },
            { label: "Large", value: "large" },
          ],
        }),
      ],
    }),
    group({
      name: "lead",
      fields: [
        text({ name: "headline" }),
        relationship({ name: "show", relationTo: SLUG }),
        relationship({ name: "others", relationTo: SLUG, hasMany: true }),
        relationship({ name: "about", relationTo: [SLUG, "upboards"] }),
      ],
    }),
    group({
      name: "stock",
      fields: [
        text({ name: "headline" }),
        text({ name: "code", localized: false }),
      ],
    }),
    // A group telling itself by its number, beside a related document and beside a list.
    group({
      name: "booking",
      fields: [
        text({ name: "headline" }),
        number({ name: "seats" }),
        relationship({ name: "show", relationTo: SLUG }),
        relationship({ name: "others", relationTo: SLUG, hasMany: true }),
      ],
    }),
    group({
      name: "cast",
      fields: [
        text({ name: "headline" }),
        number({ name: "parts" }),
        repeater({
          name: "people",
          fields: [text({ name: "label" }), number({ name: "rank" })],
        }),
      ],
    }),
    // Groups sharing a container that translates nothing: a list, and field groups of each form.
    group({
      name: "board",
      fields: [
        text({ name: "headline" }),
        number({ name: "points" }),
        repeater({ name: "scores", fields: [number({ name: "value" })] }),
        group({ name: "extra", fields: [number({ name: "value" })] }),
      ],
    }),
    group({
      name: "tally",
      fields: [
        text({ name: "headline" }),
        number({ name: "points" }),
        repeater({ name: "scores", fields: [number({ name: "value" })] }),
        group({ name: "extra", fields: [number({ name: "value" })] }),
      ],
    }),
    group({
      name: "badge",
      fields: [
        text({ name: "headline" }),
        number({ name: "points" }),
        fieldGroup({ name: "stat", component: "upstat" }),
        fieldGroup({ name: "stats", component: "upstat", repeatable: true }),
        fieldGroup({
          name: "kinds",
          components: ["upstat", "upmark"],
          repeatable: true,
        }),
      ],
    }),
    group({
      name: "deep",
      fields: [
        text({ name: "headline" }),
        group({
          name: "inside",
          fields: [
            repeater({ name: "scores", fields: [number({ name: "value" })] }),
          ],
        }),
      ],
    }),
    // A group sharing a value of every other kind that could be a text or a list of them.
    group({
      name: "mixed",
      fields: [
        text({ name: "headline" }),
        number({ name: "points" }),
        chips({ name: "tags" }),
        select({
          name: "sizes",
          hasMany: true,
          options: [
            { label: "Small", value: "small" },
            { label: "Large", value: "large" },
          ],
        }),
        json({ name: "data" }),
        text({ name: "code", localized: false }),
        richText({ name: "body", localized: false }),
      ],
    }),
    // A group holding no text: what a group is once its last text field is taken out.
    group({ name: "figures", fields: [number({ name: "weight" })] }),
    group({
      name: "totals",
      fields: [group({ name: "inside", fields: [number({ name: "weight" })] })],
    }),
    // A group whose own fields are all text, with a list inside: held whole for one language, it
    // has no key outside its text and containers, as the text alone has.
    group({
      name: "credits",
      fields: [
        text({ name: "author" }),
        repeater({
          name: "links",
          fields: [text({ name: "label" }), number({ name: "rank" })],
        }),
      ],
    }),
  ],
});

/** A rich text as its field stores it. */
const RICH = {
  root: {
    type: "root",
    children: [
      { type: "paragraph", children: [{ type: "text", text: "rico" }] },
    ],
  },
};

/** A component an earlier release held inline in a row's list, its instances given no id. */
const UP_CARD = defineFieldGroup({
  slug: "upcard",
  fields: [text({ name: "label" }), number({ name: "size" })],
});

const BOARDS = defineCollection({
  slug: "upboards",
  localized: true,
  fields: [
    text({ name: "title" }),
    repeater({
      name: "panels",
      fields: [
        number({ name: "position" }),
        fieldGroup({ name: "cards", component: "upcard", repeatable: true }),
      ],
    }),
  ],
});

/** A component holding no text: a container placing it translates nothing inside yet. */
const UP_STAT = defineFieldGroup({
  slug: "upstat",
  fields: [number({ name: "size" })],
});

const UP_MARK = defineFieldGroup({
  slug: "upmark",
  fields: [number({ name: "grade" })],
});

const TILES = defineCollection({
  slug: "uptiles",
  localized: true,
  fields: [
    text({ name: "title" }),
    repeater({
      name: "tiles",
      fields: [
        number({ name: "position" }),
        fieldGroup({ name: "stats", component: "upstat", repeatable: true }),
      ],
    }),
  ],
});

/** An entry whose only translated content is inside a list: no field of its own is a language's. */
const STRIPS = defineCollection({
  slug: "upstrips",
  localized: true,
  fields: [
    text({ name: "title", localized: false }),
    repeater({
      name: "frames",
      fields: [text({ name: "caption" }), number({ name: "rank" })],
    }),
  ],
});

const SITE = {
  collections: [SLIDESHOWS, BOARDS, TILES, STRIPS],
  singles: [],
  fieldGroups: [UP_CARD, UP_STAT, UP_MARK],
  localization: { locales: ["en", "es"], defaultLocale: "en" },
};

/** The one step under test, as `nextly migrate` lists it. */
const STRUCTURES_STEP = LOCALISATION_DATA_STEPS.filter(step =>
  step.title.startsWith("keep one structure")
);
/** The step splitting a whole-document pending change by part. */
const DRAFTS_STEP = LOCALISATION_DATA_STEPS.filter(step =>
  step.title.startsWith("split pending changes")
);

/** Booting a site takes most of the default timeout on MySQL alone. */
const BOOT_TIMEOUT = 90_000;

interface Slide {
  id: string;
  caption?: string | null;
  rank?: number | null;
}

describeEachDialect(
  "upgrading repeaters and groups translated whole",
  dialect => {
    let database: UpgradeDatabase | undefined;
    let t: TestNextly | undefined;

    afterEach(async () => {
      await t?.destroy();
      t = undefined;
      await database?.close();
      database = undefined;
      _resetPerLanguageStorage();
      vi.unstubAllEnvs();
    }, BOOT_TIMEOUT);

    async function boot(): Promise<TestNextly> {
      database = await openUpgradeDatabase(dialect);
      clearServices();
      _resetPerLanguageStorage();
      t = await createTestNextly({
        adapter: database.adapter as never,
        collections: [SLIDESHOWS, BOARDS, TILES, STRIPS],
        fieldGroups: [UP_CARD, UP_STAT, UP_MARK],
        localization: SITE.localization,
      });
      return t;
    }

    async function read(id: string, locale: string) {
      return (await t!.nextly.findByID({
        collection: SLUG,
        id,
        locale,
      })) as { slides: Slide[]; seo: { headline?: string; weight?: number } };
    }

    /**
     * An entry stored as an earlier release stored a repeater and a group translated whole: no
     * structure on the main table, and each language's whole value on its per-language row.
     */
    async function storedWhole(
      values: Record<string, { slides: Slide[]; seo: Record<string, unknown> }>
    ): Promise<string> {
      const created = await t!.nextly.create({
        collection: SLUG,
        locale: "en",
        data: { title: "Show" },
      });
      const id = (created.item as { id: string }).id;
      await t!.nextly.update({
        collection: SLUG,
        id,
        locale: "es",
        data: { title: "Muestra", _overwrite: true },
      });
      const adapter = database!.adapter;
      await adapter.update(
        TABLE,
        { slides: null, seo: null },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      for (const [locale, value] of Object.entries(values)) {
        await adapter.update(
          LANGUAGES_TABLE,
          {
            slides: JSON.stringify(value.slides),
            seo: JSON.stringify(value.seo),
          },
          {
            and: [
              { column: "_parent", op: "=", value: id },
              { column: "_locale", op: "=", value: locale },
            ],
          }
        );
      }
      return id;
    }

    /**
     * The entry's main-table structure of `slides`, as stored: read through a statement, as the
     * upgrade's own connection, which registers no content table, reads it.
     */
    async function storedStructure(id: string): Promise<unknown> {
      const [row] = await database!.adapter.queryStatement<{ slides: unknown }>(
        sql`SELECT ${sql.identifier("slides")} AS ${sql.identifier("slides")} FROM ${sql.identifier(TABLE)} WHERE ${sql.identifier("id")} = ${id}`
      );
      return parsedValue(row?.slides);
    }

    const sameRows = (captions: [string, string]) => ({
      slides: [
        { id: "r1", caption: captions[0], rank: 1 },
        { id: "r2", caption: captions[1], rank: 2 },
      ],
    });

    it(
      "keeps one structure on the main table, and each language's text by row",
      async () => {
        await boot();
        const id = await storedWhole({
          en: {
            ...sameRows(["first", "second"]),
            seo: { headline: "Read", weight: 5 },
          },
          es: {
            ...sameRows(["primero", "segundo"]),
            seo: { headline: "Lee", weight: 5 },
          },
        });

        await migrateData(database!.adapter, SITE, STRUCTURES_STEP);

        // The structure alone on the main table: ids, order and shared values, no language's text.
        expect(await storedStructure(id)).toEqual([
          { id: "r1", rank: 1 },
          { id: "r2", rank: 2 },
        ]);
        const en = await read(id, "en");
        const es = await read(id, "es");
        expect(
          en.slides.map(slide => [slide.id, slide.caption, slide.rank])
        ).toEqual([
          ["r1", "first", 1],
          ["r2", "second", 2],
        ]);
        expect(
          es.slides.map(slide => [slide.id, slide.caption, slide.rank])
        ).toEqual([
          ["r1", "primero", 1],
          ["r2", "segundo", 2],
        ]);
        expect(en.seo).toMatchObject({ headline: "Read", weight: 5 });
        expect(es.seo).toMatchObject({ headline: "Lee", weight: 5 });

        // Converted once: a second run finds nothing to do.
        expect(await STRUCTURES_STEP[0]!.pending(stepContext())).toBe(0);
      },
      BOOT_TIMEOUT
    );

    it(
      "stores no translation for a language whose text inside is all blank",
      async () => {
        await boot();
        const id = await storedWhole({
          en: {
            ...sameRows(["first", "second"]),
            seo: { headline: "Read", weight: 5 },
          },
          // Spanish has the rows, but no text in them: it is not translated.
          es: { ...sameRows(["", ""]), seo: { headline: "", weight: 5 } },
        });

        await migrateData(database!.adapter, SITE, STRUCTURES_STEP);

        const [row] = await database!.adapter.queryStatement<{
          slides: unknown;
          seo: unknown;
        }>(
          sql`SELECT ${sql.identifier("slides")} AS ${sql.identifier("slides")}, ${sql.identifier("seo")} AS ${sql.identifier("seo")} FROM ${sql.identifier(LANGUAGES_TABLE)} WHERE ${sql.identifier("_parent")} = ${id} AND ${sql.identifier("_locale")} = ${"es"}`
        );
        expect(row?.slides ?? null).toBeNull();
        expect(row?.seo ?? null).toBeNull();
        // English keeps its own text.
        expect(
          (await read(id, "en")).slides.map(slide => slide.caption)
        ).toEqual(["first", "second"]);
      },
      BOOT_TIMEOUT
    );

    it(
      "refuses a document whose languages differ, naming it, and changes nothing",
      async () => {
        await boot();
        const id = await storedWhole({
          en: {
            ...sameRows(["first", "second"]),
            seo: { headline: "Read", weight: 5 },
          },
          // Spanish holds the rows in another order.
          es: {
            slides: [
              { id: "r2", caption: "segundo", rank: 2 },
              { id: "r1", caption: "primero", rank: 1 },
            ],
            seo: { headline: "Lee", weight: 5 },
          },
        });

        // The dry run names it as the real run does.
        const plan = await previewMigrateData(database!.adapter, SITE);
        expect((plan.refusals ?? []).join("\n"), JSON.stringify(plan)).toMatch(
          new RegExp(
            `"${SLUG}", field "slides": document ${id}: es has other rows`
          )
        );

        const refused = migrateData(database!.adapter, SITE, STRUCTURES_STEP);
        await expect(refused).rejects.toThrow(
          new RegExp(
            `"${SLUG}", field "slides": document ${id}: es has other rows`
          )
        );
        // The group, the same in both languages, is not named.
        await expect(refused).rejects.not.toThrow(/field "seo"/);
        expect(await storedStructure(id)).toBeNull();
      },
      BOOT_TIMEOUT
    );

    it(
      "takes `localized` off a stored definition's repeater and group, keeping the flags inside",
      async () => {
        await boot();
        const adapter = database!.adapter;
        const [registered] = await adapter.select<{ fields: unknown }>(
          "dynamic_collections",
          {
            columns: ["fields"],
            where: { and: [{ column: "slug", op: "=", value: SLUG }] },
          }
        );
        const flagged = (
          parsedValue(registered!.fields) as Record<string, unknown>[]
        ).map(field =>
          field.name === "slides" || field.name === "seo"
            ? { ...field, localized: true }
            : field
        );
        await adapter.update(
          "dynamic_collections",
          { fields: JSON.stringify(flagged) },
          { and: [{ column: "slug", op: "=", value: SLUG }] }
        );

        await migrateData(adapter, SITE, STRUCTURES_STEP);

        const [stored] = await adapter.select<{ fields: unknown }>(
          "dynamic_collections",
          {
            columns: ["fields"],
            where: { and: [{ column: "slug", op: "=", value: SLUG }] },
          }
        );
        const fields = parsedValue(stored!.fields) as Record<string, unknown>[];
        const byName = (name: string) =>
          fields.find(field => field.name === name);
        expect(byName("slides")).not.toHaveProperty("localized");
        expect(byName("seo")).not.toHaveProperty("localized");
        expect(byName("slides")).toMatchObject({ type: "repeater" });
      },
      BOOT_TIMEOUT
    );

    it(
      "splits a pending change holding a repeater whole: its text to the language's draft by row, no shared draft for an unchanged structure",
      async () => {
        await boot();
        const created = await t!.nextly.create({
          collection: SLUG,
          locale: "en",
          data: {
            title: "Show",
            slides: [
              { caption: "first", rank: 1 },
              { caption: "second", rank: 2 },
            ],
          },
        });
        const id = (created.item as { id: string }).id;
        const [first, second] = (await read(id, "en")).slides;
        const ref = {
          scopeKind: "collection" as const,
          scopeSlug: SLUG,
          entryId: id,
        };
        // As an earlier release held it: the whole document in Spanish, the repeater whole,
        // its rows and order as live.
        await database!.adapter.insert(
          VERSIONS_TABLE,
          {
            id: crypto.randomUUID(),
            scopeKind: "collection",
            scopeSlug: SLUG,
            entryId: id,
            versionNo: null,
            status: "draft",
            isAutosave: false,
            snapshot: JSON.stringify({
              title: "Muestra",
              slides: [
                { id: first!.id, caption: "primero", rank: 1 },
                { id: second!.id, caption: "segundo", rank: 2 },
              ],
            }),
            label: null,
            locale: "es",
            draftKey: workingDraftKey(ref, "es"),
            sourceVersionNo: null,
            createdBy: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          { returning: [] }
        );

        await migrateData(database!.adapter, SITE, DRAFTS_STEP);

        const rows = await database!.adapter.select<{
          locale: string | null;
          snapshot: unknown;
        }>(VERSIONS_TABLE, {
          where: {
            and: [
              { column: "entryId", op: "=", value: id },
              ...WORKING_DRAFT_SHAPE,
            ],
          },
        });
        const bySlot = Object.fromEntries(
          rows.map(row => [row.locale ?? "shared", parsedValue(row.snapshot)])
        ) as Record<string, Record<string, unknown>>;
        // The structure equals live, so it starts no shared change; the text is Spanish's, by row.
        expect(Object.keys(bySlot)).toEqual(["es"]);
        expect(bySlot.es!.slides).toEqual({
          [first!.id]: { caption: "primero" },
          [second!.id]: { caption: "segundo" },
        });
        expect(bySlot.es!.title).toBe("Muestra");
      },
      BOOT_TIMEOUT
    );

    /**
     * Stores `snapshot` as an earlier release held a pending change of `id` for `locale`: its row
     * says nothing of the parts it holds, unless `parts` gives what a later one records.
     */
    async function heldWhole(
      id: string,
      locale: string | null,
      snapshot: Record<string, unknown>,
      parts: { changedLocales?: string; sharedChanged?: boolean } = {},
      slug = SLUG
    ): Promise<void> {
      const ref = {
        scopeKind: "collection" as const,
        scopeSlug: slug,
        entryId: id,
      };
      await database!.adapter.insert(
        VERSIONS_TABLE,
        {
          id: crypto.randomUUID(),
          scopeKind: "collection",
          scopeSlug: slug,
          entryId: id,
          versionNo: null,
          status: "draft",
          isAutosave: false,
          snapshot: JSON.stringify(snapshot),
          label: null,
          locale,
          draftKey: workingDraftKey(ref, locale),
          sourceVersionNo: null,
          ...parts,
          createdBy: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        { returning: [] }
      );
    }

    /** A pending change of `id` as a save stores it: `locale`'s text alone, and its row says so. */
    const heldByPart = (
      id: string,
      locale: string,
      snapshot: Record<string, unknown>,
      slug = SLUG
    ) =>
      heldWhole(
        id,
        locale,
        snapshot,
        { changedLocales: JSON.stringify([locale]), sharedChanged: false },
        slug
      );

    /** `id`'s pending changes as stored, every column. */
    const storedDrafts = (id: string) =>
      database!.adapter.select<Record<string, unknown>>(VERSIONS_TABLE, {
        where: {
          and: [
            { column: "entryId", op: "=", value: id },
            ...WORKING_DRAFT_SHAPE,
          ],
        },
        orderBy: [{ column: "id", direction: "asc" }],
      });

    /** `id`'s pending changes, by slot (`shared` for the one kept under no language). */
    async function draftsBySlot(
      id: string
    ): Promise<Record<string, Record<string, unknown>>> {
      const rows = await database!.adapter.select<{
        locale: string | null;
        snapshot: unknown;
      }>(VERSIONS_TABLE, {
        where: {
          and: [
            { column: "entryId", op: "=", value: id },
            ...WORKING_DRAFT_SHAPE,
          ],
        },
      });
      return Object.fromEntries(
        rows.map(row => [row.locale ?? "shared", parsedValue(row.snapshot)])
      ) as Record<string, Record<string, unknown>>;
    }

    // A group whose own fields are all text, held whole by an earlier release's pending change,
    // reads the same as its text alone. Taken for the text alone, the group the change brings into
    // being (live holds none) gets no shared change, and a publish lays the text on no group: lost.
    it(
      "splits a pending change creating a group that holds only text: the group comes to be in the shared draft, once",
      async () => {
        await boot();
        const created = await t!.nextly.create({
          collection: SLUG,
          locale: "en",
          data: { title: "Show" },
        });
        const id = (created.item as { id: string }).id;
        await heldWhole(id, "es", {
          title: "Muestra",
          credits: { author: "Ana" },
        });

        await migrateData(database!.adapter, SITE, DRAFTS_STEP);

        const drafts = await draftsBySlot(id);
        // The group's structure, empty since it holds only text, is the shared draft's.
        expect(drafts.shared?.credits).toEqual({});
        expect(drafts.es?.credits).toEqual({ author: "Ana" });
        expect(drafts.es?.title).toBe("Muestra");
        // Split once: a second run finds nothing to do.
        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(0);
      },
      BOOT_TIMEOUT
    );

    // A group holding only text at its own level, whose list inside an earlier release's pending
    // change adds a row to: taken for the text alone, the new row has no shared change and is lost.
    it(
      "splits a pending change adding a row inside a group's list: the rows to the shared draft, their text by row",
      async () => {
        await boot();
        const created = await t!.nextly.create({
          collection: SLUG,
          locale: "en",
          data: {
            title: "Show",
            credits: { author: "Ana", links: [{ label: "site", rank: 1 }] },
          },
        });
        const id = (created.item as { id: string }).id;
        const live = (await t!.nextly.findByID({
          collection: SLUG,
          id,
          locale: "en",
        })) as { credits: { links: { id: string }[] } };
        const first = live.credits.links[0]!.id;
        await heldWhole(id, "es", {
          title: "Muestra",
          credits: {
            author: "Ana",
            links: [
              { id: first, label: "sitio", rank: 1 },
              { id: "l2", label: "blog", rank: 2 },
            ],
          },
        });

        await migrateData(database!.adapter, SITE, DRAFTS_STEP);

        const drafts = await draftsBySlot(id);
        expect(drafts.shared?.credits).toEqual({
          links: [
            { id: first, rank: 1 },
            { id: "l2", rank: 2 },
          ],
        });
        expect(drafts.es?.credits).toEqual({
          author: "Ana",
          links: { [first]: { label: "sitio" }, l2: { label: "blog" } },
        });
        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(0);
      },
      BOOT_TIMEOUT
    );

    /** An entry live in English with a group of each kind, and the id of its one link. */
    async function live(): Promise<{ id: string; link: string }> {
      const created = await t!.nextly.create({
        collection: SLUG,
        locale: "en",
        data: {
          title: "Show",
          seo: { headline: "Read", weight: 5 },
          credits: { author: "Ana", links: [{ label: "site", rank: 1 }] },
        },
      });
      const id = (created.item as { id: string }).id;
      const entry = (await t!.nextly.findByID({
        collection: SLUG,
        id,
        locale: "en",
      })) as { credits: { links: { id: string }[] } };
      return { id, link: entry.credits.links[0]!.id };
    }

    /** The whole value an earlier release held, `retired` a field the site has taken out since. */
    const whole = (link: string) => ({
      title: "Muestra",
      seo: { headline: "Lee", weight: 7, retired: "old" },
      credits: {
        author: "Eva",
        retired: "old",
        links: [{ id: link, label: "sitio", rank: 1 }],
      },
    });
    /**
     * The same change as a save by part stores it, with the text of two fields taken out since: one
     * of the entry's own, and the only one its group had.
     */
    const byPart = (link: string) => ({
      title: "Muestra",
      retired: "old",
      figures: { retired: "old" },
      seo: { headline: "Lee", retired: "old" },
      credits: {
        author: "Eva",
        retired: "old",
        links: { [link]: { label: "sitio" } },
      },
    });

    // A field taken out of a group leaves its text in the changes waiting since before, both in one
    // held whole and in one saved by part. Broken by telling the two apart by that name: the one
    // saved by part would be split, or the one held whole be left.
    it(
      "splits the pending changes held whole and leaves those saved by part as stored, where a field was taken out of both",
      async () => {
        await boot();
        const old = await live();
        const recent = await live();
        const both = await live();
        await heldWhole(old.id, "es", whole(old.link));
        await heldByPart(recent.id, "es", byPart(recent.link));
        await heldByPart(recent.id, "en", byPart(recent.link));
        await heldWhole(both.id, "es", whole(both.link));
        await heldByPart(both.id, "en", {
          ...byPart(both.link),
          title: "Show, again",
        });
        const recentBefore = await storedDrafts(recent.id);
        const [beside] = (await storedDrafts(both.id)).filter(
          draft => draft.locale === "en"
        );
        expect(recentBefore).toHaveLength(2);
        expect(beside).toBeDefined();

        // Only the documents holding a change whole are counted, so only they are asked about.
        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(2);
        await migrateData(database!.adapter, SITE, DRAFTS_STEP);

        for (const { id, link } of [old, both]) {
          const drafts = await draftsBySlot(id);
          expect(drafts.es).toEqual({
            title: "Muestra",
            seo: { headline: "Lee" },
            credits: { author: "Eva", links: { [link]: { label: "sitio" } } },
          });
          expect(drafts.shared?.seo).toMatchObject({ weight: 7 });
        }
        expect(await storedDrafts(recent.id)).toEqual(recentBefore);
        expect(await storedDrafts(both.id)).toContainEqual(beside);
        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(0);
      },
      BOOT_TIMEOUT
    );

    // What an earlier release's split left of such changes: the leftover text in the shared draft,
    // in place of what the languages share, each language's own text beside it. With the field back
    // that text is a text again, yet no language's the split could give it to. Broken by taking the
    // shared draft for one held whole: the command would refuse, the two saved at one moment.
    it.each<[string, readonly string[]]>([
      ["one language", ["en"]],
      ["both languages", ["en", "es"]],
    ])(
      "leaves the pending changes of %s as stored where text stands in the shared draft beside them",
      async (_where, locales) => {
        await boot();
        const { id, link } = await live();
        await heldWhole(
          id,
          null,
          {
            seo: { headline: "left over" },
            credits: {
              author: "left over",
              links: { [link]: { label: "left over" } },
            },
          },
          { changedLocales: "[]", sharedChanged: true }
        );
        for (const locale of locales) {
          await heldByPart(id, locale, {
            title: "Show, again",
            seo: {},
            credits: { author: "Eva" },
          });
        }
        const before = await storedDrafts(id);
        expect(before).toHaveLength(1 + locales.length);

        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(0);
        await migrateData(database!.adapter, SITE, DRAFTS_STEP);

        expect(await storedDrafts(id)).toEqual(before);
      },
      BOOT_TIMEOUT
    );

    // A release between the two saved by part, and still held a list and a component whole: each
    // proves it, the one by its rows, the other by its type.
    it(
      "splits a list held whole in a pending change saved by part",
      async () => {
        await boot();
        const { id, link } = await live();
        await heldByPart(id, "es", {
          title: "Muestra",
          credits: whole(link).credits,
        });

        await migrateData(database!.adapter, SITE, DRAFTS_STEP);

        expect((await draftsBySlot(id)).es?.credits).toEqual({
          author: "Eva",
          links: { [link]: { label: "sitio" } },
        });
        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(0);
      },
      BOOT_TIMEOUT
    );

    /** An entry live in English with the number each group shares. */
    async function liveGroups(): Promise<string> {
      const created = await t!.nextly.create({
        collection: SLUG,
        locale: "en",
        data: {
          title: "Show",
          seo: { headline: "Read", weight: 5 },
          frame: { inside: { headline: "Read", weight: 5 } },
          figures: { weight: 5 },
          board: {
            headline: "Read",
            points: 5,
            scores: [{ value: 5 }],
            extra: { value: 5 },
          },
          cast: {
            headline: "Read",
            parts: 5,
            people: [{ label: "Ana", rank: 1 }],
          },
        },
      });
      return (created.item as { id: string }).id;
    }

    // The same release held a group translated whole in its language's part too, its number with it.
    // Nothing in its form tells it: the number does, under a name the group shares. Broken by
    // leaving it: the number changed in it would never go live.
    it(
      "splits a group held whole in a pending change saved by part, told by the values it shares, at every depth",
      async () => {
        await boot();
        const id = await liveGroups();
        await heldByPart(id, "es", {
          title: "Muestra",
          seo: { headline: "Lee", weight: 7, retired: "old" },
          frame: { inside: { headline: "Lee", weight: 7 } },
        });

        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(1);
        await migrateData(database!.adapter, SITE, DRAFTS_STEP);

        const drafts = await draftsBySlot(id);
        expect(drafts.shared?.seo).toMatchObject({ weight: 7 });
        expect(drafts.shared?.frame).toEqual({ inside: { weight: 7 } });
        expect(drafts.es?.seo).toEqual({ headline: "Lee" });
        expect(drafts.es?.frame).toEqual({ inside: { headline: "Lee" } });
        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(0);
      },
      BOOT_TIMEOUT
    );

    // A related document's id is no text a person types, and tells such a group as a number does. A
    // date or an option is one, so each only goes along with a value that does.
    it.each<[string, string, Record<string, unknown>]>([
      ["a related document's id", "lead", { show: randomUUID() }],
      [
        "a list of related documents' ids",
        "lead",
        { others: [randomUUID(), randomUUID()] },
      ],
      [
        "a related document's id beside its collection",
        "lead",
        { about: { relationTo: SLUG, value: randomUUID() } },
      ],
      ["a list of numbers", "ranking", { scores: [7, 9] }],
      [
        "the rows of a list that translates nothing",
        "tally",
        { scores: [{ id: randomUUID(), value: 7 }] },
      ],
      [
        "such rows a level down",
        "deep",
        { inside: { scores: [{ id: randomUUID(), value: 7 }] } },
      ],
      [
        "a field group with its type",
        "badge",
        { stat: { _componentType: "upstat", size: 7 } },
      ],
      [
        "a list of field groups with their type",
        "badge",
        { stats: [{ _componentType: "upstat", size: 7 }] },
      ],
      [
        "a list of field groups of several kinds",
        "badge",
        {
          kinds: [
            { _componentType: "upstat", size: 7 },
            { _componentType: "upmark", grade: 7 },
          ],
        },
      ],
      ["a JSON value that is no text", "mixed", { data: { wide: true } }],
      [
        "a number, a date beside it",
        "season",
        { seats: 7, day: "2026-03-04T00:00:00.000Z" },
      ],
    ])(
      "splits such a group told by %s",
      async (_what, name, shared) => {
        await boot();
        const id = await liveGroups();
        await heldByPart(id, "es", {
          title: "Muestra",
          [name]: { headline: "Lee", ...shared },
        });

        await migrateData(database!.adapter, SITE, DRAFTS_STEP);

        const drafts = await draftsBySlot(id);
        expect(drafts.shared?.[name]).toEqual(shared);
        expect(drafts.es?.[name]).toEqual({ headline: "Lee" });
      },
      BOOT_TIMEOUT
    );

    // Its last text field taken out since, the group translates nothing any more and is told the
    // same way. Broken by asking only groups that translate something: the number would stay behind.
    it(
      "splits a group held whole in a pending change saved by part once it translates nothing, at every depth",
      async () => {
        await boot();
        const id = await liveGroups();
        await heldByPart(id, "es", {
          title: "Muestra",
          figures: { headline: "Lee", weight: 7 },
          totals: { inside: { headline: "Lee", weight: 7 } },
        });

        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(1);
        await migrateData(database!.adapter, SITE, DRAFTS_STEP);

        const drafts = await draftsBySlot(id);
        expect(drafts.shared?.figures).toMatchObject({ weight: 7 });
        expect(drafts.shared?.totals).toMatchObject({ inside: { weight: 7 } });
        expect(drafts.es).toEqual({ title: "Muestra" });
        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(0);
      },
      BOOT_TIMEOUT
    );

    // A list the live group has no rows in is nothing that is missing beside it.
    it.each<[string, Record<string, unknown>]>([
      ["an empty list", { people: [] }],
      ["no list", { people: null }],
    ])(
      "splits such a group held without its list where the live group has %s",
      async (_what, live) => {
        await boot();
        const created = await t!.nextly.create({
          collection: SLUG,
          locale: "en",
          data: {
            title: "Show",
            cast: { headline: "Read", parts: 5, ...live },
          },
        });
        const id = (created.item as { id: string }).id;
        await heldByPart(id, "es", {
          title: "Muestra",
          cast: { headline: "Lee", parts: 7 },
        });

        await migrateData(database!.adapter, SITE, DRAFTS_STEP);

        const drafts = await draftsBySlot(id);
        expect(drafts.shared?.cast).toMatchObject({ parts: 7 });
        expect(drafts.es?.cast).toEqual({ headline: "Lee" });
      },
      BOOT_TIMEOUT
    );

    // A text field since changed to another type, or shared, leaves its text under a name the group
    // now shares. That proves no group held whole: the live group has another value that is missing
    // beside it, or the text is none the field could hold, or a text still and so no proof. Broken by
    // taking any string for a value of a date's, a choice's or a shared text's: the text of one
    // language would go live there in every language.
    it.each<[string, Record<string, unknown>]>([
      [
        "a text where a number is now",
        { seo: { headline: "Lee", weight: "x" } },
      ],
      [
        "its text alone, and translates nothing any more",
        { figures: { headline: "Lee" } },
      ],
      [
        "its text alone at a depth with nothing live, and translates nothing any more",
        { totals: { inside: { headline: "Lee" } } },
      ],
      [
        "a text where a number is now, and translates nothing any more",
        { figures: { headline: "Lee", weight: "x" } },
      ],
      [
        "one shared value without the live group's other",
        { frame: { inside: { headline: "Lee", height: 3 } } },
      ],
      [
        "a text where a date is now",
        { opening: { headline: "Lee", day: "next week" } },
      ],
      [
        "a text where a choice is now",
        { format: { headline: "Lee", size: "as you like" } },
      ],
      ["an empty list alone", { ranking: { headline: "Lee", scores: [] } }],
      [
        "a list of texts where numbers are now",
        { ranking: { headline: "Lee", scores: ["x"] } },
      ],
      [
        "a text that reads as a date where a date is now",
        { opening: { headline: "Lee", day: "2026-03-04" } },
      ],
      [
        "a text that is one of the options where a choice is now",
        { format: { headline: "Lee", size: "large" } },
      ],
      [
        "a text where a related document is now",
        { lead: { headline: "Lee", show: "the spring show" } },
      ],
      [
        "a text where a text is shared now",
        { stock: { headline: "Lee", code: "A-7" } },
      ],
      [
        "a number beside a text where a related document is now",
        { booking: { headline: "Lee", seats: 7, show: "the spring show" } },
      ],
      [
        "a number beside a list with a text where related documents are now",
        {
          booking: {
            headline: "Lee",
            seats: 7,
            others: [randomUUID(), "the spring show"],
          },
        },
      ],
      [
        "a number beside a list's text kept by row",
        {
          cast: {
            headline: "Lee",
            parts: 7,
            people: { [randomUUID()]: { label: "Eva" } },
          },
        },
      ],
      [
        "a number beside text kept by row where a list translates nothing now",
        {
          board: {
            headline: "Lee",
            points: 7,
            scores: { [randomUUID()]: { label: "Eva" } },
            extra: { value: 5 },
          },
        },
      ],
      [
        "a number beside a text where a list is now",
        {
          board: {
            headline: "Lee",
            points: 7,
            scores: "nine",
            extra: { value: 5 },
          },
        },
      ],
      [
        "a number beside a text where a group is now",
        { tally: { headline: "Lee", points: 7, extra: "more" } },
      ],
      [
        "a number without the rows the live group has in a list that translates nothing",
        { board: { headline: "Lee", points: 7, extra: { value: 5 } } },
      ],
      [
        "an empty list that translates nothing",
        { deep: { headline: "Lee", inside: { scores: [] } } },
      ],
      [
        "a field group without its type, a number beside it",
        { badge: { headline: "Lee", points: 7, stat: { size: 7 } } },
      ],
      [
        "a list of field groups, one without its type, a number beside it",
        {
          badge: {
            headline: "Lee",
            points: 7,
            stats: [{ _componentType: "upstat", size: 7 }, { size: 7 }],
          },
        },
      ],
      [
        "a list of texts where tags, several choices or JSON are now",
        {
          mixed: {
            headline: "Lee",
            tags: ["large"],
            sizes: ["large"],
            data: ["large"],
          },
        },
      ],
      [
        "a rich text where a shared one or JSON is now",
        { mixed: { headline: "Lee", data: RICH, body: RICH } },
      ],
      [
        "a number beside a rich text where a plain one is shared now",
        { mixed: { headline: "Lee", points: 7, code: RICH } },
      ],
      [
        "a number beside a plain text where a shared rich text is now",
        { mixed: { headline: "Lee", points: 7, body: "plain" } },
      ],
      [
        "another field's object where a related document is now",
        { lead: { headline: "Lee", show: { root: { children: [] } } } },
      ],
      [
        "a number without the live group's list",
        { cast: { headline: "Lee", parts: 7 } },
      ],
    ])(
      "leaves a pending change saved by part as stored where its group holds %s",
      async (_what, held) => {
        await boot();
        const id = await liveGroups();
        await heldByPart(id, "es", { title: "Muestra", ...held });
        const before = await storedDrafts(id);

        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(0);
        await migrateData(database!.adapter, SITE, DRAFTS_STEP);

        expect(await storedDrafts(id)).toEqual(before);
      },
      BOOT_TIMEOUT
    );

    // A site that starts on a later release before its older changes are split holds both: a whole
    // document under no language, and a language's change saved by part beside it.
    it(
      "gives the default language the text of a whole document kept under no language, beside a change saved by part",
      async () => {
        await boot();
        const { id, link } = await live();
        await heldWhole(id, null, {
          title: "Show, older",
          credits: {
            author: "Ana, older",
            links: [{ id: link, label: "site, older", rank: 1 }],
          },
        });
        const recent = {
          title: "Muestra",
          credits: { author: "Eva", links: { [link]: { label: "sitio" } } },
        };
        await heldByPart(id, "es", recent);

        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(1);
        await migrateData(database!.adapter, SITE, DRAFTS_STEP);

        expect(await draftsBySlot(id)).toEqual({
          en: {
            title: "Show, older",
            credits: {
              author: "Ana, older",
              links: { [link]: { label: "site, older" } },
            },
          },
          es: recent,
        });
        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(0);
      },
      BOOT_TIMEOUT
    );

    // The limit, on purpose: a group held whole without one of the values the live group shares reads
    // the same as its text beside a leftover. Its changed number does not go live, and no value that
    // is live is lost.
    it(
      "leaves a group held whole as stored where one of the live group's shared values is missing, its changed number with it",
      async () => {
        await boot();
        const created = await t!.nextly.create({
          collection: SLUG,
          locale: "en",
          data: {
            title: "Show",
            frame: { inside: { headline: "Read", weight: 5, height: 9 } },
          },
        });
        const id = (created.item as { id: string }).id;
        await heldByPart(id, "es", {
          title: "Muestra",
          frame: { inside: { headline: "Lee", weight: 7 } },
        });
        const before = await storedDrafts(id);

        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(0);
        await migrateData(database!.adapter, SITE, DRAFTS_STEP);

        expect(await storedDrafts(id)).toEqual(before);
        const live = (await t!.nextly.findByID({
          collection: SLUG,
          id,
          locale: "es",
        })) as { frame: { inside: { weight: number; height: number } } };
        expect(live.frame.inside).toMatchObject({ weight: 5, height: 9 });
      },
      BOOT_TIMEOUT
    );

    // The same where every translated text of the entry is inside a list, so no field of its own
    // says that the draft under no language is a whole document.
    it(
      "gives the default language the text of a whole document whose only text is inside a list, beside a change saved by part",
      async () => {
        await boot();
        const created = await t!.nextly.create({
          collection: STRIPS.slug,
          locale: "en",
          data: { title: "Strip", frames: [{ caption: "first", rank: 1 }] },
        });
        const id = (created.item as { id: string }).id;
        const entry = (await t!.nextly.findByID({
          collection: STRIPS.slug,
          id,
          locale: "en",
        })) as { frames: { id: string }[] };
        const frame = entry.frames[0]!.id;
        await heldWhole(
          id,
          null,
          {
            title: "Strip",
            frames: [{ id: frame, caption: "first, older", rank: 1 }],
          },
          {},
          STRIPS.slug
        );
        const recent = { frames: { [frame]: { caption: "primero" } } };
        await heldByPart(id, "es", recent, STRIPS.slug);

        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(1);
        await migrateData(database!.adapter, SITE, DRAFTS_STEP);

        expect(await draftsBySlot(id)).toEqual({
          en: { frames: { [frame]: { caption: "first, older" } } },
          es: recent,
        });
        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(0);
      },
      BOOT_TIMEOUT
    );

    // A collection translated only since: its pending change was saved when nothing was, so its row
    // names no part and it is a whole document, with no other language's beside it.
    it(
      "gives the default language the text of a change saved before its collection was translated",
      async () => {
        await boot();
        const { id, link } = await live();
        await heldWhole(id, null, {
          title: "Show, older",
          credits: {
            author: "Ana, older",
            links: [{ id: link, label: "site, older", rank: 2 }],
          },
        });

        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(1);
        await migrateData(database!.adapter, SITE, DRAFTS_STEP);

        const drafts = await draftsBySlot(id);
        expect(drafts.en).toEqual({
          title: "Show, older",
          credits: {
            author: "Ana, older",
            links: { [link]: { label: "site, older" } },
          },
        });
        expect(drafts.shared).toEqual({
          credits: { links: [{ id: link, rank: 2 }] },
        });
        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(0);
      },
      BOOT_TIMEOUT
    );

    // Somebody has removed the group since: the text waiting for it brings none back.
    it(
      "leaves a pending change saved by part as stored where its group is gone",
      async () => {
        await boot();
        const created = await t!.nextly.create({
          collection: SLUG,
          locale: "en",
          data: { title: "Show" },
        });
        const id = (created.item as { id: string }).id;
        await heldByPart(id, "es", {
          title: "Muestra",
          credits: { author: "Eva", retired: "old" },
        });
        const before = await storedDrafts(id);

        expect(await DRAFTS_STEP[0]!.pending(stepContext())).toBe(0);
        await migrateData(database!.adapter, SITE, DRAFTS_STEP);

        expect(await storedDrafts(id)).toEqual(before);
      },
      BOOT_TIMEOUT
    );

    // A pending change kept under no language and one kept under the default language both become
    // that language's draft. Where they hold different text inside the repeater and were saved at
    // the same moment, nothing says which is the later: refused, as for a field of the language.
    it(
      "refuses a no-language and a default-language pending change saved at the same moment with different text inside the repeater",
      async () => {
        await boot();
        const created = await t!.nextly.create({
          collection: SLUG,
          locale: "en",
          data: { title: "Show", slides: [{ caption: "first", rank: 1 }] },
        });
        const id = (created.item as { id: string }).id;
        const [first] = (await read(id, "en")).slides;
        const ref = {
          scopeKind: "collection" as const,
          scopeSlug: SLUG,
          entryId: id,
        };
        const at = new Date("2026-08-01T10:00:00Z");
        const draft = (locale: string | null, caption: string) =>
          database!.adapter.insert(
            VERSIONS_TABLE,
            {
              id: crypto.randomUUID(),
              scopeKind: "collection",
              scopeSlug: SLUG,
              entryId: id,
              versionNo: null,
              status: "draft",
              isAutosave: false,
              snapshot: JSON.stringify({
                slides: [{ id: first!.id, caption, rank: 1 }],
              }),
              label: null,
              locale,
              draftKey: workingDraftKey(ref, locale),
              sourceVersionNo: null,
              createdBy: null,
              createdAt: at,
              updatedAt: at,
            },
            { returning: [] }
          );
        await draft(null, "first, edited");
        await draft("en", "first, edited otherwise");

        await expect(
          migrateData(database!.adapter, SITE, DRAFTS_STEP)
        ).rejects.toThrow(new RegExp(`${id}[\\s\\S]*slides`));
      },
      BOOT_TIMEOUT
    );

    /**
     * An entry of `upboards` stored as an earlier release stored a repeater translated whole whose
     * rows hold a list of component instances: no structure on the main table, and each language's
     * whole value on its row, its instances with no id.
     */
    async function boardStoredWhole(
      values: Record<string, unknown[]>
    ): Promise<string> {
      const created = await t!.nextly.create({
        collection: "upboards",
        locale: "en",
        data: { title: "Board" },
      });
      const id = (created.item as { id: string }).id;
      await t!.nextly.update({
        collection: "upboards",
        id,
        locale: "es",
        data: { title: "Tablero", _overwrite: true },
      });
      const adapter = database!.adapter;
      await adapter.update(
        "dc_upboards",
        { panels: null },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      for (const [locale, panels] of Object.entries(values)) {
        await adapter.update(
          "dc_upboards_locales",
          { panels: JSON.stringify(panels) },
          {
            and: [
              { column: "_parent", op: "=", value: id },
              { column: "_locale", op: "=", value: locale },
            ],
          }
        );
      }
      return id;
    }

    const panelWith = (labels: string[]) => [
      {
        id: "p1",
        position: 1,
        cards: labels.map((label, index) => ({
          _componentType: "upcard",
          label,
          size: index + 1,
        })),
      },
    ];

    it(
      "gives instances stored without an id one id at the same place in every language, each keeping its own text",
      async () => {
        await boot();
        const id = await boardStoredWhole({
          en: panelWith(["one", "two"]),
          es: panelWith(["uno", "dos"]),
        });

        await migrateData(database!.adapter, SITE, STRUCTURES_STEP);

        const cardsIn = async (locale: string) =>
          (
            (await t!.nextly.findByID({
              collection: "upboards",
              id,
              locale,
            })) as { panels: { cards: { id?: string; label?: string }[] }[] }
          ).panels[0]!.cards;
        const en = await cardsIn("en");
        const es = await cardsIn("es");
        expect(en.map(card => card.label)).toEqual(["one", "two"]);
        expect(es.map(card => card.label)).toEqual(["uno", "dos"]);
        // One id per instance, the same in every language.
        expect(es.map(card => card.id)).toEqual(en.map(card => card.id));
        expect(new Set(en.map(card => card.id)).size).toBe(2);
      },
      BOOT_TIMEOUT
    );

    // A container placing a component that holds no text keeps its translations inside all the
    // same, so its structure moves to the main table, its overlays empty. Broken (the container
    // read only by what text it holds), it is left out of the move while its whole value is taken
    // for its overlay: the main table's structure stays empty and reads return none.
    it(
      "moves the structure of a container whose component holds no text",
      async () => {
        await boot();
        const created = await t!.nextly.create({
          collection: "uptiles",
          locale: "en",
          data: { title: "Tiles" },
        });
        const id = (created.item as { id: string }).id;
        await t!.nextly.update({
          collection: "uptiles",
          id,
          locale: "es",
          data: { title: "Mosaicos", _overwrite: true },
        });
        const tiles = [
          {
            id: "t1",
            position: 1,
            stats: [{ _componentType: "upstat", size: 3 }],
          },
        ];
        const adapter = database!.adapter;
        await adapter.update(
          "dc_uptiles",
          { tiles: null },
          { and: [{ column: "id", op: "=", value: id }] }
        );
        for (const locale of ["en", "es"]) {
          await adapter.update(
            "dc_uptiles_locales",
            { tiles: JSON.stringify(tiles) },
            {
              and: [
                { column: "_parent", op: "=", value: id },
                { column: "_locale", op: "=", value: locale },
              ],
            }
          );
        }

        await migrateData(database!.adapter, SITE, STRUCTURES_STEP);

        const [main] = await adapter.select<{ tiles: unknown }>("dc_uptiles", {
          where: { and: [{ column: "id", op: "=", value: id }] },
        });
        expect(parsedValue(main?.tiles)).toMatchObject([
          { id: "t1", position: 1, stats: [{ size: 3 }] },
        ]);
        const read = (await t!.nextly.findByID({
          collection: "uptiles",
          id,
          locale: "es",
        })) as { tiles: { position?: number; stats?: { size?: number }[] }[] };
        expect(read.tiles[0]?.position).toBe(1);
        expect(read.tiles[0]?.stats?.[0]?.size).toBe(3);
      },
      BOOT_TIMEOUT
    );

    it(
      "refuses instances stored without an id whose lists differ by language, naming the document",
      async () => {
        await boot();
        const id = await boardStoredWhole({
          en: panelWith(["one", "two"]),
          // Spanish holds one instance fewer: its place cannot say which instance is which.
          es: panelWith(["uno"]),
        });

        await expect(
          migrateData(database!.adapter, SITE, STRUCTURES_STEP)
        ).rejects.toThrow(
          new RegExp(
            `"upboards", field "panels": document ${id}: es has other rows`
          )
        );
      },
      BOOT_TIMEOUT
    );

    // An earlier release kept no id on an instance held inline, so a pending change it saved holds
    // the instances' text with nothing to file it by row: split, it would stay on the shared draft,
    // where any language's publish takes it live. Refused, naming it, with the way on; nothing moves.
    it(
      "refuses a pending change holding text on component instances with no id, naming the document and field, in a dry run too",
      async () => {
        await boot();
        const created = await t!.nextly.create({
          collection: "upboards",
          locale: "en",
          data: {
            title: "Board",
            panels: [
              {
                position: 1,
                cards: [{ _componentType: "upcard", label: "one", size: 1 }],
              },
            ],
          },
        });
        const id = (created.item as { id: string }).id;
        const [panel] = (
          (await t!.nextly.findByID({
            collection: "upboards",
            id,
            locale: "en",
          })) as { panels: { id: string }[] }
        ).panels;
        const ref = {
          scopeKind: "collection" as const,
          scopeSlug: "upboards",
          entryId: id,
        };
        const held = {
          title: "Tablero",
          panels: [
            {
              id: panel!.id,
              position: 1,
              cards: [{ _componentType: "upcard", label: "uno", size: 1 }],
            },
          ],
        };
        await database!.adapter.insert(
          VERSIONS_TABLE,
          {
            id: crypto.randomUUID(),
            scopeKind: "collection",
            scopeSlug: "upboards",
            entryId: id,
            versionNo: null,
            status: "draft",
            isAutosave: false,
            snapshot: JSON.stringify(held),
            label: null,
            locale: "es",
            draftKey: workingDraftKey(ref, "es"),
            sourceVersionNo: null,
            createdBy: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          { returning: [] }
        );
        const named = new RegExp(
          `"upboards" entry ${id} \\(panels \\(es\\)\\)[\\s\\S]*Publish or discard these pending changes`
        );

        const plan = await previewMigrateData(database!.adapter, SITE);
        expect(plan.refusals).toEqual([expect.stringMatching(named)]);
        await expect(
          migrateData(database!.adapter, SITE, DRAFTS_STEP)
        ).rejects.toThrow(named);

        // Nothing was split: the pending change is as it was saved.
        const rows = await database!.adapter.select<{
          locale: string | null;
          snapshot: unknown;
        }>(VERSIONS_TABLE, {
          where: {
            and: [
              { column: "entryId", op: "=", value: id },
              ...WORKING_DRAFT_SHAPE,
            ],
          },
        });
        expect(
          rows.map(row => [row.locale, parsedValue(row.snapshot)])
        ).toEqual([["es", held]]);
      },
      BOOT_TIMEOUT
    );

    /** The context the step is handed, as `nextly migrate` builds it. */
    function stepContext() {
      const adapter = database!.adapter;
      return {
        adapter: adapter as never,
        db: adapter.getDrizzle(),
        dialect: adapter.dialect,
        site: SITE,
        log: () => undefined,
        warn: () => undefined,
      };
    }
  }
);
