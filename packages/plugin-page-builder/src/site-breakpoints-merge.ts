/**
 * Changes to the site's screen sizes merged onto the list as it is now.
 *
 * Settings saves the list whole, made from the list it showed. When someone
 * else has saved since, the whole list would undo their change, so what its
 * author changed is found against the list they began from, and made on the
 * one stored now: size by size, and a size's name and width each on their own.
 *
 * Unlike the site's other styles (`site-style-merge`), a change both made to
 * the same thing keeps neither: a screen size decides which styles of every
 * page apply where, so whose width stands is for a person to say.
 *
 * @module site-breakpoints-merge
 */
import {
  authoredBreakpoints,
  type BreakpointDef,
  type BreakpointSet,
} from "@nextlyhq/blocks-engine";

import { mergedValue } from "./site-style-merge";
import { sameStoredValue } from "./stored-json";

/** The axes a size is on: the screen's width, or a container's. */
const AXES = ["viewport", "container"] as const;

/** A size and the axis it is on, which is part of what it is. */
interface PlacedSize {
  readonly axis: (typeof AXES)[number];
  readonly def: BreakpointDef;
}

/** The merged list, or the names of the sizes both sides changed. */
export type BreakpointsMerge =
  | { readonly set: BreakpointSet }
  | { readonly clashes: readonly string[] };

/** A list's sizes by id, which is unique across both axes. */
function sizesById(set: BreakpointSet): Map<string, PlacedSize> {
  return new Map(
    AXES.flatMap(axis => set[axis].map(def => [def.id, { axis, def }] as const))
  );
}

/**
 * One size merged: what only one side changed, its name or its width, takes
 * that side's. `clash` where both changed the same thing differently, or one
 * removed a size the other changed. `undefined` is a size not in the list.
 */
function mergedSize(
  base: PlacedSize | undefined,
  mine: PlacedSize | undefined,
  theirs: PlacedSize | undefined
): PlacedSize | undefined | "clash" {
  if (sameStoredValue(mine, base)) return theirs;
  if (sameStoredValue(theirs, base) || sameStoredValue(mine, theirs)) {
    return mine;
  }
  // Removed by one and changed by the other, or added by both.
  if (base === undefined || mine === undefined || theirs === undefined) {
    return "clash";
  }
  let clashed = false;
  const merged = mergedValue(base, mine, theirs, {
    prefer: "mine",
    keepUnchanged: true,
    conflict: () => {
      clashed = true;
    },
  });
  return clashed ? "clash" : (merged as PlacedSize);
}

/**
 * `mine`, made from `base`, on the list as it is now (`theirs`): its sizes in
 * their order, then those only theirs holds. Each is read without the
 * built-in base row, which no author adds or removes.
 */
export function mergeBreakpoints(
  base: BreakpointSet,
  mine: BreakpointSet,
  theirs: BreakpointSet
): BreakpointsMerge {
  const [from, own, now] = [base, mine, theirs].map(set =>
    sizesById(authoredBreakpoints(set))
  );
  const clashes: string[] = [];
  const kept: PlacedSize[] = [];
  for (const id of new Set([...own.keys(), ...now.keys()])) {
    const merged = mergedSize(from.get(id), own.get(id), now.get(id));
    if (merged === "clash") {
      const named = now.get(id) ?? own.get(id);
      clashes.push(named?.def.label ?? id);
    } else if (merged !== undefined) {
      kept.push(merged);
    }
  }
  if (clashes.length > 0) return { clashes };
  const on = (axis: PlacedSize["axis"]): BreakpointDef[] =>
    kept.filter(size => size.axis === axis).map(size => size.def);
  return { set: { viewport: on("viewport"), container: on("container") } };
}
