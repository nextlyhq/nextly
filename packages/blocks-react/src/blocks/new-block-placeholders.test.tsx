/**
 * A Text, Heading, List and Quote left as the Add panel places them, empty,
 * publish with no words: their placeholders are the editor's, drawn on its
 * canvas only, and never reach a published page.
 *
 * Each block's definition names its placeholder, so the test reads the words
 * from the definitions rather than restating them, and checks the published
 * markup holds none of them, nor any of the editor's marks they are drawn by.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type AnyBlockDefinition,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { createStandaloneContext } from "../context";
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";

import { coreBlocks } from "./index";

const definitions = coreBlocks as AnyBlockDefinition[];
const blocks = createBlockResolver(definitions);

const EMPTY_TEXT = {
  root: { type: "root", children: [{ type: "paragraph", children: [] }] },
};

/** The four as a new one is placed: no words, the List with one empty item. */
const PLACED_EMPTY: BlockNode[] = [
  { id: "t", type: "core/text", version: 2, props: { text: EMPTY_TEXT } },
  {
    id: "h",
    type: "core/heading",
    version: 1,
    props: { text: "", level: "h2" },
  },
  {
    id: "l",
    type: "core/list",
    version: 1,
    props: { kind: "unordered", items: [""] },
  },
  { id: "q", type: "core/quote", version: 2, props: { text: "" } },
];

/** Every placeholder the four name, read from their definitions. */
function placeholders(): string[] {
  return PLACED_EMPTY.flatMap(node => {
    const definition = definitions.find(each => each.name === node.type);
    return Object.values(definition?.props ?? {}).flatMap(schema =>
      typeof schema?.placeholder === "string" ? [schema.placeholder] : []
    );
  });
}

async function published(nodes: BlockNode[]): Promise<string> {
  const stream = await renderToReadableStream(
    <PageRenderer
      document={{ formatVersion: DOCUMENT_FORMAT_VERSION, kind: "page", nodes }}
      blocks={blocks}
      context={createStandaloneContext({})}
    />
  );
  return new Response(stream).text();
}

describe("new text blocks left empty", () => {
  it("name their placeholders", () => {
    // The control: without it, a block that named none would pass below.
    expect(placeholders()).toEqual([
      "Type text…",
      "Type a heading…",
      "List item",
      "Type a quote…",
      "Who said it",
    ]);
  });

  it("publish with none of their placeholders and none of the editor's marks", async () => {
    const html = await published(PLACED_EMPTY);

    // Drawn: the Text is on the page. A Heading, List or Quote with no words
    // draws nothing there at all (`./empty-words.test.tsx`).
    expect(html).toContain("nx-bt-core--text");
    expect(html).not.toContain("nx-bt-core--quote");
    for (const words of placeholders()) expect(html).not.toContain(words);
    expect(html).not.toContain("data-nx-");
    expect(html).not.toContain("aria-placeholder");
  });
});
