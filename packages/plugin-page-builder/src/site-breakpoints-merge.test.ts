/**
 * A person's changes to the screen sizes made on the list as it is now: what
 * each side changed is kept, and a change both made to one thing is named.
 * The route's side, with the site stored, is
 * `__tests__/screen-sizes-two-editors.integration.test.ts`.
 */
import type { BreakpointDef, BreakpointSet } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { mergeBreakpoints } from "./site-breakpoints-merge";

const size = (id: string, maxWidth: number, label = id): BreakpointDef => ({
  id,
  label,
  maxWidth,
});
const set = (
  viewport: BreakpointDef[],
  container: BreakpointDef[] = []
): BreakpointSet => ({ viewport, container });

const tablet = size("tablet", 900);
const mobile = size("mobile", 600);
const base = set([tablet, mobile]);

describe("screen sizes merged onto the list as it is now", () => {
  it("are the author's own where nobody else changed the list, in their order", () => {
    const mine = set([mobile, size("large", 1400), tablet]);
    expect(mergeBreakpoints(base, mine, base)).toEqual({ set: mine });
  });

  it("keep what each side added, removed and changed", () => {
    const mine = set([size("tablet", 900, "iPad"), size("large", 1400)]);
    const theirs = set([tablet, mobile, size("wide", 1600)]);
    expect(mergeBreakpoints(base, mine, theirs)).toEqual({
      set: set([
        size("tablet", 900, "iPad"),
        size("large", 1400),
        size("wide", 1600),
      ]),
    });
  });

  it("keep a size's name from one side and its width from the other", () => {
    const mine = set([size("tablet", 900, "iPad"), mobile]);
    const theirs = set([size("tablet", 1000), mobile]);
    expect(mergeBreakpoints(base, mine, theirs)).toEqual({
      set: set([size("tablet", 1000, "iPad"), mobile]),
    });
  });

  it("keep the container sizes on their own axis", () => {
    const card = size("card", 400);
    const mine = set([tablet, mobile], [card]);
    const theirs = set([tablet], [size("panel", 700)]);
    expect(mergeBreakpoints(base, mine, theirs)).toEqual({
      set: set([tablet], [card, size("panel", 700)]),
    });
  });

  it("name every size both changed, by the name it has now, and merge none", () => {
    const mine = set([size("tablet", 800), size("large", 1400, "Large")]);
    const theirs = set([
      size("tablet", 1000, "Slate"),
      size("mobile", 500, "Phone"),
      size("large", 1600, "Large"),
    ]);
    expect(mergeBreakpoints(base, mine, theirs)).toEqual({
      clashes: ["Slate", "Large", "Phone"],
    });
  });

  it("take no side for the built-in base row, which is in no author's list", () => {
    const row = { id: "base", label: "Desktop" };
    expect(
      mergeBreakpoints(base, base, set([row, tablet, size("mobile", 500)]))
    ).toEqual({ set: set([tablet, size("mobile", 500)]) });
  });
});
