/**
 * Nothing a core block supports becomes unreachable because its family keeps
 * a row out of view: every catalog property that has an effect on the block
 * is drawn up front, waits behind its group's own button, or is offered by
 * "Add CSS property", and "Find a setting" finds every one.
 *
 * Read for each block as the canvas draws it, where a line is known to be one
 * and its rows are folded, which is where the risk is.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  registerBlocks,
  stylePropertiesForSupports,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";

import { placementOf } from "./inspector/inspector-sections";
import { styleEntries } from "./inspector/settings-entries";
import {
  addableRows,
  arrangeCssProperties,
} from "./inspector/style-inspector/css-properties";
import { inspectStyle } from "./inspector/style-inspector/style-inspector";

beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));
afterEach(() => clearBlocks());

/** The element each block draws where it isn't a box, as the canvas reads it. */
const DRAWN: Readonly<Record<string, string>> = {
  "core/image": "img",
  "core/embed": "iframe",
  "core/divider": "hr",
};

/** A newly added block, read as the canvas reads it. */
function inspected(block: (typeof coreBlocks)[number]) {
  const document: BlockDocument = {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      { id: "a", type: block.name, version: block.version, props: {} },
    ] as BlockNode[],
  };
  const tag = DRAWN[block.name] ?? "div";
  const media = tag === "img" || tag === "iframe";
  const inspection = inspectStyle(document, "a", {
    media,
    cascade: {
      trace: [],
      subject: { nodeId: "a", tag },
    },
  });
  if (inspection === null) throw new Error(`${block.name} has no Style tab`);
  return inspection;
}

describe("every setting a core block supports", () => {
  it.each(coreBlocks.map(block => [block.name, block] as const))(
    "%s: is drawn, behind its group's button, or added, and found",
    (_name, block) => {
      const { sections } = inspected(block);
      const arranged = arrangeCssProperties(sections, {
        blockType: block.name,
      });
      const upFront = new Set(
        arranged.sections.flatMap(section =>
          section.properties.map(each => each.property)
        )
      );
      const addable = new Set(
        addableRows(arranged.extras, new Set()).map(each => each.id)
      );
      const found = new Set(styleEntries(sections, null).map(each => each.id));
      const every = sections.flatMap(section => section.properties);
      const supported = stylePropertiesForSupports(block.supports).filter(
        entry =>
          // Chosen in the Content tab (an Accordion's icon), never here.
          placementOf(entry.property, entry.group).tier !== "content"
      );
      expect(supported.length).toBeGreaterThan(0);
      for (const { property } of supported) {
        const row = every.find(each => each.property === property);
        expect(
          row,
          `${block.name} ${property} is in its Style tab`
        ).toBeDefined();
        // Where the engine says it has no effect here (a Row's rows outside a
        // Row), it is offered where it does, as before.
        if (row?.applies !== true) continue;
        expect(
          upFront.has(property) || addable.has(property),
          `${block.name} ${property} is drawn or offered by Add CSS property`
        ).toBe(true);
        expect(found.has(property), `${block.name} ${property} is found`).toBe(
          true
        );
      }
    }
  );

  it("holds the rows the families fold, so the check above reaches them", () => {
    // The positive control: each folded row is in the list it is checked in,
    // offered to add rather than drawn.
    const of = (name: string) => coreBlocks.find(each => each.name === name)!;
    const extrasOf = (name: string) =>
      addableRows(
        arrangeCssProperties(inspected(of(name)).sections, { blockType: name })
          .extras,
        new Set()
      ).map(each => each.id);
    expect(extrasOf("core/divider")).toContain("borderRadius");
    expect(extrasOf("core/spacer")).toContain("padding");
  });
});
