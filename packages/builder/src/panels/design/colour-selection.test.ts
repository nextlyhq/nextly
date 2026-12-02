import { describe, expect, it } from "vitest";

import {
  NO_COLOURS,
  extended,
  inOrder,
  pruned,
  ranged,
  showsBar,
  startedAt,
  toggled,
  type ColourSelection,
} from "./colour-selection";

const LISTED = ["a", "b", "c", "d", "e", "f"];

function chosen(selection: ColourSelection): string[] {
  return inOrder(selection, LISTED);
}

describe("colour selection", () => {
  it("Shift-click chooses the range from the colour last clicked, both ends included", () => {
    const range = ranged(startedAt("b"), "e", LISTED);
    expect(chosen(range)).toEqual(["b", "c", "d", "e"]);
    expect(range.anchor).toBe("b");
  });

  it("a range runs upward as well, and a second Shift-click redraws it from the same start", () => {
    const up = ranged(startedAt("e"), "b", LISTED);
    expect(chosen(up)).toEqual(["b", "c", "d", "e"]);
    expect(chosen(ranged(up, "f", LISTED))).toEqual(["e", "f"]);
  });

  it("Shift-click with nothing to start from chooses that colour alone", () => {
    const one = ranged(NO_COLOURS, "c", LISTED);
    expect(chosen(one)).toEqual(["c"]);
    expect(one.anchor).toBe("c");
  });

  it("a start the list no longer shows chooses the clicked colour alone", () => {
    expect(chosen(ranged(startedAt("gone"), "d", LISTED))).toEqual(["d"]);
  });

  it("Cmd- or Ctrl-click adds one, and drops it when clicked again", () => {
    const two = toggled(toggled(NO_COLOURS, "a"), "d");
    expect(chosen(two)).toEqual(["a", "d"]);
    expect(chosen(toggled(two, "a"))).toEqual(["d"]);
  });

  it("a range after Cmd-click starts from the colour Cmd-clicked", () => {
    const from = toggled(toggled(NO_COLOURS, "a"), "c");
    expect(chosen(ranged(from, "e", LISTED))).toEqual(["c", "d", "e"]);
  });

  it("Shift+Down three times from a focused colour chooses four", () => {
    let state: ColourSelection = NO_COLOURS;
    let focus = "b";
    for (let i = 0; i < 3; i += 1) {
      ({ selection: state, focus } = extended(state, focus, 1, LISTED));
    }
    expect(chosen(state)).toEqual(["b", "c", "d", "e"]);
    expect(focus).toBe("e");
  });

  it("Shift+Up after Shift+Down shrinks the range back toward its start", () => {
    const down = extended(NO_COLOURS, "b", 1, LISTED);
    const twice = extended(down.selection, down.focus, 1, LISTED);
    const back = extended(twice.selection, twice.focus, -1, LISTED);
    expect(chosen(back.selection)).toEqual(["b", "c"]);
    expect(back.focus).toBe("c");
  });

  it("Shift+Up at the top of the list moves nothing", () => {
    const top = extended(NO_COLOURS, "a", -1, LISTED);
    expect(chosen(top.selection)).toEqual([]);
    expect(top.focus).toBe("a");
  });

  it("drops colours the site no longer has", () => {
    const three = ranged(startedAt("a"), "c", LISTED);
    const left = pruned(three, new Set(["b", "c", "d"]));
    expect(chosen(left)).toEqual(["b", "c"]);
    expect(left.anchor).toBeNull();
  });

  it("keeps the same selection when every colour is still there", () => {
    const three = ranged(startedAt("a"), "c", LISTED);
    expect(pruned(three, new Set(LISTED))).toBe(three);
  });

  it("shows the bar at two chosen and not at one", () => {
    expect(showsBar(toggled(NO_COLOURS, "a"))).toBe(false);
    expect(showsBar(toggled(toggled(NO_COLOURS, "a"), "b"))).toBe(true);
  });
});
