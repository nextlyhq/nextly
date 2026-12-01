/**
 * The canvas sheet greys and tags a Collection list's sample items, and a
 * new site's empty starter Menu's sample links, by the attribute each block
 * writes on them: found by drawing the block itself, so the spellings cannot
 * drift apart unseen.
 */
import {
  createBlockResolver,
  createStandaloneContext,
  PageRenderer,
} from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CANVAS_FRAME_SHEET } from "./canvas-frame-sheet";

describe("a list's sample items on the canvas", () => {
  it("are greyed and tagged by the attribute the block writes", async () => {
    const stream = await renderToReadableStream(
      <PageRenderer
        document={{
          formatVersion: 1,
          kind: "page",
          nodes: [
            {
              id: "list",
              type: "core/collection-loop",
              version: 1,
              props: { collection: "posts" },
              // An item to draw: a list whose item has no blocks draws no
              // samples, and shows as an empty container instead.
              slots: {
                children: [
                  {
                    id: "title",
                    type: "core/heading",
                    version: 1,
                    props: { text: "", level: "h3" },
                  },
                ],
              },
            },
          ],
        }}
        blocks={createBlockResolver(coreBlocks)}
        siteStyles={false}
        context={createStandaloneContext({
          data: { find: () => Promise.resolve({ items: [], total: 0 }) },
          diagnostics: true,
        })}
      />
    );
    await stream.allReady;
    const html = await new Response(stream).text();
    const written = /\s(data-nx-list-[a-z-]+)=""/.exec(html)?.[1];
    // CONTROL: the block drew its samples at all.
    expect(written).toBeDefined();
    expect(CANVAS_FRAME_SHEET).toContain(`[${String(written)}]::before`);
    expect(CANVAS_FRAME_SHEET).toContain('content: "Sample"');
  });

  it("grey and tag a new site's empty starter Menu's sample links by the same rule, once", async () => {
    const stream = await renderToReadableStream(
      <PageRenderer
        document={{
          formatVersion: 1,
          kind: "page",
          nodes: [
            {
              id: "menu",
              type: "core/menu",
              version: 1,
              props: { samplesWhenEmpty: true },
            },
          ],
        }}
        blocks={createBlockResolver(coreBlocks)}
        siteStyles={false}
        // As the editor's canvas draws: notes on, and marked as the canvas.
        context={createStandaloneContext({ diagnostics: true, canvas: true })}
      />
    );
    await stream.allReady;
    const html = await new Response(stream).text();
    const written = [...html.matchAll(/\s(data-nx-list-[a-z-]+)=""/g)].map(
      match => match[1]
    );
    // CONTROL: the Menu drew its samples at all, tagged once.
    expect(written).toEqual(["data-nx-list-sample"]);
    expect(CANVAS_FRAME_SHEET).toContain(`[${String(written[0])}]::before`);
  });
});
