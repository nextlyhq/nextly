/**
 * A translated Single with no lifecycle may have a field of its own named `status`: a business
 * value, not Draft/Published. A save of a shared value goes live in every language at once, so
 * each other language's field rules are asked of it, on that language's document as the save
 * leaves it. That document keeps the Single's own `status` as it holds it: no lifecycle status
 * is laid over it, so a rule forbidding any change to `status` does not refuse a save that leaves
 * it alone, and still keeps a save from changing it.
 *
 * Three languages, so the asking reaches a language neither written nor the default. Run on
 * per-language storage, every installation's layout, so each case is production-reachable.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineSingle, number, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { documentRequests } from "../../field-groups/__tests__/helpers/document-requests";

const EDITOR = "bs-editor";
const SLUG = "bs_settings";
const PATH = `singles/${SLUG}`;

describe.each(getConfiguredTestDialects())(
  "a Single without a lifecycle judges its own status field as it holds it (%s, per-language storage, production-reachable)",
  dialect => {
    let t: TestNextly;
    let editor: Awaited<ReturnType<typeof documentRequests>>;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: true,
        localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
        singles: [
          defineSingle({
            slug: SLUG,
            localized: true,
            access: { read: () => true, update: () => true },
            fields: [
              text({ name: "tagline" }),
              number({ name: "price", localized: false }),
              // The Single's own status, which no save may change.
              text({
                name: "status",
                localized: false,
                access: { update: () => false },
              }),
            ],
          }),
        ],
      });
      expect(t.adapter.dialect).toBe(dialect);
      await userWhoMay(t, EDITOR, "read", [SLUG]);
      await grantTo(t, EDITOR, "update", [SLUG]);
      editor = await documentRequests(t, EDITOR);
      // Trusted set-up code writes the business status and a price.
      await t.nextly.updateSingle({
        slug: SLUG as never,
        data: { tagline: "en", price: 10, status: "open", _overwrite: true },
        locale: "en",
      } as never);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    const shown = (locale: string) => editor.read(PATH, locale);

    it("saves a shared price, the status left alone, in every language", async () => {
      const answer = await editor.save(PATH, "en", { price: 9 });
      expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
      for (const locale of ["en", "fr", "de"]) {
        const read = await shown(locale);
        expect(read.price).toBe(9);
        expect(read.status).toBe("open");
      }
    });

    it("still keeps a save from changing the status", async () => {
      await editor.save(PATH, "en", { status: "closed" });
      for (const locale of ["en", "fr", "de"]) {
        expect((await shown(locale)).status).toBe("open");
      }
    });
  }
);
