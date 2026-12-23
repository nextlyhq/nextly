/**
 * A Single not marked translated that keeps part of its content per language through a localized
 * field group alone, with no translations table of its own. Its price is every language's, so a
 * change to it put live from French is a change to what English shows: English's field rule on
 * the price is asked of it, on every door that puts it live, in both storage layouts.
 *
 * The price's rule lets the French editor change it where English is not among the languages
 * asked (`!locales.includes("en")`), and an editor allowed everywhere always. Both hold every
 * Single permission, publishing in every language included, so only the field rule can refuse.
 * The plausible broken publish asks the price's rule in French alone and puts the French editor's
 * price live in English; each case reads what English and French show afterwards, and an English
 * save of the same price by the same editor is the control.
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
import { documentRequests } from "../../field-groups/__tests__/helpers/document-requests";

/** May change the price where English is not among the languages asked. */
const FR_EDITOR = "fr-editor";
/** May change the price in every language. */
const EVERYWHERE = "everywhere";

/** The price's update rule, written as a restriction on every language a write involves. */
const priceRule = ({
  user,
  locales,
}: {
  user?: { id?: unknown } | null;
  locales?: readonly string[];
}) => user?.id === EVERYWHERE || !(locales ?? []).includes("en");

/** The ways a French change of the price is put live, by the Single's lifecycle. */
const DOORS = [
  { door: "a save", lifecycle: "no lifecycle" },
  { door: "a status publish", lifecycle: "drafts" },
  { door: "a publish of every language", lifecycle: "drafts" },
] as const;
type Door = (typeof DOORS)[number];
const CALLERS = [FR_EDITOR, EVERYWHERE] as const;

/** The price, every language's, guarded by its rule, beside a field group kept per language. */
const fields = [
  number({ name: "price", access: { update: priceRule } }),
  fieldGroup({ name: "blurb", component: "nt_blurb" }),
];
const access = {
  read: () => true,
  update: () => true,
  publish: () => true,
};

/** One Single per case and per English control: a Single is one document. */
const slugOf = (index: number) => `nt_single_${index}`;
/** Translated Singles for a publish of every language over a newer live price, one per layout run. */
const NEWER_SLUG = "nt_newer";
const CASES = [false, true]
  .flatMap(translated => [
    ...DOORS.flatMap(({ door, lifecycle }) =>
      CALLERS.map(caller => ({
        door,
        lifecycle,
        caller,
        side: "French",
        translated,
      }))
    ),
    ...(["no lifecycle", "drafts"] as const).map(lifecycle => ({
      door: "an English save",
      lifecycle,
      caller: FR_EDITOR,
      side: "English",
      translated,
    })),
  ])
  .map((each, index) => ({ ...each, slug: slugOf(index) }));

