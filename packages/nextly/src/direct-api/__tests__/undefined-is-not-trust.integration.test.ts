/**
 * A call that forwards `overrideAccess: undefined`, as code passing on an
 * optional does, keeps the instance's own setting: on the shared instance,
 * whose default is checked, it is judged, never trusted.
 *
 * What separates this from a plausible broken read: one that merges the
 * call over the instance's defaults as a spread, where a present-but-undefined
 * key erases the default `false`, and then asks whether the result is
 * anything but `false`. That read runs the call trusted. A field rewrite and
 * a translation review each read the caller that way before; collection
 * reads and writes did not.
 */
import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, text } from "../../config";
import { NextlyError } from "../../errors/nextly-error";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { requireNextly } from "../nextly";

const SLUG = "utposts";

let t: TestNextly | undefined;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

/** An entry with a shared field and a translated one, in two languages. */
async function boot(dialect: TestDialect): Promise<string> {
  t = await createTestNextly({
    dialect,
    localization: { locales: ["en", "es"], defaultLocale: "en" },
    collections: [
      defineCollection({
        slug: SLUG,
        localized: true,
        fields: [
          text({ name: "title", localized: true }),
          text({ name: "code", localized: false }),
        ],
      }),
    ],
  });
  const created = (await t.nextly.create({
    collection: SLUG,
    locale: "en",
    data: { title: "Hi", code: "a" },
  } as never)) as unknown as { item: { id: string } };
  await t.nextly.update({
    collection: SLUG,
    id: created.item.id,
    locale: "es",
    data: { title: "Hola", _overwrite: true },
  } as never);
  return created.item.id;
}

/** The code `work` is refused with, or "not refused". */
async function refusalOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (NextlyError.is(error)) return error.code;
    throw error;
  }
  return "not refused";
}

describe.each(getConfiguredTestDialects())(
  "a call forwarding overrideAccess: undefined to the shared instance (%s)",
  (dialect: TestDialect) => {
    it("is judged by a field rewrite, as a visitor, and trusted only when it asks", async () => {
      const id = await boot(dialect);
      const row = (await t!.nextly.findByID({
        collection: SLUG,
        id,
      } as never)) as unknown as { _rev: string };
      const asked = {
        collection: SLUG,
        id,
        field: "code",
        expectedVersion: row._rev,
        set: { value: "b" },
        reason: "a test of who the call is made as",
      };

      expect(
        await refusalOf(
          requireNextly().rewriteField({ ...asked, overrideAccess: undefined })
        )
      ).toBe("AUTH_REQUIRED");
      // The control: the same rewrite, asking for trust, is made.
      await requireNextly().rewriteField({ ...asked, overrideAccess: true });
      expect(
        (
          (await t!.nextly.findByID({
            collection: SLUG,
            id,
          } as never)) as unknown as { code: string }
        ).code
      ).toBe("b");
    });

    it("is judged by a translation review, as a visitor, and trusted only when it asks", async () => {
      const id = await boot(dialect);
      const asked = { collection: SLUG, id, locale: "es", field: "title" };

      expect(
        await refusalOf(
          requireNextly().translations.sourceChange({
            ...asked,
            overrideAccess: undefined,
          })
        )
      ).toBe("AUTH_REQUIRED");
      // The control: the same review, asking for trust, is shown.
      expect(
        await requireNextly().translations.sourceChange({
          ...asked,
          overrideAccess: true,
        })
      ).toMatchObject({ available: true });
    });
  }
);
