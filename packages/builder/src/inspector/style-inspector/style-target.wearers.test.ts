import type { BlockDocument, NamedClass } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { styleWearers, wearerTypes } from "./style-target";

/*
 * Who wears a shared style on a page: one reading, from which the blocks an
 * edit reaches and the block types it is judged by are both taken.
 */

const card: NamedClass = {
  id: "card",
  slug: "card",
  orderIndex: 0,
  styles: {},
};

const page = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    { id: "a", type: "core/button", version: 1, props: {}, classes: ["card"] },
    { id: "b", type: "core/button", version: 1, props: {}, classes: ["card"] },
    { id: "c", type: "core/box", version: 1, props: {}, classes: ["card"] },
    { id: "d", type: "core/box", version: 1, props: {} },
  ],
} as unknown as BlockDocument;

describe("the blocks wearing a shared style", () => {
  it("are read once: every wearer's id, and each type once, in page order", () => {
    const wearers = styleWearers(page, [card], card.id);
    expect([...wearers.ids]).toEqual(["a", "b", "c"]);
    expect(wearers.types).toEqual(["core/button", "core/box"]);
  });

  it("give the types a style is judged by from the same reading", () => {
    expect(wearerTypes(page, [card], card.id)).toEqual(
      styleWearers(page, [card], card.id).types
    );
  });
});
