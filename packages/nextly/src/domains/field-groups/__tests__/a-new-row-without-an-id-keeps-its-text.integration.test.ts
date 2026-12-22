/**
 * A held save that adds a field-group list row without an id, as a script may send it, and its
 * publish by parts.
 *
 * Kept by part, a held change's structure is the shared part's and its text each language's,
 * keyed by row id (docs/localization/index.mdx). A row sent without an id had no key to keep its
 * text by, so its text stayed in the shared part, which no reader or publish reads text from: the
 * row went live empty. The held save now gives such a row an id, as the editor does, before the
 * change is split into its parts, so its text is the language's like any other row's.
 *
 * Both storage settings, an entry and a Single, and both publishes: the language with the shared
 * part, and the document saved published.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  repeater,
  text,
} from "../../../config";
import { describeEachDialectAndStorage } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { perLanguageStorageEnabled } from "../../i18n/per-language-storage";

import { documentRequests, type Doc } from "./helpers/document-requests";

const MAKER = "row-without-id-maker";

/** Each row's words, as a read gives them. */
const wordsOf = (rows: unknown): unknown[] =>
  (Array.isArray(rows) ? rows : []).map(row => (row as Doc).words ?? null);

describeEachDialectAndStorage(
  "a new list row sent without an id keeps its text",
  (dialect, { perLanguageStorage }) => {
    let t: TestNextly;
    let by: Awaited<ReturnType<typeof documentRequests>>;
    let made = 0;

    beforeAll(async () => {
      const shape = {
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title" }),
          fieldGroup({ name: "cards", component: "card", repeatable: true }),
          // A list offering two field groups that share a field's name.
          fieldGroup({
            name: "mixed",
            components: ["card", "note"],
            repeatable: true,
          }),
          // One instance holding a repeater of its own.
          fieldGroup({ name: "hero", component: "panel" }),
        ],
      };
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        fieldGroups: [
          defineFieldGroup({
            slug: "card",
            localized: true,
            fields: [text({ name: "words" })],
          }),
          defineFieldGroup({
            slug: "note",
            localized: true,
            fields: [text({ name: "words" })],
          }),
          defineFieldGroup({
            slug: "panel",
            localized: true,
            fields: [
              repeater({ name: "bullets", fields: [text({ name: "line" })] }),
            ],
          }),
        ],
        collections: [defineCollection({ slug: "rowless_pages", ...shape })],
        // A Single of its own for each case, so no case starts from another's held change.
        singles: [1, 2, 3, 4, 5, 6].map(n =>
          defineSingle({ slug: `rowless_home_${n}`, ...shape })
        ),
        localization: { locales: ["en", "de"], defaultLocale: "en" },
      });
      await superAdminUser(t, MAKER);
    }, 120_000);

    beforeEach(async () => {
      by = await documentRequests(t, MAKER);
    });

    afterAll(async () => {
      await t?.destroy();
    });

    // Each leg runs the layout it names, which the integration setup puts in force for the boot.
    it("runs the storage layout its title names", () => {
      expect(perLanguageStorageEnabled()).toBe(perLanguageStorage);
    });

    /** A published document holding one row: an entry, or one of the Singles. */
    async function published(kind: "entry" | "Single", n: number) {
      const content = {
        title: "one",
        cards: [{ words: "first" }],
        status: "published",
      };
      if (kind === "Single") {
        const path = `singles/rowless_home_${n}`;
        await by.ok(by.save(path, "en", content));
        return path;
      }
      const created = await by.ok(
        by.send(
          "POST",
          "collections/rowless_pages/entries?locale=en&fallback-locale=none",
          { ...content, slug: `one-${++made}` }
        )
      );
      return `collections/rowless_pages/entries/${String(created.id)}`;
    }

    for (const kind of ["entry", "Single"] as const) {
      for (const [n, how] of [
        [1, "the language with the shared part published"],
        [2, "the document saved published"],
      ] as const) {
        it(`${kind}: held, then ${how}`, async () => {
          const path = await published(kind, n);
          const stored = (await by.read(path, "en", "&draft=1")).cards as Doc[];
          // The stored row as read, and a new one with no id.
          await by.ok(
            by.save(path, "en", { cards: [...stored, { words: "new" }] })
          );
          // The held change holds the new row's text.
          expect(
            wordsOf((await by.read(path, "en", "&draft=1")).cards)
          ).toEqual(["first", "new"]);

          const answer =
            how === "the document saved published"
              ? await by.send(
                  "PATCH",
                  `${path}?locale=en&fallback-locale=none`,
                  { status: "published", _overwrite: true }
                )
              : await by.publish(path, { locales: ["en"], shared: true });
          expect(answer.status, JSON.stringify(answer.json)).toBe(200);

          expect(wordsOf((await by.read(path, "en")).cards)).toEqual([
            "first",
            "new",
          ]);
        });
      }
    }

    it("entry: a list row added twice without an id, by two held saves, goes live once with its text", async () => {
      const path = await published("entry", 0);
      const stored = (await by.read(path, "en", "&draft=1")).cards as Doc[];
      await by.ok(
        by.save(path, "en", { cards: [...stored, { words: "new" }] })
      );
      // The same list sent again as the script holds it, the new row still without an id.
      await by.ok(
        by.save(path, "en", { cards: [...stored, { words: "new" }] })
      );
      await by.ok(by.publish(path, { locales: ["en"], shared: true }));
      expect(wordsOf((await by.read(path, "en")).cards)).toEqual([
        "first",
        "new",
      ]);
    });

    it("entry: a row of a list offering two field groups, sent without an id, keeps its text", async () => {
      const path = await published("entry", 0);
      await by.ok(
        by.save(path, "en", {
          mixed: [{ _componentType: "note", words: "a note" }],
        })
      );
      await by.ok(by.publish(path, { locales: ["en"], shared: true }));
      expect(wordsOf((await by.read(path, "en")).mixed)).toEqual(["a note"]);
    });

    it("entry: unchanged rows of a repeater inside a field group, sent without ids, keep another language's text", async () => {
      const path = await published("entry", 0);
      await by.ok(
        by.save(path, "en", {
          hero: { bullets: [{ line: "one" }, { line: "two" }] },
          status: "published",
        })
      );
      const hero = (await by.read(path, "en")).hero as Doc;
      const held = Array.isArray(hero) ? (hero[0] as Doc) : hero;
      await by.ok(
        by.save(path, "de", {
          hero: {
            ...held,
            bullets: (held.bullets as Doc[]).map((row, index) => ({
              ...row,
              line: ["eins", "zwei"][index],
            })),
          },
          status: "published",
        })
      );
      // A script's held English save sends the bullets unchanged, without their ids.
      await by.ok(
        by.save(path, "en", {
          hero: { ...held, bullets: [{ line: "one" }, { line: "two" }] },
        })
      );
      await by.ok(by.publish(path, { locales: ["en"], shared: true }));
      const german = (await by.read(path, "de")).hero as Doc;
      const lines = (
        (Array.isArray(german) ? (german[0] as Doc) : german).bullets as Doc[]
      ).map(row => row.line);
      expect(lines).toEqual(["eins", "zwei"]);
    });
  }
);
