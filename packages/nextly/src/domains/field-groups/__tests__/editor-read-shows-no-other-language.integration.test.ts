/**
 * The editor's read that tells a language's shared changes shows that language's editor nothing of
 * another language's held change: no value of it, nor who made it or when. For an entry and a
 * Single, a French editor who may not read English reads French while English holds a change that
 * edits a shared value, made by another person.
 *
 * Kept whole, English's change is English's alone: the French read is as it was before it, key for
 * key, and tells French nothing pending. Kept by part, the shared value is the document's, every
 * language's, so the French read shows it with `_sharedChangesPending`, and still nothing of
 * English's own text or of the person who saved it.
 *
 * The plausible broken answers: a read whose signal is judged on another language's held change
 * (French told of English's), one that carries that change's values along with the signal, and one
 * that names its author. The French editor's own refusal to read English shows the rule holds them.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, text } from "../../../config";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests } from "./helpers/document-requests";

/** Edits English, and every language: the person whose name must not reach the French editor. */
const ENGLISH_EDITOR = "english-editor-zoe";
/** May read and change these documents in French alone. */
const FRENCH_EDITOR = "french-editor-only";
/** English's held text, which no French read may carry. */
const ENGLISH_WORDS = "Words held in English only";

const PAGES = "no_leak_pages";
const SINGLES = 4;
const singleSlug = (n: number) => `no_leak_home_${n}`;

const HOLDERS = ["an entry", "the Single"] as const;
type Holder = (typeof HOLDERS)[number];

/** French alone for the French editor; every language for everyone else. */
const frenchForTheFrenchEditor = ({
  locale,
  user,
}: {
  locale?: string;
  user?: { id?: unknown } | null;
}) => user?.id !== FRENCH_EDITOR || locale === "fr";

describeEachDialect(
  "the editor's read shows nothing of another language's held change",
  dialect => {
    describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
      let t: TestNextly;
      let english: Awaited<ReturnType<typeof documentRequests>>;
      let french: Awaited<ReturnType<typeof documentRequests>>;
      let singles = 0;

      const shape = {
        localized: true,
        status: true,
        versions: { drafts: true, maxPerDoc: false as const },
        fields: [
          text({ name: "title" }),
          text({ name: "sharedFlag", localized: false }),
        ],
      };
      const access = {
        read: frenchForTheFrenchEditor,
        update: frenchForTheFrenchEditor,
        publish: () => true,
      };

      beforeAll(async () => {
        t = await createTestNextly({
          dialect,
          perLanguageStorage,
          collections: [
            defineCollection({
              slug: PAGES,
              ...shape,
              access: { create: () => true, ...access },
            }),
          ],
          singles: Array.from({ length: SINGLES }, (_, n) =>
            defineSingle({ slug: singleSlug(n + 1), ...shape, access })
          ),
          localization: { locales: ["en", "fr"], defaultLocale: "en" },
        });
        await superAdminUser(t, ENGLISH_EDITOR);
        const slugs = [
          PAGES,
          ...Array.from({ length: SINGLES }, (_, n) => singleSlug(n + 1)),
        ];
        await userWhoMay(t, FRENCH_EDITOR, "read", slugs);
        await grantTo(t, FRENCH_EDITOR, "update", slugs);
        english = await documentRequests(t, ENGLISH_EDITOR);
        french = await documentRequests(t, FRENCH_EDITOR);
      }, 120_000);

      afterAll(async () => {
        await t?.destroy();
      });

      /** A document live in English and French, its shared value "live". */
      async function liveInBoth(what: Holder): Promise<string> {
        let path: string;
        if (what === "an entry") {
          const created = await english.ok(
            english.send(
              "POST",
              `collections/${PAGES}/entries?locale=en&fallback-locale=none`,
              { title: "one", sharedFlag: "live", status: "published" }
            )
          );
          path = `collections/${PAGES}/entries/${String(created.id)}`;
        } else {
          path = `singles/${singleSlug(++singles)}`;
          await english.ok(
            english.save(path, "en", {
              title: "one",
              sharedFlag: "live",
              status: "published",
            })
          );
        }
        await english.ok(
          english.save(path, "fr", { title: "un", status: "published" })
        );
        return path;
      }

      /** The editor's read of a language: its pending change, where it holds one. */
      const draftRead = (
        as: Awaited<ReturnType<typeof documentRequests>>,
        path: string,
        locale: string
      ) => as.read(path, locale, "&status=all&draft=1");

      it.each(HOLDERS)(
        "tells the French editor nothing of English's held change to %s: no value, no author, no time",
        async what => {
          const path = await liveInBoth(what);
          const before = await draftRead(french, path, "fr");

          await english.ok(
            english.save(path, "en", {
              title: ENGLISH_WORDS,
              sharedFlag: "held-in-english",
            })
          );
          // English's own read is told, so the change reaches the signal.
          expect(await draftRead(english, path, "en")).toHaveProperty(
            "_sharedChangesPending",
            true
          );

          const after = await draftRead(french, path, "fr");
          const said = JSON.stringify(after);
          expect(said).not.toContain(ENGLISH_WORDS);
          // The author's name and email both carry their id.
          expect(said).not.toContain(ENGLISH_EDITOR);
          if (!perLanguageStorage) {
            // Kept whole, English's change is English's: French's read is as it was, key for key,
            // but the document's version token, which every save moves and which names no value,
            // person or time.
            const { _rev: _after, ...afterRest } = after;
            const { _rev: _before, ...beforeRest } = before;
            expect(afterRest).toEqual(beforeRest);
            expect(afterRest).not.toHaveProperty("_sharedChangesPending");
          } else {
            expect(after).toMatchObject({
              title: "un",
              sharedFlag: "held-in-english",
              _sharedChangesPending: true,
            });
          }

          // The rule holds the French editor: English is not theirs to read.
          const refused = await french.send(
            "GET",
            `${path}?locale=en&fallback-locale=none&status=all&draft=1`
          );
          expect(
            refused.status,
            JSON.stringify(refused.json)
          ).toBeGreaterThanOrEqual(400);
          expect(JSON.stringify(refused.json)).not.toContain(ENGLISH_WORDS);
        }
      );
    });
  }
);
