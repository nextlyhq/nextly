/**
 * A person's changes to the screen sizes made on the list as it is now: what
 * each side changed is kept, and a size both changed is named.
 * The route's side, with the site stored, is
 * `__tests__/screen-sizes-two-editors.integration.test.ts`.
 */
import {
  MAX_BREAKPOINTS_PER_AXIS,
  type BreakpointDef,
  type BreakpointSet,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import {
  mergeBreakpoints,
  unsaidChangeRefusal,
} from "./site-breakpoints-merge";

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

  it("are refused where one renames a size and the other changes its width", () => {
    const mine = set([size("tablet", 900, "iPad"), mobile]);
    const theirs = set([size("tablet", 1000), mobile]);
    expect(mergeBreakpoints(base, mine, theirs)).toEqual({
      refused:
        'Someone else changed "tablet" while you were editing, so nothing was saved. Reload to see their change, then make yours again.',
    });
  });

  it("know a size by its id, never its name or its place", () => {
    // Theirs is another size under the name mine had; mine moved and renamed.
    const mine = set([mobile, size("tablet", 900, "iPad")]);
    const theirs = set([size("slate", 1200, "tablet"), tablet, mobile]);
    expect(mergeBreakpoints(base, mine, theirs)).toEqual({
      set: set([
        mobile,
        size("tablet", 900, "iPad"),
        size("slate", 1200, "tablet"),
      ]),
    });
  });

  it("are refused where one removes a size the other changed, whoever saves last", () => {
    const without = set([tablet]);
    const changed = set([tablet, size("mobile", 500, "Phone")]);
    const named = (name: string) => ({
      refused: expect.stringContaining(`"${name}"`) as string,
    });
    expect(mergeBreakpoints(base, without, changed)).toEqual(named("Phone"));
    expect(mergeBreakpoints(base, changed, without)).toEqual(named("Phone"));
  });

  it("are refused where a size of each has one width, or one name, though each list alone is fine", () => {
    const wide = set([size("wide", 1400, "Wide"), tablet, mobile]);
    expect(
      mergeBreakpoints(
        base,
        wide,
        set([size("large", 1400, "Large"), tablet, mobile])
      )
    ).toEqual({
      refused:
        'Someone else gave "Large" the same width as your "Wide" while you were editing, so nothing was saved. Reload to see their change, then make yours again.',
    });
    expect(
      mergeBreakpoints(
        base,
        wide,
        set([size("other", 1600, "wide "), tablet, mobile])
      )
    ).toEqual({
      refused: expect.stringContaining("named another size") as string,
    });
    // On the two axes they are two sizes, with nothing in common.
    const card = set([tablet, mobile], [size("card", 1400, "Wide")]);
    expect(mergeBreakpoints(base, wide, card)).toHaveProperty("set");
  });

  it("can still be saved where the stored list already holds such a pair", () => {
    const pair = set([tablet, size("twin", 900, "Twin")]);
    const mine = set([tablet, size("twin", 900, "Twin"), mobile]);
    expect(mergeBreakpoints(pair, mine, pair)).toEqual({ set: mine });
  });

  it("are refused where both add and there is no room for both", () => {
    // Desktop counts as one, and is in no author's list.
    const full = Array.from({ length: MAX_BREAKPOINTS_PER_AXIS - 2 }, (_, i) =>
      size(`s${String(i)}`, 100 + i)
    );
    const opened = set(full);
    const mine = set([...full, size("mine", 2000)]);
    const theirs = set([...full, size("theirs", 3000)]);
    expect(mergeBreakpoints(opened, mine, opened)).toEqual({ set: mine });
    expect(mergeBreakpoints(opened, mine, theirs)).toEqual({
      refused: `A site can have at most ${String(MAX_BREAKPOINTS_PER_AXIS)} screen sizes, and someone else added one while you were editing, so nothing was saved. Reload to see their change, then make yours again.`,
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
      refused: expect.stringContaining(
        'changed "Slate", "Large", "Phone" while'
      ) as string,
    });
  });

  it("take no side for the built-in base row, which is in no author's list", () => {
    const row = { id: "base", label: "Desktop" };
    expect(
      mergeBreakpoints(base, base, set([row, tablet, size("mobile", 500)]))
    ).toEqual({ set: set([tablet, size("mobile", 500)]) });
  });
});

describe("a list sent without the one it was made from", () => {
  it("may add sizes, and may be the stored list", () => {
    expect(unsaidChangeRefusal(base, base)).toBeUndefined();
    const more = set([size("large", 1400), tablet, mobile]);
    expect(unsaidChangeRefusal(more, base)).toBeUndefined();
  });

  it("is refused where it leaves out or changes a stored size, naming each", () => {
    const row = { id: "base", label: "Desktop" };
    const stored = set([row, tablet, mobile, size("large", 1400)]);
    expect(
      unsaidChangeRefusal(set([size("tablet", 800), mobile]), stored)
    ).toBe(
      'Saving this list would remove or change "tablet", "large", which may have been changed since it was opened, so nothing was saved. Reload and make your change again.'
    );
  });
});
