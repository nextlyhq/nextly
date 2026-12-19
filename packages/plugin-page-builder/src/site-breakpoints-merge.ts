/**
 * Changes to the site's screen sizes merged onto the list as it is now.
 *
 * Settings saves the list whole, made from the list it showed. When someone
 * else has saved since, the whole list would undo their change, so what its
 * author changed is found against the list they began from, and made on the
 * one stored now, a size at a time, each known by its id.
 *
 * Unlike the site's other styles (`site-style-merge`), a size both changed
 * keeps neither's, whichever part of it each changed: a screen size decides
 * which styles of every page apply where, so whose stands is for a person to
 * say. A refusal names the sizes, in words for whoever is saving.
 *
 * @module site-breakpoints-merge
 */
import {
  authoredBreakpoints,
  MAX_BREAKPOINTS_PER_AXIS,
  type BreakpointDef,
  type BreakpointSet,
} from "@nextlyhq/blocks-engine";

import { sameStoredValue } from "./stored-json";

/** The axes a size is on: the screen's width, or a container's. */
const AXES = ["viewport", "container"] as const;
type Axis = (typeof AXES)[number];

/** A size and the axis it is on, which is part of what it is. */
interface PlacedSize {
  readonly axis: Axis;
  readonly def: BreakpointDef;
}

/** The merged list, or why it can't be made, as the person saving reads it. */
export type BreakpointsMerge =
  | { readonly set: BreakpointSet }
  | { readonly refused: string };

/** How each refusal ends: what to do about it. */
const RELOAD =
  "so nothing was saved. Reload to see their change, then make yours again.";

/** The sizes' names as a sentence lists them. */
function quoted(names: readonly string[]): string {
  return names.map(name => `"${name}"`).join(", ");
}

/** A list's sizes by id, which is unique across both axes. */
function sizesById(set: BreakpointSet): Map<string, PlacedSize> {
  return new Map(
    AXES.flatMap(axis => set[axis].map(def => [def.id, { axis, def }] as const))
  );
}

/** How many sizes an axis may store: the screen's base size counts as one. */
function roomOn(axis: Axis): number {
  return axis === "viewport"
    ? MAX_BREAKPOINTS_PER_AXIS - 1
    : MAX_BREAKPOINTS_PER_AXIS;
}

/** What two sizes of one axis may not share, and how a refusal says it. */
const APART: readonly {
  readonly same: (a: BreakpointDef, b: BreakpointDef) => boolean;
  readonly words: (mine: string, theirs: string) => string;
}[] = [
  {
    same: (a, b) => a.maxWidth === b.maxWidth,
    words: (mine, theirs) =>
      `Someone else gave "${theirs}" the same width as your "${mine}" while you were editing, ${RELOAD}`,
  },
  {
    same: (a, b) =>
      a.label.trim().toLowerCase() === b.label.trim().toLowerCase(),
    words: (mine, theirs) =>
      `Someone else named another size "${theirs}" while you were editing, as you did yours, ${RELOAD}`,
  },
];

/**
 * Why two changes each allowed on its own list make one that isn't: a size
 * of each with one width, where the compiler would keep only one of them, or
 * with one name, which nobody could tell apart. Only between what the author
 * changed and what someone else did, so a list already stored with such a
 * pair can still be saved from.
 */
function togetherRefused(
  changedByMe: readonly PlacedSize[],
  changedByThem: readonly PlacedSize[]
): string | undefined {
  for (const mine of changedByMe) {
    for (const theirs of changedByThem) {
      if (mine.axis !== theirs.axis || mine.def.id === theirs.def.id) continue;
      const shared = APART.find(({ same }) => same(mine.def, theirs.def));
      if (shared !== undefined) {
        return shared.words(mine.def.label, theirs.def.label);
      }
    }
  }
  return undefined;
}

/**
 * Why the merged list is too long, where each of the two it was made from
 * was shorter: both added to an axis without room for both.
 */
function tooLongTogether(
  merged: BreakpointSet,
  alone: readonly BreakpointSet[]
): string | undefined {
  const full = AXES.find(
    axis =>
      merged[axis].length > roomOn(axis) &&
      alone.every(set => set[axis].length < merged[axis].length)
  );
  if (full === undefined) return undefined;
  const sizes = full === "viewport" ? "screen sizes" : "container widths";
  return `A site can have at most ${MAX_BREAKPOINTS_PER_AXIS} ${sizes}, and someone else added one while you were editing, ${RELOAD}`;
}

/** One size of the merged list, and who changed it: one side, or nobody. */
interface MergedSize {
  /** The size as it is stored, or `undefined` where it is in no list. */
  readonly size: PlacedSize | undefined;
  readonly by: "me" | "them" | undefined;
}

/**
 * One size merged: whoever changed it has theirs kept, whole. `clash` where
 * both did and not alike, a removal being a change as any other.
 */
function mergedSize(
  was: PlacedSize | undefined,
  mine: PlacedSize | undefined,
  theirs: PlacedSize | undefined
): MergedSize | "clash" {
  if (sameStoredValue(mine, theirs)) return { size: mine, by: undefined };
  if (sameStoredValue(mine, was)) return { size: theirs, by: "them" };
  return sameStoredValue(theirs, was) ? { size: mine, by: "me" } : "clash";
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
  const lists = [base, mine, theirs].map(authoredBreakpoints);
  const [from, own, now] = lists.map(sizesById);
  const clashes: string[] = [];
  const kept: { readonly size: PlacedSize; readonly by: MergedSize["by"] }[] =
    [];
  for (const id of new Set([...own.keys(), ...now.keys()])) {
    const merged = mergedSize(from.get(id), own.get(id), now.get(id));
    if (merged === "clash") {
      clashes.push((now.get(id) ?? own.get(id))?.def.label ?? id);
    } else if (merged.size !== undefined) {
      kept.push({ size: merged.size, by: merged.by });
    }
  }
  if (clashes.length > 0) {
    return {
      refused: `Someone else changed ${quoted(clashes)} while you were editing, ${RELOAD}`,
    };
  }
  const sizes = (matches: (each: (typeof kept)[number]) => boolean) =>
    kept.filter(matches).map(({ size }) => size);
  const on = (axis: Axis): BreakpointDef[] =>
    sizes(({ size }) => size.axis === axis).map(({ def }) => def);
  const set = { viewport: on("viewport"), container: on("container") };
  const refused =
    togetherRefused(
      sizes(({ by }) => by === "me"),
      sizes(({ by }) => by === "them")
    ) ?? tooLongTogether(set, lists.slice(1));
  return refused === undefined ? { set } : { refused };
}

/**
 * Why a list sent without the one it was made from can't be stored over
 * `stored`: it leaves out or changes a size stored now, which its sender may
 * never have seen. `undefined` where it only adds to it.
 */
export function unsaidChangeRefusal(
  sent: BreakpointSet,
  stored: BreakpointSet
): string | undefined {
  const own = sizesById(sent);
  const undone = [...sizesById(authoredBreakpoints(stored))].filter(
    ([id, size]) => !sameStoredValue(own.get(id), size)
  );
  if (undone.length === 0) return undefined;
  const names = quoted(undone.map(([, { def }]) => def.label));
  return `Saving this list would remove or change ${names}, which may have been changed since it was opened, so nothing was saved. Reload and make your change again.`;
}
