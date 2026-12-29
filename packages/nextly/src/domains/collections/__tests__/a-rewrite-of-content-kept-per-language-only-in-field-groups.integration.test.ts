/**
 * A document not marked translated that keeps part of its content per language only through a
 * localized field group has no translation table, yet its other values are every language's: a
 * field rewrite of one of them is judged told every language, its update rule and its field
 * rules, as a save of the same change is, on every configured dialect and in both storage
 * layouts, for entries and Singles, with no lifecycle and with Draft/Published.
 *
 * The rules record the languages they are told, so the language a rewrite of a shared value is
 * judged in is read off the rule itself, not inferred from an outcome. Each refusal is observed as
 * a reader of each language sees it, beside a control the same door lets through.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  number,
  text,
} from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";

type Doc = Record<string, unknown>;

/** One whose update rule keeps French out. */
const EN_ONLY = "en-only";
/** One who may update every language, but whose field rule keeps the price from French. */
const FIELD_BOUND = "field-bound";
/** One who may update every language. */
const EVERYWHERE = "everywhere";
/** One who may update every language, whose every judgement is recorded. */
const PROBE = "probe";

/** The languages each rule was told for the probe, in the order it was asked. */
const told: { rule: "update" | "price"; locales: readonly string[] }[] = [];

function updateRule(args: {
  user?: { id?: unknown } | null;
  locales?: readonly string[];
}): boolean {
  const id = args.user?.id;
  const locales = args.locales ?? [];
  if (id === PROBE) told.push({ rule: "update", locales: [...locales] });
  if (id === EN_ONLY) return !locales.includes("fr");
  return id === EVERYWHERE || id === FIELD_BOUND || id === PROBE;
}

function priceRule(args: {
  user?: { id?: unknown } | null;
  locales?: readonly string[];
}): boolean {
  const locales = args.locales ?? [];
  if (args.user?.id === PROBE) {
    told.push({ rule: "price", locales: [...locales] });
  }
  return args.user?.id !== FIELD_BOUND || !locales.includes("fr");
}

const LIFECYCLES = ["no lifecycle", "no drafts"] as const;
type Lifecycle = (typeof LIFECYCLES)[number];

/** Table names of this file's own, so files sharing these slugs never share a table. */
const slugOf = (lifecycle: Lifecycle) =>
  lifecycle === "no lifecycle" ? "fgr_nl" : "fgr_nd";
/** Singles are one document each, so every case gets a Single of its own. */
const SINGLE_CASES = 4;
const singleSlugOf = (lifecycle: Lifecycle, slot: number) =>
  `${slugOf(lifecycle)}_s${slot}`;

/** A shared price beside a localized field group: no translation table. */
const fields = [
  number({ name: "price", access: { update: priceRule } }),
  fieldGroup({ name: "blurb", component: "fgr_blurb" }),
];

const lifecycleOf = (lifecycle: Lifecycle) =>
  lifecycle === "no lifecycle" ? {} : { status: true };

const access = {
  read: () => true,
  update: updateRule,
  publish: updateRule,
};

