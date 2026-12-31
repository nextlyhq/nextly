/**
 * The blocks the page tools read of a stored page.
 *
 * What separates it from a plausible broken one: one that reads what it can't make out as an empty
 * page saves one block in the place of all of it.
 */
import { createBlockRegistry } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import type { Definition } from "../plugin-definition/state";

import { documentIn, emptyPage } from "./site";

describe("the blocks of a stored page", () => {
  const def = {
    blocks: createBlockRegistry(),
  } as unknown as Definition;
  const nodes = [{ id: "a", type: "acme/text", version: 1, props: {} }];
  const page = { formatVersion: 1, kind: "page", nodes };

  it("are read as they are, and none where nothing is stored", () => {
    expect(documentIn({ content: page }, def).nodes).toEqual(nodes);
    for (const row of [{}, { content: null }, { content: "" }]) {
      expect(documentIn(row, def), JSON.stringify(row)).toEqual(emptyPage());
    }
  });

  it("are refused where what is stored is no list of blocks, and never read as none", () => {
    for (const content of [
      { formatVersion: 1, kind: "page" },
      { ...page, nodes: { a: nodes[0] } },
      { ...page, nodes: [...nodes, null] },
      { ...page, nodes: ["words"] },
      { ...page, nodes: [{ ...nodes[0], id: undefined }] },
      { ...page, nodes: [{ ...nodes[0], props: null }] },
      { ...page, nodes: [{ ...nodes[0], slots: { children: "words" } }] },
      { ...page, nodes: [{ ...nodes[0], slots: { children: [null] } }] },
      { ...page, nodes: [{ ...nodes[0], slots: [] }] },
      [],
      "<p>Written before</p>",
      7,
    ]) {
      expect(
        () => documentIn({ content }, def),
        JSON.stringify(content)
      ).toThrow("can't be read as blocks");
    }
  });
});
