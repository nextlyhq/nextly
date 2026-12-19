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
import { useLayoutEffect, useRef, useState } from "react";

/** How long a control stands still before a pointer press on it counts. */
export const SETTLE_MS = 600;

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
 * keyboard press still acts: see `pressRefused`.
 */
export function useSettling(
  place: string,
  { fromArrival }: { fromArrival: boolean }
): boolean {
  const [settling, setSettling] = useState(fromArrival);
  // The place last seen, and when the control last arrived or moved: kept
  // across an effect run again for the same place (React's development
  // check runs each effect twice), which then settles only what is left.
  const seen = useRef<string | null>(null);
  const since = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (seen.current !== place) {
      const arriving = seen.current === null;
      seen.current = place;
      if (!arriving || fromArrival) since.current = performance.now();
    }
    const left =
      since.current === null
        ? 0
        : SETTLE_MS - (performance.now() - since.current);
    if (left <= 0) {
      setSettling(false);
      return;
    }
    setSettling(true);
    const timer = setTimeout(() => setSettling(false), left);
    return () => clearTimeout(timer);
  }, [place, fromArrival]);
  return settling;
}

/**
 * Whether a press is refused: on a control that does not act now, or a
 * pointer's on one still settling, unless it landed where that control already
 * stood (`aimed`, see `pair-places`). A keyboard press (Enter or Space on a
 * focused button, which carries no click count) acts on a settling control:
 * the author moved the focus there themselves.
 */
export function pressRefused(
  acts: boolean,
  settling: boolean,
  event: { detail: number },
  aimed: () => boolean
): boolean {
  if (!acts) return true;
  return settling && event.detail !== 0 && !aimed();
}

/** `aria-disabled` for a control that is inert when any reason holds. */
export function inertWhen(...reasons: boolean[]): true | undefined {
  return reasons.includes(true) ? true : undefined;
}

/** Marks a settling control, for whatever waits for it to settle. */
export function settlingMark(settling: boolean): { "data-settling"?: "" } {
  return settling ? { "data-settling": "" } : {};
}
