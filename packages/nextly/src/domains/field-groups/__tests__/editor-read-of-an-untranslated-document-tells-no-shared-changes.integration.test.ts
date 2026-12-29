/**
 * An untranslated collection or Single has no shared part to publish apart from a language, so its
 * editor read never says shared changes wait (`_sharedChangesPending`), in either storage layout,
 * whichever language it is read in: the editor would offer a discard the server refuses.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, number, text } from "../../../config";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests } from "./helpers/document-requests";

const MAKER = "untranslated-read-maker";
const LANGUAGES = ["en", "fr", "de"] as const;

describeEachDialect(
  "an untranslated document's editor read says no shared changes wait",
  dialect => {
    describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
      let t: TestNextly;
      let by: Awaited<ReturnType<typeof documentRequests>>;
      const shape = {
        status: true,
        versions: { drafts: true },
        fields: [text({ name: "title" }), number({ name: "visits" })],
        access: { read: () => true, update: () => true, publish: () => true },
      };

      beforeAll(async () => {
        t = await createTestNextly({
          dialect,
          perLanguageStorage,
          localization: { locales: [...LANGUAGES], defaultLocale: "en" },
          collections: [
            defineCollection({
              slug: "untranslated_notes",
              ...shape,
              access: { ...shape.access, create: () => true },
            }),
          ],
          singles: [defineSingle({ slug: "untranslated_home", ...shape })],
        });
        await superAdminUser(t, MAKER);
        by = await documentRequests(t, MAKER);
      }, 120_000);

      afterAll(async () => {
        await t?.destroy();
      });

      // Broken by telling a shared draft of an untranslated document as shared changes waiting.
      it.each(["an entry", "the Single"] as const)(
        "says none on %s with a held change, in every language",
        async what => {
          let path = "singles/untranslated_home";
          if (what === "an entry") {
            const created = await by.ok(
              by.send("POST", "collections/untranslated_notes/entries", {
                title: "one",
                visits: 1,
                status: "published",
              })
            );
            path = `collections/untranslated_notes/entries/${String(created.id)}`;
          } else {
            await by.ok(
              by.save(path, "en", {
                title: "one",
                visits: 1,
                status: "published",
              })
            );
          }
          // A held change of a value every language shows.
          await by.ok(by.save(path, "en", { visits: 2 }));
          for (const locale of LANGUAGES) {
            const read = await by.read(path, locale, "&status=all&draft=1");
            expect(read.visits, locale).toBe(2);
            expect(read._sharedChangesPending ?? false, locale).toBe(false);
          }
        }
      );
    });
  }
);
