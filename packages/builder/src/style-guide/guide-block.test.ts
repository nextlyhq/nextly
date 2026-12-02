import { BASE_BREAKPOINT } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { typeSizeNode } from "./guide-block";
import { guideKit } from "./style-guide-kit";

/** A type size with its line height, and a line height with no size. */
const TOKENS = {
  tokens: [
    {
      name: "font-size.lead",
      label: "Lead",
      kind: "dimension",
      values: { light: "20px" },
    },
    {
      name: "line-height.lead",
      label: "Lead line",
      kind: "number",
      values: { light: "1.4" },
    },
    {
      name: "line-height.loose",
      label: "Loose",
      kind: "number",
      values: { light: "1.8" },
    },
  ],
};

function sampleValues(label: string) {
  const entry = guideKit(TOKENS as never, [], "light").typeSizes.find(
    each => each.label === label
  );
  if (entry === undefined) throw new Error(`no type entry ${label}`);
  return typeSizeNode(entry, "n", label).styles?.base?.[BASE_BREAKPOINT];
}

describe("a type size's sample", () => {
  it("sets the size, with its paired line height", () => {
    expect(sampleValues("Lead")).toEqual({
      fontSize: { $token: "font-size.lead" },
      lineHeight: { $token: "line-height.lead" },
    });
  });

  it("sets a line height listed on its own as the line height, not the size", () => {
    expect(sampleValues("Loose")).toEqual({
      lineHeight: { $token: "line-height.loose" },
    });
  });
});
