/**
 * A field group placed inside a group with no name is stored at the level the group sits in, as one
 * beside it is: its instances are rows of their own, and a save patching one child of it is judged
 * by every other language's rules on the whole instance as it will stand, the patch laid over the
 * live instance with its untouched shared children. The Schema Builder's save takes such a group at
 * a collection's top level, one inside another included, so the collections here are made by it.
 *
 * Three languages, so a language asked neither as the one written nor as the default shows up:
 * German's rules on the field group's shared children read its shared `enabled` flag, which the
 * patch leaves alone. One child may not change in German while the flag is on, the other only
 * while it is on, so each direction is asked: a patch the whole instance refuses is refused, and
 * one it allows is not refused for the children it leaves out. A translated collection with no
 * lifecycle, where an English save goes live in French and German at once. Run on per-language
 * storage, every installation's layout, through the Builder's own save: production-reachable.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { checkbox, defineFieldGroup, text } from "../../../config";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { clearCachedSnapshot } from "../../../init/schema-snapshot-cache";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import { _resetEnvCache } from "../../../shared/lib/env";
import { clearRegistryRowCache } from "../../dynamic-collections/services/collection-row-cache";
import { documentRequests } from "../../field-groups/__tests__/helpers/document-requests";

const EDITOR = "fgl-editor";

/** The flag a rule reads, in the instance it is handed. */
const enabledOf = (data: unknown) =>
  (data as { enabled?: unknown } | undefined)?.enabled;

/**
 * A field group with a caption of each language's own, so its rules are told the one language
 * asked; two shared children, and the shared flag their rules read.
 */