describe.each(
  getConfiguredTestDialects().flatMap(dialect =>
    [false, true].map(byPart => [dialect, byPart] as const)
  )
)(
  "a rewrite of content kept per language only in field groups (%s, per-language storage: %s)",
  (dialect, byPart) => {
    let t: TestNextly;
    const nextSingle = new Map<Lifecycle, number>();
    const singleSlugs = LIFECYCLES.flatMap(lifecycle =>
      Array.from({ length: SINGLE_CASES }, (_, slot) =>
        singleSlugOf(lifecycle, slot)
      )
    );

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: byPart,
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "fgr_blurb",
            localized: true,
            fields: [text({ name: "note" })],
          }),
        ],
        collections: LIFECYCLES.map(lifecycle =>
          defineCollection({
            slug: slugOf(lifecycle),
            fields: [...fields],
            ...lifecycleOf(lifecycle),
            access: { ...access, create: () => true },
          })
        ),
        singles: LIFECYCLES.flatMap(lifecycle =>
          Array.from({ length: SINGLE_CASES }, (_, slot) =>
            defineSingle({
              slug: singleSlugOf(lifecycle, slot),
              fields: [...fields],
              ...lifecycleOf(lifecycle),
              access,
            })
          )
        ),
      });
      // A PostgreSQL or MySQL leg that silently booted SQLite would prove nothing about it.
      expect(t.adapter.dialect).toBe(dialect);
      const slugs = [...LIFECYCLES.map(slugOf), ...singleSlugs];
      for (const id of [EN_ONLY, FIELD_BOUND, EVERYWHERE, PROBE]) {
        await userWhoMay(t, id, "read", slugs);
        await grantTo(t, id, "update", slugs);
        await grantTo(t, id, "publish", slugs);
      }
      nextSingle.clear();
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    interface Live {
      kind: "collection" | "single";
      slug: string;
      id: string;
    }

    const handler = () =>
      t.getService("collectionsHandler") as CollectionsHandler;

    const callerOf = (who: string) => ({
      id: who,
      email: `${who}@example.test`,
    });

    /** A document priced 10, published where it has a lifecycle, written by set-up code. */
    async function documentOf(
      kind: "collection" | "single",
      lifecycle: Lifecycle
    ): Promise<Live> {
      const data = {
        price: 10,
        blurb: { note: "English note" },
        ...(lifecycle === "no lifecycle" ? {} : { status: "published" }),
      };
      if (kind === "collection") {
        const slug = slugOf(lifecycle);
        const created = await handler().createEntry(
          { collectionName: slug, overrideAccess: true, locale: "en" },
          // An entry's own title, which a published entry needs.
          { ...data, title: "Title" }
        );
        if (!created.success) {
          throw new Error(`set-up create refused: ${created.message}`);
        }
        return { kind, slug, id: String((created.data as Doc).id) };
      }
      const slot = nextSingle.get(lifecycle) ?? 0;
      if (slot >= SINGLE_CASES) throw new Error("out of Singles");
      nextSingle.set(lifecycle, slot + 1);
      const slug = singleSlugOf(lifecycle, slot);
      await t.nextly.updateSingle({
        slug: slug as never,
        data: { ...data, _overwrite: true },
        locale: "en",
      } as never);
      const read = (await t.nextly.findSingle({
        slug: slug as never,
      } as never)) as Doc;
      return { kind, slug, id: String(read.id) };
    }

    /** The price a reader of `locale` sees live. */
    async function priceIn(doc: Live, locale: string): Promise<unknown> {
      const read = (await (doc.kind === "collection"
        ? t.nextly.findByID({
            collection: doc.slug as never,
            id: doc.id,
            locale,
            fallbackLocale: false,
          } as never)
        : t.nextly.findSingle({
            slug: doc.slug as never,
            locale,
            fallbackLocale: false,
          } as never))) as Doc;
      return read.price;
    }

    /** The version a read names. */
    async function versionOf(doc: Live): Promise<string> {
      const read = (await (doc.kind === "collection"
        ? t.nextly.findByID({
            collection: doc.slug as never,
            id: doc.id,
          } as never)
        : t.nextly.findSingle({ slug: doc.slug as never } as never))) as Doc;
      return String(read._rev);
    }

    /** A rewrite of the shared price through the Direct API, made for `who`. */
    async function rewritePrice(doc: Live, who: string, value: number) {
      return t.nextly.rewriteField({
        ...(doc.kind === "collection"
          ? { collection: doc.slug as never, id: doc.id }
          : { single: doc.slug as never }),
        field: "price",
        expectedVersion: await versionOf(doc),
        set: { value },
        reason: "Correcting a value",
        overrideAccess: false,
        user: callerOf(who),
      } as never);
    }

    /** The same change as an English save, published where there is a lifecycle. */
    async function saveInEnglish(
      doc: Live,
      who: string,
      lifecycle: Lifecycle
    ): Promise<void> {
      const data = {
        price: 9,
        ...(lifecycle === "no lifecycle" ? {} : { status: "published" }),
        _overwrite: true,
      };
      const as = { locale: "en", overrideAccess: false, user: callerOf(who) };
      await (
        doc.kind === "collection"
          ? t.nextly.update({
              collection: doc.slug as never,
              id: doc.id,
              data,
              ...as,
            } as never)
          : t.nextly.updateSingle({
              slug: doc.slug as never,
              data,
              ...as,
            } as never)
      ).catch(() => undefined);
    }

    describe.each(["collection", "single"] as const)("%s", kind => {
      describe.each(LIFECYCLES)("%s", lifecycle => {
        it("a rewrite of the shared price is told every language, its update rule and its field rule", async () => {
          const doc = await documentOf(kind, lifecycle);
          told.length = 0;
          await rewritePrice(doc, PROBE, 11);
          const asked = (rule: "update" | "price") =>
            told.filter(entry => entry.rule === rule);
          expect(asked("update").length).toBeGreaterThan(0);
          expect(asked("price").length).toBeGreaterThan(0);
          // Each language is asked, the update rule told every language at once, and the price's
          // field rule told each language that shows it.
          expect(
            asked("update").some(
              entry =>
                entry.locales.includes("en") && entry.locales.includes("fr")
            )
          ).toBe(true);
          expect(
            asked("price").some(entry => entry.locales.includes("fr"))
          ).toBe(true);
          expect(await priceIn(doc, "fr")).toBe(11);
        });

        it.each([
          { who: EN_ONLY, why: "its update rule keeps French out" },
          {
            who: FIELD_BOUND,
            why: "its field rule keeps the price from French",
          },
        ])(
          "$who's rewrite of the shared price is refused, as an English save of it is: $why",
          async ({ who }) => {
            const doc = await documentOf(kind, lifecycle);
            await expect(rewritePrice(doc, who, 9)).rejects.toMatchObject({
              code: "FORBIDDEN",
            });
            expect(await priceIn(doc, "en")).toBe(10);
            expect(await priceIn(doc, "fr")).toBe(10);
            // The reference: the same change saved in English does not reach the price either.
            await saveInEnglish(doc, who, lifecycle);
            expect(await priceIn(doc, "en")).toBe(10);
            expect(await priceIn(doc, "fr")).toBe(10);
          }
        );

        it("control: one who may update every language rewrites the shared price", async () => {
          const doc = await documentOf(kind, lifecycle);
          await rewritePrice(doc, EVERYWHERE, 9);
          expect(await priceIn(doc, "en")).toBe(9);
          expect(await priceIn(doc, "fr")).toBe(9);
        });
      });
    });

    // A publish of a live entry whose languages share one status moves no status, yet the shared
    // price it changes is every language's: it is asked as a publish of the shared part, told every
    // language, through every door that writes it.
    describe("collection: a re-publish of the shared price", () => {
      const DOORS = ["a batch save", "a save on a held transaction"] as const;

      it.each(
        DOORS.flatMap(door => [EN_ONLY, EVERYWHERE].map(who => ({ door, who })))
      )(
        "$door by $who re-publishing the price is taken only where every language may publish",
        async ({ door, who }) => {
          const doc = await documentOf("collection", "no drafts");
          const context = { user: callerOf(who) } as never;
          const data = { price: 9, status: "published", _overwrite: true };
          const service = t.getService("collectionService");
          try {
            if (door === "a batch save") {
              await service.updateMany(
                doc.slug,
                [{ id: doc.id, data }],
                context
              );
            } else {
              await service.withTransaction(tx =>
                service.updateEntryInTransaction(
                  tx,
                  doc.slug,
                  doc.id,
                  data,
                  context
                )
              );
            }
          } catch {
            // Read off what each language shows below.
          }
          const expected = who === EN_ONLY ? 10 : 9;
          expect(await priceIn(doc, "en")).toBe(expected);
          expect(await priceIn(doc, "fr")).toBe(expected);
        }
      );
    });
  }
);
