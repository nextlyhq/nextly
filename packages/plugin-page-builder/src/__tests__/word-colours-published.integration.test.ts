/**
 * Words in one of the site's colours on a published page, on every configured
 * dialect: a page saved with such words is rendered by the real route helper
 * with the site style a host loads. Changing the colour in the site style
 * changes the words the next time the page is drawn, with nothing written to
 * the page.
 *
 * @module __tests__/word-colours-published.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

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
import { loadSiteStyle } from "../site-style-load";
import { SITE_STYLE_SLUG } from "../site-style-storage";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const WORDS = {
  root: {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          { type: "text", text: "Plain and ", format: 0 },
          {
            type: "text",
            text: "branded",
            format: 0,
            style: "color: site-color(color.words);",
          },
        ],
      },
    ],
  },
};

const BREAKPOINTS = {
  viewport: [{ id: "base", label: "Desktop" }],
  container: [],
};

/** Saves the site's one colour of its own, under a prefix of its own. */
async function paint(t: TestNextly, value: string): Promise<void> {
  await t.nextly.updateSingle({
    slug: SITE_STYLE_SLUG,
    data: {
      tokens: {
        prefix: "--acme-",
        tokens: [
          {
            name: "color.words",
            kind: "color",
            values: { light: value, dark: value },
          },
        ],
      },
      _overwrite: true,
    },
    overrideAccess: true,
  });
}

async function render(t: TestNextly, slug: string): Promise<string> {
  const route = createPublicBlocksPage({
    collections: ["pages"],
    field: "content",
    nextly: t.nextly as never,
    blocks: createBlockResolver(coreBlocks),
    styleContext: { breakpoints: BREAKPOINTS },
    siteStyles: {
      read: () =>
        loadSiteStyle({
          nextly: t.nextly,
          defaults: { breakpoints: BREAKPOINTS },
        }),
      singles: [SITE_STYLE_SLUG],
    },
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

/** The run holding the branded word, and the value its colour stands for. */
function branded(html: string): { run: string; colour: string | undefined } {
  const run = /<span style="color:var\((--[a-z0-9-]+)\)">branded<\/span>/.exec(
    html
  );
  const css = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
    .map(match => match[1])
    .join("\n");
  // The value the page's own CSS gives the very property the word reads: a
  // word reading one name and a sheet writing another finds none.
  const colour = new RegExp(`${run?.[1] ?? "none"}:\\s*(#[0-9a-f]{6})`).exec(
    css
  )?.[1];
  return { run: run?.[0] ?? "", colour };
}

describe.each(getConfiguredTestDialects())(
  "words in a site colour on a published page (%s)",
  (dialect: TestDialect) => {
    it("change with the colour, with nothing written to the page", async () => {
      const t = await createTestNextly({
        dialect,
        plugins: [pageBuilder()],
        seedPublic: true,
      });
      current = t;
      await paint(t, "#aa0011");
      await t.nextly.create({
        collection: "pages",
        data: {
          title: "Words",
          slug: "words",
          content: {
            formatVersion: 1,
            kind: "page",
            nodes: [
              {
                id: "words",
                type: "core/text",
                version: 2,
                props: { text: WORDS },
              },
            ],
          },
          status: "published",
        },
        overrideAccess: true,
      });

      const before = branded(await render(t, "words"));
      expect(before.run).toContain("--acme-color-words");
      expect(before.colour).toBe("#aa0011");

      await paint(t, "#00bb22");
      const after = branded(await render(t, "words"));
      expect(after.colour).toBe("#00bb22");
      // The page's own words did not change: only what the colour stands for.
      expect(after.run).toBe(before.run);
    });
  }
);
