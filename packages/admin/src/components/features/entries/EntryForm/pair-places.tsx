/**
 * Where Save and Publish stood a moment ago, so a press on one that has just
 * moved is judged by where it lands.
 *
 * A control that just moved ignores a pointer press for a moment
 * (`settled-press`), since the press was aimed at what stood there before.
 * Often that was the same control: Publish grows as its words change, and its
 * far end never moved. A press there was meant for it, and ignoring it lost a
 * click nobody was told about. So each change of the pair keeps every
 * control's box as it stood before, and a press counts at once where its point
 * was that same control's through every change of the last moment.
 *
 * In doubt it is ignored, as any press on a settling control is: a control
 * with no box before (it has just appeared), one named otherwise (another
 * review step, the arrow beside a button), or one that is not where the change
 * left it, because the page was scrolled, zoomed or resized since, or a panel
 * opened.
 *
 * @module components/features/entries/EntryForm/pair-places
 */
import {
  Component,
  useCallback,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";

import { SETTLE_MS } from "./settled-press";

/** Names the control a button is, for everything inside it: see `placeName`. */
export const PLACE_ATTRIBUTE = "data-place";

/**
 * What a button of the pair is called from one drawing to the next: the group
 * it stands in (`data-place`), and whether it is its press or its arrow. Two
 * controls, since they do different things under a point they may swap.
 */
function placeName(button: Element): string | undefined {
  const group = button
    .closest(`[${PLACE_ATTRIBUTE}]`)
    ?.getAttribute(PLACE_ATTRIBUTE);
  if (group == null) return undefined;
  return `${group}:${button.hasAttribute("data-action") ? "press" : "arrow"}`;
}

/** The control a point of the page belongs to, where it belongs to one. */
export function controlAt(target: EventTarget | null): string | undefined {
  const button = target instanceof Element ? target.closest("button") : null;
  return button === null ? undefined : placeName(button);
}

type Places = ReadonlyMap<string, DOMRect>;

/** Every control's box as it is drawn now. */
function placesIn(pair: Element | null): Places {
  const places = new Map<string, DOMRect>();
  for (const button of pair?.querySelectorAll("button") ?? []) {
    const name = placeName(button);
    if (name !== undefined) places.set(name, button.getBoundingClientRect());
  }
  return places;
}

/** One change of the pair: when, and every box just before and just after. */
interface Change {
  at: number;
  before: Places;
  after: Places;
}

/** Whether the point is inside the box; never, where the box has no size. */
function holds(box: DOMRect | undefined, x: number, y: number): boolean {
  return (
    box !== undefined &&
    x > box.left &&
    x < box.right &&
    y > box.top &&
    y < box.bottom
  );
}

/**
 * Whether a button still stands where it stood, to within a pixel's rounding.
 * Told by its middle: a pressed button shrinks towards it and grows back, and
 * has gone nowhere.
 */
function standsAt(before: DOMRect | undefined, now: DOMRect): boolean {
  return (
    before !== undefined &&
    Math.abs(before.left + before.right - now.left - now.right) < 2 &&
    Math.abs(before.top + before.bottom - now.top - now.bottom) < 2
  );
}

/**
 * How long a change is kept: past the moment it matters for, since a page kept
 * busy may hear a press some seconds after it was made.
 */
const KEPT_MS = 10_000;

export interface PairPlaces {
  /** The pair's element. */
  pair: RefObject<HTMLDivElement | null>;
  /** Keeps a change of the pair: see `PairChanges`. */
  changed: (before: Places) => void;
  /** Whether a press made at `moment` landed where its control already stood. */
  aimedAt: (
    event: { target: EventTarget; clientX: number; clientY: number },
    moment: number
  ) => boolean;
}

export function usePairPlaces(): PairPlaces {
  const pair = useRef<HTMLDivElement | null>(null);
  const changes = useRef<readonly Change[]>([]);
  const within = (ms: number, moment: number) =>
    changes.current.filter(change => moment - change.at < ms);
  const changed = useCallback((before: Places) => {
    const at = performance.now();
    const after = placesIn(pair.current);
    changes.current = [...within(KEPT_MS, at), { at, before, after }];
  }, []);
  const aimedAt = useCallback<PairPlaces["aimedAt"]>((event, moment) => {
    const button =
      event.target instanceof Element ? event.target.closest("button") : null;
    const name = button === null ? undefined : placeName(button);
    if (button === null || name === undefined) return false;
    const since = within(SETTLE_MS, moment);
    const last = since.at(-1);
    // Settling for another reason than a change of the pair: it has only just
    // been drawn.
    if (last === undefined) return false;
    return (
      standsAt(last.after.get(name), button.getBoundingClientRect()) &&
      since.every(({ before }) =>
        holds(before.get(name), event.clientX, event.clientY)
      )
    );
  }, []);
  return useRef<PairPlaces>({ pair, changed, aimedAt }).current;
}

/**
 * Tells the pair's boxes as they stood before each change, read as React is
 * about to make it: the one moment they are still on the page. Only a class
 * component is given it (`getSnapshotBeforeUpdate`).
 */
export class PairChanges extends Component<{
  places: PairPlaces;
  /** What decides where the pair's controls stand: a new value is a change. */
  drawn: string;
  children: ReactNode;
}> {
  override componentDidMount(): void {
    // Drawn for the first time: nothing stood anywhere before.
    this.props.places.changed(new Map());
  }
  override getSnapshotBeforeUpdate(last: { drawn: string }): Places | null {
    return last.drawn === this.props.drawn
      ? null
      : placesIn(this.props.places.pair.current);
  }
  override componentDidUpdate(
    _last: unknown,
    _state: unknown,
    before: Places | null
  ): void {
    if (before !== null) this.props.places.changed(before);
  }
  override render(): ReactNode {
    return this.props.children;
  }
}
