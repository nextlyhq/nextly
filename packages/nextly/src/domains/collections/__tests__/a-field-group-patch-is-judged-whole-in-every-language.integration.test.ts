/**
 * A save that patches one child of a field group every language shares is judged by every other
 * language's rules on the whole instance as it will stand: the patch laid over the live instance,
 * its untouched shared children included. On a translated document with no lifecycle, an English
 * save goes live in French and German at once.
 *
 * Three languages, so a language asked neither as the one written nor as the default shows up:
 * German's rules on the field group's shared children read its shared `enabled` flag, which the
 * patch leaves alone. One child may not change in German while the flag is on, the other only
 * while it is on. Each direction is asked: a patch the whole instance refuses is refused, and one
 * it allows is not refused for the children it leaves out.
 * Entries and Singles, each asked the same.
 * Run on per-language storage, every installation's layout, so each case is
 * production-reachable.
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
  checkbox,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  text,
} from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { documentRequests } from "../../field-groups/__tests__/helpers/document-requests";

const EDITOR = "fgw-editor";

/** The flag a rule reads, in the instance it is handed. */
const enabledOf = (data: unknown) =>
  (data as { enabled?: unknown } | undefined)?.enabled;

/**
 * A field group with a caption of each language's own, so its rules are told the one language
 * asked; two shared children, and the shared flag their rules read.
 */
const hero = defineFieldGroup({
  slug: "fgw_hero",
  fields: [
    text({ name: "caption" }),
    text({
      name: "code",
      localized: false,
      access: {
        // German may not change it while the flag is on.
        update: ({ data, locale }: { data?: unknown; locale?: string }) =>
          locale !== "de" || enabledOf(data) !== true,
      },
    }),
    text({
      name: "label",
      localized: false,
      access: {
        // German may change it only while the flag is on.
        update: ({ data, locale }: { data?: unknown; locale?: string }) =>
          locale !== "de" || enabledOf(data) === true,
      },
    }),
    checkbox({ name: "enabled" }),
  ],
});
const shape = {
  localized: true,
  fields: [
    text({ name: "title" }),
    fieldGroup({ name: "hero", component: "fgw_hero" }),
  ],
};
const access = { read: () => true, update: () => true };
const HOLDERS = ["an entry", "a Single"] as const;
const CHILDREN = ["code", "label"] as const;
const singleOf = (child: string) => `fgw_home_${child}`;

describe.each(getConfiguredTestDialects())(
  "a field-group patch is judged whole in every language (%s, per-language storage, production-reachable)",
  dialect => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: true,
        localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
        fieldGroups: [hero],
        collections: [
          defineCollection({
            slug: "fgw_pages",
            ...shape,
            access: { ...access, create: () => true },
          }),
        ],
        singles: CHILDREN.map(child =>
          defineSingle({ slug: singleOf(child), ...shape, access })
        ),
      });
      expect(t.adapter.dialect).toBe(dialect);
      const slugs = ["fgw_pages", ...CHILDREN.map(singleOf)];
      await userWhoMay(t, EDITOR, "read", slugs);
      for (const action of ["create", "update"]) {
        await grantTo(t, EDITOR, action, slugs);
      }
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** `what` with its field group's children at "a" and its flag on, in every language. */
    async function flagOn(what: (typeof HOLDERS)[number], child: string) {
      const editor = await documentRequests(t, EDITOR);
      let path = `singles/${singleOf(child)}`;
      if (what === "an entry") {
        const created = await editor.ok(
          editor.send("POST", "collections/fgw_pages/entries?locale=en", {
            title: "one",
            hero: { caption: "en", code: "a", label: "a", enabled: false },
          })
        );
        path = `collections/fgw_pages/entries/${String(created.id)}`;
      } else {
        await editor.ok(
          editor.save(path, "en", {
            title: "one",
            hero: { caption: "en", code: "a", label: "a", enabled: false },
          })
        );
      }
      // The flag on by itself, so neither child's rule is asked of a change to it.
      await editor.ok(editor.save(path, "en", { hero: { enabled: true } }));
      return { path, editor };
    }

    it.each(HOLDERS.flatMap(what => CHILDREN.map(child => ({ what, child }))))(
      "judges an English patch of $what's field-group $child by German's rule on the whole instance",
      async ({ what, child }) => {
        const { path, editor } = await flagOn(what, child);
        const answer = await editor.save(path, "en", {
          hero: { [child]: "b" },
        });
        const shown = async (locale: string) =>
          ((await editor.read(path, locale)).hero as Record<string, unknown>)[
            child
          ];
        if (child === "code") {
          // German refuses it while the flag is on, and the flag is on.
          expect(answer.status, JSON.stringify(answer.json)).toBe(400);
          const named = (
            (
              answer.json.error as
                | { data?: { errors?: { path?: string; code?: string }[] } }
                | undefined
            )?.data?.errors ?? []
          ).map(issue => `${issue.path} ${issue.code}`);
          expect(named).toContain("hero.code FORBIDDEN");
          for (const locale of ["en", "fr", "de"]) {
            expect(await shown(locale)).toBe("a");
          }
          return;
        }
        // German lets it change while the flag is on, and the flag is on.
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        for (const locale of ["en", "fr", "de"]) {
          expect(await shown(locale)).toBe("b");
        }
      }
    );
  }
);
