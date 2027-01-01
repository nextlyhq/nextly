/**
 * Aligns two lists of units with a bound on the work, whatever they hold (`align-units.ts` compares
 * all with all where nothing is alike). What is the same at both ends is set apart first. What is
 * too much to compare between them is divided at the units that are written once on each side and
 * stand in the same order; a part that is still too much counts as rewritten.
 *
 * @module domains/rich-text/align-within
 */

import { alignUnits, type UnitPair } from "../versions/diff/align-units";

/** Comparisons one part may take. */
const MOST_AT_ONCE = 1_000_000;

/** What the alignments of one change may take together, and what they took. */
export class AlignWork {
  static readonly MOST = 20_000_000;
  spent = 0;

  /** Takes the comparisons of two lists off what is left, where it is enough for them. */
  take(before: number, after: number): boolean {
    const wanted = before * after;
    if (wanted > MOST_AT_ONCE || this.spent + wanted > AlignWork.MOST) {
      return false;
    }
    this.spent += wanted;
    return true;
  }
}

/** A part of both lists, the ends not in it. */
interface Part {
  readonly from: number;
  readonly fromEnd: number;
  readonly to: number;
  readonly toEnd: number;
}

/** A unit of the stored list, by its place, and the new one that is the same. */
export interface Pin {
  readonly from: number;
  readonly to: number;
}

type Units = readonly string[];

const unchanged = (before: Units, { from, to }: Pin): UnitPair => {
  const unit = before[from] ?? "";
  return {
    status: "unchanged",
    before: unit,
    after: unit,
    fromIndex: from,
    toIndex: to,
  };
};

/** A pair of two parts of the lists, by its places in the whole ones. */
function movedBy(pair: UnitPair, { from, to }: Pin): UnitPair {
  switch (pair.status) {
    case "added":
      return { ...pair, toIndex: pair.toIndex + to };
    case "removed":
      return { ...pair, fromIndex: pair.fromIndex + from };
    default:
      return {
        ...pair,
        fromIndex: pair.fromIndex + from,
        toIndex: pair.toIndex + to,
      };
  }
}

/** The pairs of two lists in which the pinned ones, given in their order, stay with each other. */
export function alignWithin(
  before: Units,
  after: Units,
  work: AlignWork,
  pins: readonly Pin[] = []
): UnitPair[] {
  const pairs: UnitPair[] = [];
  const end = { from: before.length, to: after.length };
  alignBetween(pins, { from: 0, to: 0 }, end, before, pairs, part =>
    alignPart(before, after, part, pairs, middle =>
      alignMiddle(before, after, middle, work, pairs)
    )
  );
  return pairs;
}

/** Aligns what stands between pinned pairs, and puts each of those in its place. */
function alignBetween(
  pins: readonly Pin[],
  start: Pin,
  end: Pin,
  before: Units,
  pairs: UnitPair[],
  align: (part: Part) => void
): void {
  let { from, to } = start;
  for (const pin of pins) {
    align({ from, fromEnd: pin.from, to, toEnd: pin.to });
    pairs.push(unchanged(before, pin));
    from = pin.from + 1;
    to = pin.to + 1;
  }
  align({ from, fromEnd: end.from, to, toEnd: end.to });
}

/** Aligns a part whose ends are the same first, and what is left between them by `middle`. */
function alignPart(
  before: Units,
  after: Units,
  whole: Part,
  pairs: UnitPair[],
  middle: (part: Part) => void
): void {
  let { from, fromEnd, to, toEnd } = whole;
  while (from < fromEnd && to < toEnd && before[from] === after[to]) {
    pairs.push(unchanged(before, { from, to }));
    from += 1;
    to += 1;
  }
  const tail: UnitPair[] = [];
  while (
    from < fromEnd &&
    to < toEnd &&
    before[fromEnd - 1] === after[toEnd - 1]
  ) {
    fromEnd -= 1;
    toEnd -= 1;
    tail.push(unchanged(before, { from: fromEnd, to: toEnd }));
  }
  middle({ from, fromEnd, to, toEnd });
  for (const pair of tail.reverse()) pairs.push(pair);
}

