/**
 * A held change that swaps a zone's one instance to another kind and back to the live one's kind,
 * sent without ids, holds the live instance, updated: its publish pairs the instance with the live
 * one, so every other language's text on it stays, live and held. Named afresh instead, it would go live as a new
 * instance in the live one's place, and French's and German's text would be left behind with the
 * instance it replaced.
 *
 * An entry and a Single, in English, French and German, in both storage layouts.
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
  text,
} from "../../../config";
import { describeEachDialectAndStorage } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const MAKER = "swap-back-maker";

describeEachDialectAndStorage(
  "a held swap back to the live kind",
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
          fieldGroup({ name: "block", components: ["card", "tile"] }),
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
            slug: "tile",
            localized: true,
            fields: [text({ name: "words" })],
          }),
        ],
        collections: [defineCollection({ slug: "swap_back_pages", ...shape })],
        singles: [defineSingle({ slug: "swap_back_home", ...shape })],
        localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
      });
      await superAdminUser(t, MAKER);
    }, 120_000);

    beforeEach(async () => {
      by = await documentRequests(t, MAKER);
    });

    afterAll(async () => {
      await t?.destroy();
    });

    const card = (words: string, id?: unknown) => ({
      _componentType: "card",
      ...(id === undefined ? {} : { id }),
      words,
    });

    for (const kind of ["entry", "Single"] as const) {
      // Broken by naming the instance held back from the held document alone, where the other
      // kind stands: it got a new id, and went live in the live card's place without its text.
      it(`${kind}: keeps every other language's text on the live card a held change swaps back to`, async () => {
        let path = "singles/swap_back_home";
        if (kind === "entry") {
          const created = await by.ok(
            by.send(
              "POST",
              "collections/swap_back_pages/entries?locale=en&fallback-locale=none",
              {
                title: "one",
                slug: `swap-back-${++made}`,
                block: card("Z en"),
                status: "published",
              }
            )
          );
          path = `collections/swap_back_pages/entries/${String(created.id)}`;
        } else {
          await by.ok(
            by.save(path, "en", {
              title: "one",
              block: card("Z en"),
              status: "published",
            })
          );
        }
        const z = one((await by.read(path, "en")).block)?.id;
        for (const locale of ["fr", "de"]) {
          await by.ok(
            by.save(path, locale, {
              title: `one ${locale}`,
              block: card(`Z ${locale}`, z),
              status: "published",
            })
          );
        }

        // French holds text of its own on the card, unpublished.
        await by.ok(by.save(path, "fr", { block: card("Z fr, held", z) }));

        // Held in English, without ids: to a tile, then back to a card.
        await by.ok(
          by.save(path, "en", {
            block: { _componentType: "tile", words: "a tile" },
          })
        );
        await by.ok(by.save(path, "en", { block: card("Z en, again") }));
        await by.ok(by.save(path, "en", { status: "published" }));

        const blockIn = async (locale: string, more = "") =>
          one((await by.read(path, locale, more)).block) as Doc | undefined;
        // English's change lands on the live card, an update; French's and German's live text
        // stays on it, and French's held text with it.
        const expected: Record<string, string> = {
          en: "Z en, again",
          fr: "Z fr",
          de: "Z de",
        };
        for (const [locale, words] of Object.entries(expected)) {
          expect(await blockIn(locale), locale).toMatchObject({
            id: z,
            _componentType: "card",
            words,
          });
        }
        expect(await blockIn("fr", "&draft=1"), "fr held").toMatchObject({
          id: z,
          words: "Z fr, held",
        });
        await by.ok(by.save(path, "fr", { status: "published" }));
        expect(await blockIn("fr"), "fr published").toMatchObject({
          id: z,
          words: "Z fr, held",
        });
      });
    }
  }
);
