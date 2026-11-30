/**
 * A heading with a link of its own refused inside a linked container: a kind
 * the content model carries, and the sentence the editor and the server say.
 */
import { describe, expect, it } from "vitest";

import { CONTENT_KINDS, resolveContentModel } from "./content-model";
import type { PlacementRefused } from "./placement";
import {
  placementRefusalMessage,
  placementRefusalWording,
} from "./placement-wording";

const labelOf = (type: string) =>
  ({ "core/card": "Card", "core/box": "Box", "core/heading": "Heading" })[
    type
  ] ?? type;

const refusedBy = (type: string): PlacementRefused => ({
  allowed: false,
  reason: "content-model",
  blockType: "core/heading",
  kind: "linked-heading",
  refusedBy: { kind: "linked-heading", type, id: "c" },
});

describe("the linked-heading kind", () => {
  it("is a kind a block may be and refuse beneath it", () => {
    expect(CONTENT_KINDS).toContain("linked-heading");
    expect(
      resolveContentModel(
        () => ({
          is: ["flow", "interactive", "linked-heading"],
        }),
        {}
      ).is
    ).toEqual(["flow", "interactive", "linked-heading"]);
    expect(
      resolveContentModel(
        () => ({ is: ["flow"], accepts: { without: ["linked-heading"] } }),
        {}
      ).without
    ).toEqual(["linked-heading"]);
  });

  it("is said in the decided words, naming the linked block in lower case", () => {
    expect(placementRefusalWording(refusedBy("core/card"), { labelOf })).toEqual(
      {
        headline: "A linked heading can't sit in a linked card.",
        remedy: null,
      }
    );
    expect(
      placementRefusalMessage(refusedBy("core/box"), {
        labelOf,
        movingType: "core/box",
      })
    ).toBe("A linked heading can't sit in a linked box.");
  });
});
