/**
 * What an undo that can't put a removed size back says names the list it
 * goes back on as the screen size editor does: "screen sizes" for a screen
 * size, "container widths" for a container width.
 */
import { MAX_BREAKPOINTS_PER_AXIS } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { setWithRemoved } from "./site-breakpoint-undo";

/** A full list of `axis`, and one more removed from it. */
function full(axis: "viewport" | "container") {
  const kept = Array.from({ length: MAX_BREAKPOINTS_PER_AXIS }, (_, at) => ({
    id: `${axis}-${String(at)}`,
    label: `Size ${String(at)}`,
    maxWidth: 2000 - at * 100,
  }));
  const removed = { id: `${axis}-gone`, label: "Gone", maxWidth: 150 };
  const other = axis === "viewport" ? "container" : "viewport";
  return {
    now: { [axis]: kept, [other]: [] } as never,
    before: { [axis]: [...kept, removed], [other]: [] } as never,
  };
}

function refusal(axis: "viewport" | "container"): unknown {
  const { now, before } = full(axis);
  try {
    setWithRemoved(now, before, new Set([`${axis}-gone`]));
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("an undo with no room to put a size back", () => {
  it("names container widths as container widths", () => {
    expect(refusal("container")).toMatchObject({
      publicMessage: `There's no room to put “Gone” back: the site already has ${String(MAX_BREAKPOINTS_PER_AXIS)} container widths. Remove one first.`,
    });
  });

  it("names screen sizes as screen sizes", () => {
    expect(refusal("viewport")).toMatchObject({
      publicMessage: `There's no room to put “Gone” back: the site already has ${String(MAX_BREAKPOINTS_PER_AXIS)} screen sizes. Remove one first.`,
    });
  });
});