/** Aligns a part, divided where it is too much for once. */
function alignMiddle(
  before: Units,
  after: Units,
  part: Part,
  work: AlignWork,
  pairs: UnitPair[]
): void {
  if (alignWhole(before, after, part, work, pairs)) return;
  const start = { from: part.from, to: part.to };
  const end = { from: part.fromEnd, to: part.toEnd };
  const anchors = anchorsOf(before, after, part);
  alignBetween(anchors, start, end, before, pairs, between =>
    alignPart(before, after, between, pairs, left => {
      if (!alignWhole(before, after, left, work, pairs)) {
        rewritten(before, after, left, pairs);
      }
    })
  );
}

/** Aligns a part at once, where there is work left for it. */
function alignWhole(
  before: Units,
  after: Units,
  { from, fromEnd, to, toEnd }: Part,
  work: AlignWork,
  pairs: UnitPair[]
): boolean {
  if (!work.take(fromEnd - from, toEnd - to)) return false;
  const { pairs: found } = alignUnits(
    before.slice(from, fromEnd),
    after.slice(to, toEnd)
  );
  for (const pair of found) pairs.push(movedBy(pair, { from, to }));
  return true;
}

/** A part whose units are all taken as gone, and as new. */
function rewritten(
  before: Units,
  after: Units,
  { from, fromEnd, to, toEnd }: Part,
  pairs: UnitPair[]
): void {
  for (let i = from; i < fromEnd; i += 1) {
    pairs.push({ status: "removed", before: before[i] ?? "", fromIndex: i });
  }
  for (let i = to; i < toEnd; i += 1) {
    pairs.push({ status: "added", after: after[i] ?? "", toIndex: i });
  }
}

/** The place of each unit that is written once between two places. */
function writtenOnce(
  units: Units,
  from: number,
  end: number
): Map<string, number> {
  const once = new Map<string, number>();
  const more = new Set<string>();
  for (let i = from; i < end; i += 1) {
    const unit = units[i] ?? "";
    if (once.has(unit)) more.add(unit);
    once.set(unit, i);
  }
  for (const unit of more) once.delete(unit);
  return once;
}

/** The most units written once on both sides that stand in the same order on them. */
function anchorsOf(
  before: Units,
  after: Units,
  { from, fromEnd, to, toEnd }: Part
): Pin[] {
  const now = writtenOnce(after, to, toEnd);
  const shared: Pin[] = [];
  for (const [unit, at] of writtenOnce(before, from, fromEnd)) {
    const place = now.get(unit);
    if (place !== undefined) shared.push({ from: at, to: place });
  }
  return longestRise(shared);
}

/** The longest run of pairs, some left out, whose new places only rise. */
function longestRise(pins: readonly Pin[]): Pin[] {
  // `ends[n]`: the pair with the lowest new place that a run of `n + 1` pairs ends with.
  const ends: number[] = [];
  const previous: number[] = [];
  pins.forEach(({ to }, i) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((pins[ends[middle] ?? 0]?.to ?? 0) < to) low = middle + 1;
      else high = middle;
    }
    previous.push(ends[low - 1] ?? -1);
    ends[low] = i;
  });
  const run: Pin[] = [];
  for (let i = ends.at(-1) ?? -1; i >= 0; i = previous[i] ?? -1) {
    const pin = pins[i];
    if (pin) run.push(pin);
  }
  return run.reverse();
}

/** Consecutive units that are not the same on both sides, by their places. */
export interface ChangedRun {
  readonly before: number[];
  readonly after: number[];
}

/** Splits an alignment into the pairs that are the same and the runs between. */
export function readPairs(pairs: readonly UnitPair[]): {
  same: Pin[];
  runs: ChangedRun[];
} {
  const same: Pin[] = [];
  const runs: ChangedRun[] = [];
  let run: ChangedRun | undefined;
  for (const pair of pairs) {
    if (pair.status === "unchanged") {
      same.push({ from: pair.fromIndex, to: pair.toIndex });
      run = undefined;
      continue;
    }
    if (!run) runs.push((run = { before: [], after: [] }));
    if (pair.status !== "added") run.before.push(pair.fromIndex);
    if (pair.status !== "removed") run.after.push(pair.toIndex);
  }
  return { same, runs };
}
