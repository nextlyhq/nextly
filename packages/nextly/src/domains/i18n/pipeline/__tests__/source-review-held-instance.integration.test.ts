/**
 * The translation a source review shows for a text of a field holding one field group instance,
 * where the language's held draft keeps text for more than one instance: the one the shared part
 * holds now, and one it put another in place of. Only the text of the instance shown is read as
 * the field's: a text held for the replaced instance, cleared or not, is never read as the current
 * one's, so it neither hides what goes to translation nor names a record of a text the current
 * instance cleared.
 *
 * The group's hook fills the blank a clear leaves, so a cleared text is told from the held draft's
 * stored value, not from what is shown.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  group,
  text,
} from "../../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { documentRequests } from "../../../field-groups/__tests__/helpers/document-requests";
import { valueFingerprint } from "../../provenance/value-fingerprint";
import type { DocumentCaller, TranslatedDocument } from "../document-access";
import { sourceChange } from "../source-review";
import { unitProvenancePath } from "../unit-address";

const TRUSTED: DocumentCaller = { overrideAccess: true };

/** The path of the text of the card the group holds. */
const WORDS = unitProvenancePath([
  { field: "box" },
  { field: "card" },
  { field: "words" },
]);

/**
 * The group's read hook, which fills the blank a clear left in its card's text, as one that shows
 * a placeholder for an empty text reads.
 */
const fillBlankWords = ({ value }: { value: unknown }) => {
  const card = (value as { card?: { words?: unknown } } | null)?.card;
  if (
    card &&
    (card.words === null || card.words === undefined || card.words === "")
  ) {
    card.words = "none";
  }
  return value;
};

let t: TestNextly | undefined;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  t = await createTestNextly({
    dialect,
    perLanguageStorage: true,
    fieldGroups: [
      defineFieldGroup({
        slug: "card",
        localized: true,
        fields: [text({ name: "words" })],
      }),
    ],
    collections: [
      defineCollection({
        slug: "review_pages",
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title" }),
          // A group placing one field group: the translation table keeps its card in the group's
          // JSON, so a source review reads its text.
          group({
            name: "box",
            hooks: { afterRead: [fillBlankWords] },
            fields: [fieldGroup({ name: "card", component: "card" })],
          }),
        ],
      }),
    ],
    localization: { locales: ["en", "es"], defaultLocale: "en" },
  });
  return t;
}

/**
 * An entry live in English and Spanish, its group holding card A; Spanish then holds `aText` for A,
 * English puts card B in A's place, and Spanish holds `bText` for B. Answers the entry.
 */
async function replacedWhileHeld(
  site: TestNextly,
  aText: string,
  bText: string
): Promise<TranslatedDocument> {
  const by = await documentRequests(site);
  const a = randomUUID();
  const b = randomUUID();
  const box = (id: string, words: string) => ({ card: { id, words } });
  const created = await by.ok(
    by.send(
      "POST",
      "collections/review_pages/entries?locale=en&fallback-locale=none",
      { title: "one", box: box(a, "A en"), status: "published" }
    )
  );
  const path = `collections/review_pages/entries/${String(created.id)}`;
  await by.ok(
    by.save(path, "es", {
      title: "uno",
      box: box(a, "A es"),
      status: "published",
    })
  );
  await by.ok(by.save(path, "es", { box: box(a, aText) }));
  await by.ok(by.save(path, "en", { box: box(b, "B en") }));
  await by.ok(by.save(path, "es", { box: box(b, bText) }));
  // Spanish's held draft keeps the text it held for A beside B's, each under its card's id: the
  // review has both to tell apart.
  const [held] = (
    await site.adapter.select<{
      locale: string | null;
      versionNo: number | null;
      snapshot: unknown;
    }>("nextly_versions", {})
  ).filter(row => row.versionNo === null && row.locale === "es");
  const snapshot = (
    typeof held?.snapshot === "string"
      ? JSON.parse(held.snapshot)
      : held?.snapshot
  ) as { box: { card: Record<string, unknown> } };
  expect(snapshot.box.card[b]).toEqual({
    _componentType: "card",
    words: bText,
  });
  expect(Object.values(snapshot.box.card)).toContainEqual({
    _componentType: "card",
    words: aText,
  });
  return { kind: "collection", slug: "review_pages", id: String(created.id) };
}

describe.each(getConfiguredTestDialects())(
  "a source review of a held group's text (%s)",
  (dialect: TestDialect) => {
    // Broken by reading a text held for the replaced instance as the current one's: its clear
    // would hide card B's Spanish text.
    it("reads the held text of the card shown, not a clear held for the card it replaced", async () => {
      const document = await replacedWhileHeld(await boot(dialect), "", "B es");
      expect(
        await sourceChange(document, TRUSTED, { locale: "es", field: WORDS })
      ).toMatchObject({ valueFingerprint: valueFingerprint("B es") });
    });

    // Broken by reading a text held for the replaced instance as the current one's, or by finding
    // none of the keyed text and judging by the value shown, which the hook filled: either names
    // a record of card B's text, which Spanish cleared.
    it("reads a clear of the card shown as a clear, not the text held for the card it replaced", async () => {
      const document = await replacedWhileHeld(
        await boot(dialect),
        "A es held",
        ""
      );
      const change = await sourceChange(document, TRUSTED, {
        locale: "es",
        field: WORDS,
      });
      expect(change).toMatchObject({ available: false, origin: null });
      expect(change).not.toHaveProperty("valueFingerprint");
    });
  }
);