const hero = defineFieldGroup({
  slug: "fgl_hero",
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

/**
 * A field group whose one ruled child may not change in German while its shared flag is on, for a
 * document with Draft/Published: a publish of English puts a shared change live in each language
 * already live.
 */
const gate = defineFieldGroup({
  slug: "fgl_gate",
  fields: [
    text({ name: "caption" }),
    text({
      name: "code",
      localized: false,
      access: {
        update: ({ data, locale }: { data?: unknown; locale?: string }) =>
          locale !== "de" || enabledOf(data) !== true,
      },
    }),
    checkbox({ name: "enabled" }),
  ],
});
const LIVE = "fgl_live";

const placed = { name: "hero", type: "component", component: "fgl_hero" };
/** Where the field group sits: in one group with no name, or in one inside another. */
const LAYOUTS = {
  "a group with no name": [
    { type: "group", label: "Layout", fields: [placed] },
  ],
  "a group with no name inside another": [
    {
      type: "group",
      label: "Outer",
      fields: [{ type: "group", label: "Inner", fields: [placed] }],
    },
  ],
} as const;
type Layout = keyof typeof LAYOUTS;
const slugOf = (layout: Layout) =>
  layout === "a group with no name" ? "fgl_one" : "fgl_two";
const CHILDREN = ["code", "label"] as const;

/** A Builder save as a development server runs it, failing with its answer where it did not succeed. */
async function builderSaved(save: () => Promise<unknown>): Promise<void> {
  const response = (await save()) as Response;
  expect(response.status, await response.clone().text()).toBeLessThan(300);
}

describe.each(getConfiguredTestDialects())(
  "a field group laid out in a group with no name is judged whole (%s, per-language storage, production-reachable)",
  dialect => {
    let t: TestNextly;
    let projectRoot = "";

    beforeAll(async () => {
      // What a development save writes beside the app goes to a project of its own.
      projectRoot = await mkdtemp(join(tmpdir(), "nextly-fgl-"));
      vi.spyOn(process, "cwd").mockReturnValue(projectRoot);
      clearCachedSnapshot();
      t = await createTestNextly({
        dialect,
        perLanguageStorage: true,
        localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
        fieldGroups: [hero, gate],
      });
      expect(t.adapter.dialect).toBe(dialect);
      const previous = process.env.NODE_ENV;
      vi.stubEnv("NODE_ENV", "development");
      try {
        const builds = [
          ...(Object.keys(LAYOUTS) as Layout[]).map(layout => ({
            slug: slugOf(layout),
            status: false,
            laidOut: LAYOUTS[layout] as readonly unknown[],
          })),
          {
            slug: LIVE,
            status: true,
            laidOut: [
              {
                type: "group",
                label: "Layout",
                fields: [
                  { name: "gate", type: "component", component: "fgl_gate" },
                ],
              },
            ] as readonly unknown[],
          },
        ];
        for (const { slug, status, laidOut } of builds) {
          const title = { name: "title", type: "text", localized: true };
          await builderSaved(() =>
            dispatchCollections(
              {} as ServiceContainer,
              "createCollection",
              {},
              {
                name: slug,
                label: slug,
                localized: true,
                status,
                fields: [title],
              }
            )
          );
          clearRegistryRowCache();
          const [row] = await t.adapter.executeQuery<{ version: unknown }>(
            `SELECT schema_version AS version FROM dynamic_collections WHERE slug = '${slug}'`
          );
          // The group with no name at the top level, which only the Builder's save takes.
          await builderSaved(() =>
            dispatchCollections(
              {} as ServiceContainer,
              "applySchemaChanges",
              { collectionName: slug },
              {
                fields: [title, ...laidOut],
                confirmed: true,
                schemaVersion: Number(row?.version ?? 1),
              }
            )
          );
          clearRegistryRowCache();
        }
      } finally {
        vi.stubEnv("NODE_ENV", previous);
      }
      const slugs = [...(Object.keys(LAYOUTS) as Layout[]).map(slugOf), LIVE];
      await userWhoMay(t, EDITOR, "read", slugs);
      for (const action of ["create", "update", "publish", "unpublish"]) {
        await grantTo(t, EDITOR, action, slugs);
      }
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      _resetEnvCache();
      clearCachedSnapshot();
      if (projectRoot) await rm(projectRoot, { recursive: true, force: true });
    });

    /** An entry with its field group's children at "a" and its flag on, in every language. */
    async function flagOn(layout: Layout) {
      const editor = await documentRequests(t, EDITOR);
      const slug = slugOf(layout);
      const created = await editor.ok(
        editor.send("POST", `collections/${slug}/entries?locale=en`, {
          title: "one",
          hero: { caption: "en", code: "a", label: "a", enabled: true },
        })
      );
      const path = `collections/${slug}/entries/${String(created.id)}`;
      return { path, editor };
    }

    it.each(
      (Object.keys(LAYOUTS) as Layout[]).flatMap(layout =>
        CHILDREN.map(child => ({ layout, child }))
      )
    )(
      "judges an English patch of the field group's $child in $layout by German's rule on the whole instance",
      async ({ layout, child }) => {
        const { path, editor } = await flagOn(layout);
        const shown = async (locale: string) =>
          ((await editor.read(path, locale)).hero as Record<string, unknown>)[
            child
          ];
        // The flag is on in every language before the patch.
        for (const locale of ["en", "fr", "de"]) {
          expect(
            ((await editor.read(path, locale)).hero as Record<string, unknown>)
              .enabled
          ).toBe(true);
        }
        const answer = await editor.save(path, "en", {
          hero: { [child]: "b" },
        });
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

    // With Draft/Published each language publishes on its own: an English publish patching the
    // shared child puts it live in French and German, already live, and German's rule is asked of
    // the whole instance, its shared flag included, which the patch leaves alone.
    it("judges an English publish of a patch to the field group's code by German's rule on the whole instance", async () => {
      const editor = await documentRequests(t, EDITOR);
      const created = await editor.ok(
        editor.send("POST", `collections/${LIVE}/entries?locale=en`, {
          title: "one",
          gate: { caption: "en", code: "a", enabled: true },
          status: "published",
        })
      );
      const path = `collections/${LIVE}/entries/${String(created.id)}`;
      for (const locale of ["fr", "de"]) {
        await editor.ok(
          editor.save(path, locale, { title: locale, status: "published" })
        );
      }
      const shown = async (locale: string) =>
        (await editor.read(path, locale)).gate as Record<string, unknown>;
      for (const locale of ["en", "fr", "de"]) {
        expect(await shown(locale)).toMatchObject({ code: "a", enabled: true });
      }
      const answer = await editor.save(path, "en", {
        gate: { code: "b" },
        status: "published",
      });
      // German refuses it while the flag is on, and the flag is on.
      expect(answer.status, JSON.stringify(answer.json)).toBe(400);
      expect(JSON.stringify(answer.json)).toContain("FORBIDDEN");
      for (const locale of ["en", "fr", "de"]) {
        expect((await shown(locale)).code).toBe("a");
      }
    });
  }
);
