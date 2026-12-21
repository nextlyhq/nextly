/**
 * A press on a control that just appeared or moved under the pointer is not
 * taken: it was aimed at whatever stood there a moment before.
 *
 * The page editor's bar ends with Save, then Publish. When Publish comes or
 * goes (the person's access asked again), the other slides along, and a
 * click aimed at one landed on the other: a Save that published a half-built
 * page. Browsers guard their own permission prompts the same way, ignoring
 * input for about half a second after one appears.
 *
 * Pointer presses only: a keyboard press acts on the control that has the
 * focus, which the author moved there themselves.
 *
 * @module components/features/entries/EntryForm/settled-press
 */
import { useCallback, useLayoutEffect, useRef, useState } from "react";

/** How long a control stands still before a pointer press on it counts. */
export const SETTLE_MS = 600;

/** Whether a control is settling, to draw it by and to judge a press by. */
export interface Settling {
  /** Whether to draw it as settling: a draw behind the clock at times. */
  drawn: boolean;
  /** Whether it was settling at a moment on the page's clock. */
  at: (moment: number) => boolean;
}

/**
 * Whether a control is still settling into its place, named by `place` (what
 * decides where it is drawn: the controls beside it, its own words): for
 * {@link SETTLE_MS} after `place` changes, and after the control first
 * appears where `fromArrival` is set; otherwise only a move counts.
 *
 * A settling control looks as it will: dimming it for the moment would flash
 * the bar on every move. It is marked `aria-disabled`, so assistive technology
 * hears that it does not act yet, and a script that waits for a control to be
 * enabled before it clicks, as browser tests do, waits out the move too. A
 * keyboard press still acts: see `usePairPress`.
 *
 * One clock answers both: the moment of the last move. A page kept busy draws
 * the end of it late, so a press is judged by `at`, never by what is drawn;
 * and it is drawn settled only once the clock says so.
 */
export function useSettling(
  place: string,
  { fromArrival }: { fromArrival: boolean }
): Settling {
  const [drawn, setDrawn] = useState(fromArrival);
  // The place last seen, and when the control last arrived or moved: kept
  // across an effect run again for the same place (React's development
  // check runs each effect twice), which then settles only what is left.
  const seen = useRef<string | null>(null);
  const since = useRef<number | null>(null);
  const left = useCallback(
    (moment: number) =>
      since.current === null ? 0 : SETTLE_MS - (moment - since.current),
    []
  );
  useLayoutEffect(() => {
    if (seen.current !== place) {
      const arriving = seen.current === null;
      seen.current = place;
      if (!arriving || fromArrival) since.current = performance.now();
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const draw = () => {
      const wait = left(performance.now());
      setDrawn(wait > 0);
      if (wait > 0) timer = setTimeout(draw, wait);
    };
    draw();
    return () => clearTimeout(timer);
  }, [place, fromArrival, left]);
  const at = useCallback((moment: number) => left(moment) > 0, [left]);
  return { drawn, at };
}

/**
 * When the person did this, on the page's clock: a page kept busy hears a
 * press late, and what it was aimed at is what was drawn as it was made, not
 * what has come since. Never later than now, for an event that tells its time
 * by another clock.
 */
export function momentOf(event: { timeStamp: number }): number {
  return Math.min(event.timeStamp, performance.now());
}

/** `aria-disabled` for a control that is inert when any reason holds. */
export function inertWhen(...reasons: boolean[]): true | undefined {
  return reasons.includes(true) ? true : undefined;
}

/** Marks a settling control, for whatever waits for it to settle. */
export function settlingMark(settling: boolean): { "data-settling"?: "" } {
  return settling ? { "data-settling": "" } : {};
}
