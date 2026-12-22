/**
 * A held change that adds the one instance of a translated field group, published by its parts as
 * the editor publishes it: every language at once (its Publish), or chosen parts (its dialog).
 *
 * Publishing chosen parts judged the shared part's change on its own, without the text the language
 * published with it holds, so the new instance read as missing its required translated field, and
 * the publish was refused whatever the instance held. The editor's Publish goes through the same
 * request, so an entry unpublished and then published again stayed offline.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  text,
} from "../../../config";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const MAKER = "parts-maker";
const HOLDERS = ["an entry", "the Single"] as const;
type Holder = (typeof HOLDERS)[number];

describeEachDialect("a new instance publishes by its parts", dialect => {
  describe.each(STORAGE_MODES.filter(mode => mode.perLanguageStorage))(
    "$name",
    ({ perLanguageStorage }) => {
      let t: TestNextly;
      let by: Awaited<ReturnType<typeof documentRequests>>;

      const shape = {
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title" }),
          fieldGroup({ name: "lead", component: "card" }),
          // A field offering several field groups, a list, and one holding no translated text.
          fieldGroup({ name: "block", components: ["card", "tile"] }),
          fieldGroup({ name: "cards", component: "card", repeatable: true }),
          fieldGroup({ name: "plain", component: "panel" }),
        ],
      };

      beforeAll(async () => {
        t = await createTestNextly({
          dialect,
          perLanguageStorage,
          fieldGroups: [
            defineFieldGroup({
              slug: "card",
              localized: true,
              fields: [
                text({ name: "words" }),
                // Required, with a default and without one.
                text({ name: "kind", required: true, defaultValue: "plain" }),
                text({ name: "note", required: true }),
              ],
            }),
            defineFieldGroup({
              slug: "tile",
              fields: [text({ name: "words" })],
            }),
            defineFieldGroup({
              slug: "panel",
              fields: [text({ name: "words" })],
            }),
          ],
          collections: [defineCollection({ slug: "parts_pages", ...shape })],
          singles: [defineSingle({ slug: "parts_home", ...shape })],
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

      /** A published entry, or the Single, whose held change adds the card, every value given in English. */
      async function heldNewCard(
        what: Holder = "an entry",
        options: { withCard?: boolean } = {}
      ): Promise<string> {
        let path = "singles/parts_home";
        if (what === "an entry") {
          const created = await by.ok(
            by.send(
              "POST",
              "collections/parts_pages/entries?locale=en&fallback-locale=none",
              { title: "one", status: "published", lead: null }
            )
          );
          path = `collections/parts_pages/entries/${String(created.id)}`;
        } else {
          // Set afresh: published with no card, and nothing held.
          for (const locale of ["en", "de"]) await by.discard(path, locale);
          await by.ok(
            by.save(path, "en", {
              title: "one",
              lead: null,
              block: null,
              cards: [],
              plain: null,
              status: "published",
            })
          );
        }
        if (options.withCard === false) return path;
        await by.ok(
          by.save(path, "en", { lead: { words: "new", note: "given" } })
        );
        return path;
      }

      const live = async (path: string) =>
        one((await by.read(path, "en")).lead) as Doc | undefined;

      // The editor's dialog: English and the shared part; and its Publish: every language.
      it.each(
        HOLDERS.flatMap(what =>
          [
            ["English and the shared part", { locales: ["en"], shared: true }],
            ["every language", { locales: "all" }],
          ].map(([how, parts]) => ({ what, how, parts }))
        )
      )("puts $what's card live, publishing $how", async ({ what, parts }) => {
        const path = await heldNewCard(what);
        const answer = await by.publish(path, parts as unknown as Doc);
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        expect(await live(path)).toMatchObject({
          words: "new",
          note: "given",
          kind: "plain",
        });
      });

      // The shared draft saved after the language's: the shared part still goes first, laying the
      // card down for English to write its text onto.
      it.each(
        HOLDERS.flatMap(what =>
          [
            ["English and the shared part", { locales: ["en"], shared: true }],
            ["every language", { locales: "all" }],
          ].map(([how, parts]) => ({ what, how, parts }))
        )
      )(
        "puts $what's card live, the shared draft saved last, publishing $how",
        async ({ what, parts }) => {
          const path = await heldNewCard(what);
          // A shared value saved in another language: the shared draft alone is saved again.
          await by.ok(by.save(path, "de", { plain: { words: "later" } }));
          const answer = await by.publish(path, parts as unknown as Doc);
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
          const read = await by.read(path, "en");
          expect(one(read.lead)).toMatchObject({
            words: "new",
            note: "given",
            kind: "plain",
          });
          expect(one(read.plain)).toMatchObject({ words: "later" });
        }
      );

      // The held change gives the new card an id another entry's card already holds: it goes live
      // under an id of its own, and the other card is left as it was.
      it.each(HOLDERS)(
        "puts %s's card live when its id is another card's",
        async what => {
          const other = await by.ok(
            by.send(
              "POST",
              "collections/parts_pages/entries?locale=en&fallback-locale=none",
              {
                title: "other",
                status: "published",
                lead: { words: "theirs", note: "kept" },
              }
            )
          );
          const otherPath = `collections/parts_pages/entries/${String(other.id)}`;
          const taken = one((await by.read(otherPath, "en")).lead)?.id;
          expect(typeof taken).toBe("string");
          const path = await heldNewCard(what, { withCard: false });
          await by.ok(
            by.save(path, "en", {
              lead: { id: taken, words: "new", note: "given" },
            })
          );
          const answer = await by.publish(path, {
            locales: ["en"],
            shared: true,
          });
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
          const card = await live(path);
          expect(card).toMatchObject({ words: "new", note: "given" });
          expect(card?.id).not.toBe(taken);
          expect(await live(otherPath)).toMatchObject({
            id: taken,
            words: "theirs",
            note: "kept",
          });
        }
      );

      // Two languages hold text for the same new instance, saved in either order, published at once:
      // one instance goes live, each language's text on it. A field of one field group matches any
      // id, so the cases are a field offering several field groups and a list.
      it.each(
        HOLDERS.flatMap(what =>
          (["English first", "German first"] as const).map(order => ({
            what,
            order,
          }))
        )
      )(
        "puts one new instance live with both languages' text, $what, $order",
        async ({ what, order }) => {
          const path = await heldNewCard(what, { withCard: false });
          // German needs a translation of its own before it can hold text.
          await by.ok(
            by.save(path, "de", { title: "eins", status: "published" })
          );
          const saveIn = async (locale: "en" | "de") => {
            const held = await by.read(path, locale, "&draft=1");
            const block = one(held.block) ?? {
              _componentType: "card",
            };
            const rows = (held.cards as Doc[] | undefined) ?? [];
            const row = rows[0] ?? { id: randomUUID() };
            await by.ok(
              by.save(path, locale, {
                block: {
                  ...block,
                  words: `block ${locale}`,
                  note: locale,
                  kind: "plain",
                },
                cards: [
                  {
                    ...row,
                    words: `row ${locale}`,
                    note: locale,
                    kind: "plain",
                  },
                ],
              })
            );
          };
          for (const locale of order === "English first"
            ? (["en", "de"] as const)
            : (["de", "en"] as const)) {
            await saveIn(locale);
          }
          const answer = await by.publish(path, { locales: "all" });
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
          for (const locale of ["en", "de"] as const) {
            const read = await by.read(path, locale);
            const blocks = Array.isArray(read.block)
              ? read.block
              : [read.block];
            expect(blocks.filter(Boolean)).toHaveLength(1);
            expect(one(read.block)).toMatchObject({
              words: `block ${locale}`,
              note: locale,
            });
            const rows = read.cards as Doc[];
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({
              words: `row ${locale}`,
              note: locale,
            });
          }
        }
      );

      // A field group holding no translated text, added and published by its parts.
      it("puts a new instance holding no translated text live by its parts", async () => {
        const path = await heldNewCard("an entry", { withCard: false });
        await by.ok(by.save(path, "en", { plain: { words: "shared" } }));
        const answer = await by.publish(path, {
          locales: ["en"],
          shared: true,
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        expect(one((await by.read(path, "en")).plain)).toMatchObject({
          words: "shared",
        });
      });

      // Unpublished, then published again as the editor does it: never left offline.
      it.each(HOLDERS)(
        "publishes %s again once unpublished, its held card with it",
        async what => {
          const path = await heldNewCard(what);
          const down = await by.send("POST", `${path}/unpublish`, {
            locales: "all",
            _overwrite: true,
          });
          expect(down.status, JSON.stringify(down.json)).toBeLessThan(300);
          const up = await by.publish(path, { locales: "all" });
          expect(up.status, JSON.stringify(up.json)).toBeLessThan(300);
          const read = await by.send(
            "GET",
            `${path}?locale=en&fallback-locale=none`
          );
          expect(read.status).toBe(200);
          expect(read.doc).toMatchObject({ status: "published" });
          expect(one(read.doc.lead)).toMatchObject({
            words: "new",
            note: "given",
          });
        }
      );
    }
  );
});
