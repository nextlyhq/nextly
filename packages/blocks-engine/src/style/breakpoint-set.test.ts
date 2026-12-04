/**
 * What a stored breakpoint set means, as opposed to what it literally contains.
 *
 * Both questions here are answered identically by every surface that reads a
 * site's breakpoints, and neither is answered by the type. A surface getting one
 * wrong does not fail — it shows a plausible list that disagrees with the one
 * beside it, which is why these live in the engine rather than in whichever
 * package happened to ask first.
 *
 * @module breakpoint-set.test
 */
import { describe, expect, it } from "vitest";

import type { BreakpointSet } from "../document";

import {
  authoredBreakpoints,
  breakpointsOrBuiltIn,
  BUILT_IN_BREAKPOINTS,
  inCascadeOrder,
} from "./breakpoint-set";

describe("the authored set", () => {
  it("strips a stored base row from both axes", () => {
    /*
     * A stored set CAN carry a `base` row and the plugin's README documents a
     * host config that does, while the compiler claims that id before reading
     * any stored definition. Three surfaces ask "what has this site defined" —
     * the dialog's draft, the trigger's count, and the host deciding whether
     * config defaults exist — and each one that answered differently produced
     * its own defect.
     */
    const stripped = authoredBreakpoints({
      viewport: [
        { id: "base", label: "Base" },
        { id: "tablet", label: "Tablet", maxWidth: 991 },
      ],
      container: [{ id: "base", label: "Base" }],
    } as unknown as BreakpointSet);

    expect(stripped.viewport.map(def => def.id)).toEqual(["tablet"]);
    expect(stripped.container).toEqual([]);
  });

  it("answers for an absent set rather than throwing", () => {
    // The host's config states no breakpoints at all far more often than it
    // states some, and that caller reads the field optionally.
    expect(authoredBreakpoints(undefined)).toEqual({
      viewport: [],
      container: [],
    });
  });
});

describe("cascade order", () => {
  it("puts an unbounded definition first, then widest to narrowest", () => {
    const ordered = inCascadeOrder([
      { id: "narrow", label: "Narrow", maxWidth: 400 },
      { id: "unbounded", label: "Unbounded" },
      { id: "wide", label: "Wide", maxWidth: 900 },
    ]);

    expect(ordered.map(d => d.id)).toEqual(["unbounded", "wide", "narrow"]);
  });

  it("does not mutate the array it was given", () => {
    const defs = [
      { id: "a", label: "A", maxWidth: 100 },
      { id: "b", label: "B", maxWidth: 900 },
    ];
    inCascadeOrder(defs);

    expect(defs.map(d => d.id)).toEqual(["a", "b"]);
  });
});

describe("the built-in screen sizes", () => {
  it("are Tablet at 1024 and Mobile at 640, with no container sizes", () => {
    expect(BUILT_IN_BREAKPOINTS).toEqual({
      viewport: [
        { id: "tablet", label: "Tablet", maxWidth: 1024 },
        { id: "mobile", label: "Mobile", maxWidth: 640 },
      ],
      container: [],
    });
  });

  it("stand in only where a site states none, as the one shared object", () => {
    // Identity, not equality: every surface answering for a site with none
    // must be handed the same set, never a second spelling of it.
    expect(breakpointsOrBuiltIn(undefined)).toBe(BUILT_IN_BREAKPOINTS);
  });

  it("never replace or merge into a set a site states", () => {
    const own: BreakpointSet = {
      viewport: [{ id: "phone", label: "Phone", maxWidth: 480 }],
      container: [],
    };
    expect(breakpointsOrBuiltIn(own)).toBe(own);
    // Stating an empty set is still the site's own answer.
    const none: BreakpointSet = { viewport: [], container: [] };
    expect(breakpointsOrBuiltIn(none)).toBe(none);
    // A renderer's stated `null` is its "none" too, and is kept.
    expect(breakpointsOrBuiltIn(null)).toBeNull();
  });

  it("cannot be changed by a caller holding them", () => {
    expect(Object.isFrozen(BUILT_IN_BREAKPOINTS)).toBe(true);
    expect(Object.isFrozen(BUILT_IN_BREAKPOINTS.viewport)).toBe(true);
    expect(Object.isFrozen(BUILT_IN_BREAKPOINTS.viewport[0])).toBe(true);
    expect(Object.isFrozen(BUILT_IN_BREAKPOINTS.container)).toBe(true);
  });

  it("are reachable from the package entry", async () => {
    const entry = await import("../index");
    expect(BUILT_IN_BREAKPOINTS).toBeDefined();
    expect(entry.BUILT_IN_BREAKPOINTS).toBe(BUILT_IN_BREAKPOINTS);
    expect(entry.breakpointsOrBuiltIn).toBe(breakpointsOrBuiltIn);
  });
});
