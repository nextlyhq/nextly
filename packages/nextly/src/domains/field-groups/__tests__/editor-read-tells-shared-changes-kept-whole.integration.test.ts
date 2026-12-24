/**
 * What the editor's read of a language says about shared changes waiting in its pending work, for
 * an entry and a Single.
 *
 * Kept whole (without per-language storage), a language's pending change holds the whole document,
 * its shared values too, and a publish of that language alone is refused while they differ from
 * the live ones (`SHARED_EDITS_PENDING`). The editor read of that language says so with
 * `_sharedChangesPending`, by the refusal's own judgement, and adds `_sharedChangesKeptWhole`, so
 * the editor can word a discard for this language's held shared values. Kept by part, the shared
 * part's draft answers `_sharedChangesPending` as it always has, and nothing says kept whole.
 *
 * The plausible broken answers: a read that says nothing kept whole (the editor never offers the
 * discard the refusal asks for), one that disagrees with the refusal (it would offer a discard the
 * publish does not need, or hide one it does), one that says kept whole under per-language
 * storage, and one that tells a read which shows no pending change.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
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

const MAKER = "kept-whole-maker";

const HOLDERS = ["an entry", "the Single"] as const;
type Holder = (typeof HOLDERS)[number];

describeEachDialect("shared changes told to the editor's read", dialect => {
  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    let t: TestNextly;
    let by: Awaited<ReturnType<typeof documentRequests>>;
    let singles = 0;
    const SINGLES = 8;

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
      read: () => true,
      update: () => true,
      publish: () => true,
    };

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        collections: [
          defineCollection({
            slug: "kept_pages",
            ...shape,
            access: { create: () => true, ...access },
          }),
        ],
        singles: Array.from({ length: SINGLES }, (_, n) =>
          defineSingle({ slug: `kept_home_${n + 1}`, ...shape, access })
        ),
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
      });
      await superAdminUser(t, MAKER);
    }, 120_000);

    beforeEach(async () => {
      by = await documentRequests(t, MAKER);
    });

    afterAll(async () => {
      await t?.destroy();
    });

    /** A document live in English and French, its shared value "live". */
    async function liveInBoth(what: Holder): Promise<string> {
      let path: string;
      if (what === "an entry") {
        const created = await by.ok(
          by.send(
            "POST",
            "collections/kept_pages/entries?locale=en&fallback-locale=none",
            { title: "one", sharedFlag: "live", status: "published" }
          )
        );
        path = `collections/kept_pages/entries/${String(created.id)}`;
      } else {
        path = `singles/kept_home_${++singles}`;
        await by.ok(
          by.save(path, "en", {
            title: "one",
            sharedFlag: "live",
            status: "published",
          })
        );
      }
      await by.ok(by.save(path, "fr", { title: "un", status: "published" }));
      return path;
    }

    /** The editor's read of a language: its pending change, where it holds one. */
    const draftRead = (path: string, locale: string) =>
      by.read(path, locale, "&status=all&draft=1");

    if (!perLanguageStorage) {
      // Broken by telling nothing kept whole (the read said nothing before), or by a judgement of
      // its own that disagrees with the refusal.
      it.each(HOLDERS)(
        "tells the editor's read of French that its change kept whole edits a shared value of %s, as the refusal of publishing French alone says",
        async what => {
          const path = await liveInBoth(what);
          await by.ok(
            by.save(path, "fr", { title: "deux", sharedFlag: "held" })
          );

          const french = await draftRead(path, "fr");
          expect(french).toMatchObject({
            title: "deux",
            sharedFlag: "held",
            _isWorkingDraft: true,
            _sharedChangesPending: true,
            _sharedChangesKeptWhole: true,
          });
          // English holds no change of its own, so its read shows none and is told nothing.
          const english = await draftRead(path, "en");
          expect(english).not.toHaveProperty("_isWorkingDraft");
          expect(english).not.toHaveProperty("_sharedChangesPending");
          expect(english).not.toHaveProperty("_sharedChangesKeptWhole");

          // The refusal the read derives from answers the same.
          const alone = await by.publish(path, { locales: ["fr"] });
          expect(
            alone.status,
            JSON.stringify(alone.json)
          ).toBeGreaterThanOrEqual(400);
          expect(JSON.stringify(alone.json)).toContain("SHARED_EDITS_PENDING");
        }
      );

      // Broken by asking only where the read language is itself live: French, never published,
      // holds a change that edits a shared value while English is live, and its publish alone is
      // refused all the same.
      it.each(HOLDERS)(
        "tells the editor's read of French, live nowhere yet, that its held change edits a shared value of %s while English is live, as the refusal says",
        async what => {
          let path: string;
          if (what === "an entry") {
            const created = await by.ok(
              by.send(
                "POST",
                "collections/kept_pages/entries?locale=en&fallback-locale=none",
                { title: "one", sharedFlag: "live", status: "published" }
              )
            );
            path = `collections/kept_pages/entries/${String(created.id)}`;
          } else {
            path = `singles/kept_home_${++singles}`;
            await by.ok(
              by.save(path, "en", {
                title: "one",
                sharedFlag: "live",
                status: "published",
              })
            );
          }
          // English alone is live; French's first save changes a shared value too.
          await by.ok(
            by.save(path, "fr", { title: "deux", sharedFlag: "held" })
          );

          const french = await draftRead(path, "fr");
          expect(french).toMatchObject({
            title: "deux",
            sharedFlag: "held",
            _sharedChangesPending: true,
            _sharedChangesKeptWhole: true,
          });
          const alone = await by.publish(path, { locales: ["fr"] });
          expect(
            alone.status,
            JSON.stringify(alone.json)
          ).toBeGreaterThanOrEqual(400);
          expect(JSON.stringify(alone.json)).toContain("SHARED_EDITS_PENDING");
        }
      );

      // Broken by saying a change is pending wherever a language holds one, or by saying kept
      // whole beside `false`, which the editor would read as a discard to offer.
      it.each(HOLDERS)(
        "tells the editor's read of French that its change kept whole edits only French's text of %s, as publishing French alone then does",
        async what => {
          const path = await liveInBoth(what);
          await by.ok(by.save(path, "fr", { title: "deux" }));

          const french = await draftRead(path, "fr");
          expect(french).toMatchObject({
            title: "deux",
            sharedFlag: "live",
            _isWorkingDraft: true,
            _sharedChangesPending: false,
          });
          expect(french).not.toHaveProperty("_sharedChangesKeptWhole");

          // The refusal the read derives from finds nothing shared: French goes live alone.
          const alone = await by.publish(path, { locales: ["fr"] });
          expect(alone.status, JSON.stringify(alone.json)).toBeLessThan(300);
          expect(await by.read(path, "fr")).toMatchObject({
            title: "deux",
            sharedFlag: "live",
          });
        }
      );
    } else {
      // Broken by asking the judgement for a change kept whole under per-language storage, which
      // says kept whole beside the shared draft's answer.
      it.each(HOLDERS)(
        "tells the editor's read of French of %s's shared draft as before, and never says kept whole",
        async what => {
          const path = await liveInBoth(what);
          await by.ok(by.save(path, "fr", { title: "deux" }));
          const translatedOnly = await draftRead(path, "fr");
          expect(translatedOnly).toMatchObject({
            title: "deux",
            _isWorkingDraft: true,
            _sharedChangesPending: false,
          });
          expect(translatedOnly).not.toHaveProperty("_sharedChangesKeptWhole");

          await by.ok(by.save(path, "fr", { sharedFlag: "held" }));
          const withShared = await draftRead(path, "fr");
          expect(withShared).toMatchObject({
            sharedFlag: "held",
            _isWorkingDraft: true,
            _sharedChangesPending: true,
          });
          expect(withShared).not.toHaveProperty("_sharedChangesKeptWhole");
        }
      );
    }

    // Broken by telling a read that shows no pending change: only the editor's read of the
    // change carries either key.
    it.each(HOLDERS)(
      "tells neither on a read of %s that is not the editor's read of a pending change",
      async what => {
        const path = await liveInBoth(what);
        await by.ok(by.save(path, "fr", { title: "deux", sharedFlag: "held" }));
        // The editor's read is told, so the document reaches the signal.
        expect(await draftRead(path, "fr")).toHaveProperty(
          "_sharedChangesPending",
          true
        );

        for (const read of [
          await by.read(path, "fr"),
          await by.read(path, "fr", "&status=all"),
        ]) {
          expect(read).toMatchObject({ title: "un", sharedFlag: "live" });
          expect(read).not.toHaveProperty("_sharedChangesPending");
          expect(read).not.toHaveProperty("_sharedChangesKeptWhole");
        }
      }
    );
  });
});
