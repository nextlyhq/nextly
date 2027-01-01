/**
 * A named group marked shared, laid out inside a group with no name, is stored whole on the
 * shared row as one beside the group with no name is: the translations table holds a column for
 * the fields a row holds, a group with no name's among them, and none for a container marked
 * shared, so the group's text, a field group's inside it included, is every language's. A save changing it changes it in every language at once, so each other language's
 * rules are asked of the change with its text, never of the structure under that language's own
 * older text, which would read as no change.
 *
 * The Schema Builder's save takes a group with no name at a collection's top level, so the
 * collection is made by it; the text sits in a field group defined in code, whose rule refuses a
 * French-only editor wherever English is asked: a field rule can sit there, as on no field the
 * Builder writes itself, and a definition in code takes no field without a name at any depth. Three languages, a translated collection with no
 * lifecycle, where a French save goes live in English and German at once. Run on per-language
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
import { defineFieldGroup, text } from "../../../config";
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

const FR_EDITOR = "csw-fr-editor";
const EVERYWHERE = "csw-everywhere";
const SLUG = "csw_pages";

/** The caption's rule: the French editor only where English is not asked. */
const captionRule = ({
  user,
  locale,
  locales,
}: {
  user?: { id?: unknown } | null;
  locale?: string;
  locales?: readonly string[];
}) =>
  user?.id === EVERYWHERE ||
  (locale !== "en" && !(locales ?? []).includes("en"));

const card = defineFieldGroup({
  slug: "csw_card",
  fields: [text({ name: "caption", access: { update: captionRule } })],
});

/** A Builder save as a development server runs it, failing with its answer where it did not succeed. */
async function builderSaved(save: () => Promise<unknown>): Promise<void> {
  const response = (await save()) as Response;
  expect(response.status, await response.clone().text()).toBeLessThan(300);
}

describe.each(getConfiguredTestDialects())(
  "a container laid out in a group with no name is shared whole (%s, per-language storage, production-reachable)",
  dialect => {
    let t: TestNextly;
    let projectRoot = "";

    beforeAll(async () => {
      projectRoot = await mkdtemp(join(tmpdir(), "nextly-csw-"));
      vi.spyOn(process, "cwd").mockReturnValue(projectRoot);
      clearCachedSnapshot();
      t = await createTestNextly({
        dialect,
        perLanguageStorage: true,
        localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
        fieldGroups: [card],
      });
      expect(t.adapter.dialect).toBe(dialect);
      const previous = process.env.NODE_ENV;
      vi.stubEnv("NODE_ENV", "development");
      try {
        const title = { name: "title", type: "text", localized: true };
        await builderSaved(() =>
          dispatchCollections(
            {} as ServiceContainer,
            "createCollection",
            {},
            {
              name: SLUG,
              label: SLUG,
              localized: true,
              status: false,
              fields: [title],
            }
          )
        );
        clearRegistryRowCache();
        const [row] = await t.adapter.executeQuery<{ version: unknown }>(
          `SELECT schema_version AS version FROM dynamic_collections WHERE slug = '${SLUG}'`
        );
        // A named group holding the field group, inside a group with no name at the top level,
        // which only the Builder's save takes.
        await builderSaved(() =>
          dispatchCollections(
            {} as ServiceContainer,
            "applySchemaChanges",
            { collectionName: SLUG },
            {
              fields: [
                title,
                {
                  type: "group",
                  label: "Layout",
                  fields: [
                    {
                      name: "slides",
                      type: "group",
                      // Shared: kept whole on the row, its text every language's.
                      localized: false,
                      fields: [
                        {
                          name: "card",
                          type: "component",
                          component: "csw_card",
                        },
                      ],
                    },
                  ],
                },
              ],
              confirmed: true,
              schemaVersion: Number(row?.version ?? 1),
            }
          )
        );
        clearRegistryRowCache();
      } finally {
        vi.stubEnv("NODE_ENV", previous);
      }
      for (const person of [FR_EDITOR, EVERYWHERE]) {
        await userWhoMay(t, person, "read", [SLUG]);
        for (const action of ["create", "update"]) {
          await grantTo(t, person, action, [SLUG]);
        }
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

    it.each([FR_EDITOR, EVERYWHERE])(
      "asks English's rule when %s changes the shared caption in French",
      async caller => {
        const everywhere = await documentRequests(t, EVERYWHERE);
        const created = await everywhere.ok(
          everywhere.send("POST", `collections/${SLUG}/entries?locale=en`, {
            title: "one",
            slides: { card: { caption: "old" } },
          })
        );
        const path = `collections/${SLUG}/entries/${String(created.id)}`;
        const captionIn = async (locale: string) =>
          (
            (
              (await everywhere.read(path, locale)).slides as
                | { card?: { caption?: unknown } }
                | undefined
            )?.card as { caption?: unknown } | undefined
          )?.caption;
        // Stored whole on the shared row: every language shows the one caption.
        for (const locale of ["en", "fr", "de"]) {
          expect(await captionIn(locale)).toBe("old");
        }
        const editor = await documentRequests(t, caller);
        const answer = await editor.save(path, "fr", {
          slides: { card: { caption: "new" } },
        });
        const caption = caller === EVERYWHERE ? "new" : "old";
        if (caller === FR_EDITOR) {
          // English shows the change, and English's rule refuses it.
          expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        } else {
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        }
        for (const locale of ["en", "fr", "de"]) {
          expect(await captionIn(locale)).toBe(caption);
        }
      }
    );
  }
);
