/**
 * A page action that publishes, asked as a dry run, is made in the language
 * the page is written in, as the publish it previews is: where the blocks
 * field may not be changed in German, the German dry run answers the page as
 * the German publish leaves it, rather than as a write in the default
 * language would.
 *
 * @module __tests__/page-action-publish-dry-run-language.integration.test
 */
// Set before the harness boots: the routes verify the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { BlockNode } from "@nextlyhq/blocks-engine";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import { PATTERNS_SLUG } from "../collections/patterns";
import type {
  PageActionRequest,
  PageActionResult,
} from "../composition-actions-contract";
import { BLOCKS_TYPE } from "../fields/blocksField";
import { pageBuilder } from "../plugin";

import { created, holding, person, post, unique } from "./transfer-harness";

import { PAGE_EDITOR_PERMISSIONS } from "./page-editor-permissions";

/** Translated stories whose blocks field may not be changed in German. */
const STORIES = "stories";

/** May edit and publish stories, and read the patterns it places. */
const PUBLISHER = [
  "read-stories",
  "update-stories",
  ...PAGE_EDITOR_PERMISSIONS,
  "publish-stories",
  "read-patterns",
];

function heading(id: string, text: string): BlockNode {
  return { id, type: "core/heading", version: 1, props: { text, level: "h2" } };
}

function content(nodes: BlockNode[]) {
  return { formatVersion: 1, kind: "page", nodes };
}

describe.each(getConfiguredTestDialects())(
  "a page action's publish dry run, in a language (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    async function boot() {
      current = await createTestNextly({
        dialect,
        plugins: [pageBuilder()],
        collections: [
          {
            slug: STORIES,
            status: true,
            localized: true,
            fields: [
              { name: "title", type: "text", localized: true },
              {
                name: "content",
                type: BLOCKS_TYPE,
                localized: true,
                access: {
                  update: ({ locale }: { locale?: string }) => locale !== "de",
                },
              },
            ],
          } as never,
        ],
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        seedPublic: true,
      });
      const t = current;
      await person(t, "owner");
      const story = await created(t, STORIES, {
        title: "Hello",
        content: content([heading("lead", "Lead")]),
        status: "published",
      });
      await t.nextly.update({
        collection: STORIES,
        id: story,
        locale: "de",
        data: {
          title: "Hallo",
          content: content([heading("lead", "Auftakt")]),
          _overwrite: true,
        },
        overrideAccess: true,
      } as never);
      const pattern = await created(t, PATTERNS_SLUG, {
        title: "Hero",
        slug: unique("hero"),
        granularity: "section",
        status: "published",
        content: {
          formatVersion: 1,
          kind: "pattern",
          nodes: [heading("h", "From the pattern")],
        },
      });
      const { cookie } = await holding(t, PUBLISHER);
      return { story, pattern, cookie };
    }

    const act = (cookie: string, body: PageActionRequest) =>
      post(cookie, ["pages", "actions"], body);

    it("answers the German publish as the German publish leaves the page", async () => {
      const { story, pattern, cookie } = await boot();
      const request: PageActionRequest = {
        page: { collection: STORIES, id: story, locale: "de" },
        action: { kind: "insert-pattern", patternId: pattern },
        publish: true,
      };

      const dry = await act(cookie, { ...request, dryRun: true });
      expect(dry.status, JSON.stringify(dry.body)).toBe(200);
      const preview = dry.body.item as PageActionResult;

      const made = await act(cookie, request);
      expect(made.status, JSON.stringify(made.body)).toBe(200);
      const applied = made.body.item as PageActionResult;
      // The control: in German the blocks field keeps what it held.
      expect(applied.document?.nodes.map(node => node.props.text)).toEqual([
        "Auftakt",
      ]);
      // And the dry run said so before it.
      expect(preview.document?.nodes.map(node => node.props.text)).toEqual([
        "Auftakt",
      ]);
    }, 120_000);

    it("answers the English publish as the publish then stores it", async () => {
      const { story, pattern, cookie } = await boot();
      const request: PageActionRequest = {
        page: { collection: STORIES, id: story, locale: "en" },
        action: { kind: "insert-pattern", patternId: pattern },
        publish: true,
      };

      const dry = await act(cookie, { ...request, dryRun: true });
      expect(dry.status, JSON.stringify(dry.body)).toBe(200);
      const preview = dry.body.item as PageActionResult;
      expect(preview.refusals).toEqual([]);

      const made = await act(cookie, request);
      expect(made.status, JSON.stringify(made.body)).toBe(200);
      const applied = made.body.item as PageActionResult;
      expect(preview.document?.nodes.map(node => node.props.text)).toEqual([
        "Lead",
        "From the pattern",
      ]);
      // Ids are minted per plan, so the two are compared by what they show.
      expect(
        preview.document?.nodes.map(node => [node.type, node.props.text])
      ).toEqual(
        applied.document?.nodes.map(node => [node.type, node.props.text])
      );
    }, 120_000);
  }
);