describe.each(
  getConfiguredTestDialects().flatMap(dialect =>
    [false, true].map(byPart => [dialect, byPart] as const)
  )
)(
  "a Single without a translations table asks every language (%s, per-language storage: %s)",
  (dialect, byPart) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: byPart,
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "nt_blurb",
            localized: true,
            fields: [text({ name: "note" })],
          }),
        ],
        singles: [
          ...CASES.map(({ slug, lifecycle, translated }) =>
            defineSingle({
              slug,
              ...(translated ? { localized: true } : {}),
              fields: [...fields],
              ...(lifecycle === "drafts"
                ? { status: true, versions: { drafts: true } }
                : {}),
              access,
            })
          ),
          defineSingle({
            slug: NEWER_SLUG,
            localized: true,
            fields: [...fields],
            status: true,
            versions: { drafts: true },
            access,
          }),
        ],
      });
      expect(t.adapter.dialect).toBe(dialect);
      const slugs = [...CASES.map(({ slug }) => slug), NEWER_SLUG];
      for (const id of CALLERS) {
        await userWhoMay(t, id, "read", slugs);
        await grantTo(t, id, "update", slugs);
        await grantTo(t, id, "publish", slugs);
      }
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** The price a reader of `locale` sees live. */
    async function priceIn(path: string, locale: string): Promise<unknown> {
      const reader = await documentRequests(t, EVERYWHERE);
      return (await reader.read(path, locale)).price;
    }

    /** The Single live in English and French, priced 10, each with a note of its own. */
    async function livePricedTen(
      slug: string,
      lifecycle: Door["lifecycle"]
    ): Promise<{ path: string }> {
      const path = `singles/${slug}`;
      const everywhere = await documentRequests(t, EVERYWHERE);
      const status = lifecycle === "drafts" ? { status: "published" } : {};
      await everywhere.ok(
        everywhere.save(path, "en", {
          price: 10,
          blurb: { note: "English note" },
          ...status,
        })
      );
      await everywhere.ok(
        everywhere.save(path, "fr", { blurb: { note: "Note" }, ...status })
      );
      return { path };
    }

    it.each(CASES)(
      "judges $caller's $side change of the shared price through $door ($lifecycle, translated: $translated) by English's field rule",
      async ({ slug, door, lifecycle, caller, side, translated }) => {
        const { path } = await livePricedTen(slug, lifecycle);
        const everywhere = await documentRequests(t, EVERYWHERE);
        const editor = await documentRequests(t, caller);
        const status = lifecycle === "drafts" ? { status: "published" } : {};
        let answer;
        if (door === "a publish of every language") {
          // Held: French is live, and the save names no status. As declared, a Single not marked
          // translated keeps no pending change of its own, so the shared price cannot wait.
          const held = await everywhere.save(path, "fr", { price: 5 });
          if (!byPart && !translated) {
            expect(held.status, JSON.stringify(held.json)).toBe(409);
            expect(await priceIn(path, "en")).toBe(10);
            expect(await priceIn(path, "fr")).toBe(10);
            return;
          }
          expect(held.status, JSON.stringify(held.json)).toBeLessThan(300);
          answer = await editor.publish(path, { locales: "all", shared: true });
        } else {
          answer = await editor.save(path, side === "English" ? "en" : "fr", {
            price: 5,
            ...status,
          });
        }
        // English's rule refuses the French editor's price, so no door puts it live: refused,
        // naming it, from French; kept at its value on an English save, as a save keeps a field
        // its writer may not set. The editor allowed everywhere puts it live in both languages.
        const refused = caller === FR_EDITOR && side === "French";
        if (refused) {
          expect(answer.status, JSON.stringify(answer.json)).toBe(400);
          const named = (
            (
              answer.json.error as
                | { data?: { errors?: { path?: string; code?: string }[] } }
                | undefined
            )?.data?.errors ?? []
          ).map(issue => `${issue.path} ${issue.code}`);
          expect(named).toContain("price FORBIDDEN");
        } else {
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        }
        const price = caller === EVERYWHERE ? 5 : 10;
        expect(await priceIn(path, "en")).toBe(price);
        expect(await priceIn(path, "fr")).toBe(price);
      }
    );

    // A publish of every language never puts an older shared price back over a newer live one:
    // French's held change, begun before English published a newer price, carries the price as it
    // was then.
    it("keeps the newer live price when every language is published over French's older held change", async () => {
      const { path } = await livePricedTen(NEWER_SLUG, "drafts");
      const everywhere = await documentRequests(t, EVERYWHERE);
      await everywhere.ok(
        everywhere.save(path, "fr", { blurb: { note: "Note tenue" } })
      );
      await everywhere.ok(
        everywhere.save(path, "en", { price: 20, status: "published" })
      );
      const all = await everywhere.publish(path, {
        locales: "all",
        shared: true,
      });
      expect(all.status, JSON.stringify(all.json)).toBeLessThan(300);
      expect(await priceIn(path, "en")).toBe(20);
      expect(await priceIn(path, "fr")).toBe(20);
    });
  }
);
