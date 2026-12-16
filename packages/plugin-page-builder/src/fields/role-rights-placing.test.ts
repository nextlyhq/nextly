/**
 * Placing any block the site offers, as the Add panel places it, under its own
 * name or any of its insert presets, asks only "Build with approved sections
 * and components", plus "Change words, images and links" where it starts with
 * words of its own: never layout, a custom value or code. A role that builds
 * pages from the site's blocks (structure and words) can place every one.
 */
import {
  createBlockRegistry,
  insertionPropSets,
  pageEditKinds,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { describe, expect, it } from "vitest";

describe("placing a block the site offers", () => {
  const registry = createBlockRegistry();
  registry.register(coreBlocks);

  it("asks no switch beyond building and words, for every core block and preset", () => {
    const beyond: string[] = [];
    let walked = 0;
    for (const definition of registry.all()) {
      walked += 1;
      for (const props of insertionPropSets(definition)) {
        const written: BlockDocument = {
          formatVersion: 1,
          kind: "page",
          nodes: [
            {
              id: "n",
              type: definition.name,
              version: definition.version,
              props,
            },
          ],
        };
        const kinds = pageEditKinds(written, [], { definitions: registry });
        for (const kind of kinds) {
          if (kind !== "structure" && kind !== "content") {
            beyond.push(`${definition.name}: ${kind}`);
          }
        }
      }
    }
    expect(beyond).toEqual([]);
    // The walk reached every core block.
    expect(walked).toBe(coreBlocks.length);
    // CONTROL: a block placed with words of the author's own asks for words.
    const typed = pageEditKinds(
      {
        formatVersion: 1,
        kind: "page",
        nodes: [
          { id: "t", type: "core/text", version: 1, props: { text: "Typed" } },
        ],
      },
      [],
      { definitions: registry }
    );
    expect([...typed].sort()).toEqual(["content", "structure"]);
  });
});
