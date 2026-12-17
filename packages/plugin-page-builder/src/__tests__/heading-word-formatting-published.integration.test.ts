/**
 * A heading with formatted words on a published page, on every configured
 * dialect: a page saved with a heading whose words are bold, italic and
 * linked is rendered by the real route helper, and reaches the page as ONE
 * heading at its level with the formatting inside it. A heading saved as
 * plain text, as every heading was before, is drawn as its words and line
 * break, exactly as before, beside it.
 *
 * @module __tests__/heading-word-formatting-published.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { TEXT_FORMAT } from "@nextlyhq/blocks-engine";
import { createBlockResolver } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { createPublicBlocksPage } from "@nextlyhq/blocks-react/next";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { pageBuilder } from "../plugin";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** "Ready to take your Business Growth to the next level?", accented. */
const ACCENTED = {
  root: {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          { type: "text", text: "Ready to take your ", format: 0 },
          { type: "text", text: "Business", format: TEXT_FORMAT.BOLD },
          { type: "text", text: " ", format: 0 },
          { type: "text", text: "Growth", format: TEXT_FORMAT.ITALIC },
          { type: "text", text: " to the ", format: 0 },
          {
            type: "link",
            url: "https://example.com/next",
            children: [{ type: "text", text: "next level", format: 0 }],
          },
          { type: "text", text: "?", format: 0 },
        ],
      },
    ],
  },
};

const heading = (id: string, text: unknown, level: string) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text, level },
});

async function render(t: TestNextly, slug: string): Promise<string> {
  const route = createPublicBlocksPage({
    collections: ["pages"],
    field: "content",
    nextly: t.nextly as never,
    blocks: createBlockResolver(coreBlocks),
  });
  const element = (await route.ContentPage({
    params: { slug: [slug] },
  })) as ReactElement;
  const stream = await renderToReadableStream(element, {
    onError(error) {
      throw error;
    },
  });
  await stream.allReady;
  return new Response(stream).text();
}

describe.each(getConfiguredTestDialects())(
  "a heading with formatted words on a published page (%s)",
  (dialect: TestDialect) => {
    it("is one heading at its level with the formatting inside it, beside a plain one drawn as before", async () => {
      const t = await createTestNextly({
        dialect,
        plugins: [pageBuilder()],
        seedPublic: true,
      });
      current = t;
      await t.nextly.create({
        collection: "pages",
        data: {
          title: "Accent",
          slug: "accent",
          content: {
            formatVersion: 1,
            kind: "page",
            nodes: [
              heading("accented", ACCENTED, "h2"),
              heading("plain", "Plain words\nand a break", "h3"),
            ],
          },
          status: "published",
        },
        overrideAccess: true,
      });

      const html = await render(t, "accent");
      const drawn = html.match(/<h[1-6][^>]*>.*?<\/h[1-6]>/gs) ?? [];
      expect(drawn).toHaveLength(2);
      // The saved value came back whole: the formatting is inside the one h2.
      expect(drawn[0]).toMatch(
        /^<h2[^>]*>Ready to take your <strong>Business<\/strong> <em>Growth<\/em> to the <a href="https:\/\/example\.com\/next">next level<\/a>\?<\/h2>$/
      );
      // A plain heading: its words and its line break, nothing more.
      expect(drawn[1]).toMatch(/^<h3[^>]*>Plain words<br\/>and a break<\/h3>$/);
    });
  }
);
