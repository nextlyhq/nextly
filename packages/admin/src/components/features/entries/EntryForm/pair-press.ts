/**
 * A pointer's press on Save, on Publish or on what stands beside them, judged
 * as it goes down.
 *
 * A press is meant for what the person sees as they press, so whether it
 * counts is decided there, and kept for the click that the release sends. By
 * the release the button has shrunk a little under the pointer, as every
 * pressed button does, and the pair may have changed: judged only then, a
 * press held for a tenth of a second was lost.
 *
 * The answer is for one press alone: the click takes it only from the same
 * pointer, on the same control, which still does what it did. One never used
 * (let go elsewhere, cancelled by a scroll) counts for nothing after it.
 *
 * @module components/features/entries/EntryForm/pair-press
 */
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { controlAt, usePairPlaces, type PairPlaces } from "./pair-places";
import { momentOf, type Settling } from "./settled-press";

/** What a control answered as the pointer went down on it. */
interface Answer {
  /** The control, as `controlAt` names it. */
  control: string | undefined;
  /** What a press on it did at that moment. */
  does: string;
  counts: boolean;
  /** When the press was made, on the page's clock. */
  moment: number;
}

/**
 * The press under way on one of the pair's controls, from its pointer going
 * down to its click. One that begins anywhere else is none of the pair's.
 */
interface Press {
  pointerId: number;
  /** The button it went down on. */
  button: Element | null;
  answer: Answer | null;
  /** Whether focus left something else on the page for it: a field, say. */
  leftField: boolean;
}

/** What a control does with a press, now and before an edit. */
interface Does {
  /** What a press on it does now. */
  does: string;
  /**
   * What it was before the author's edit, where an edit alone makes the
   * difference: a Save that read "Saved", with nothing to do.
   */
  unedited?: string | undefined;
}

interface PairPresses {
  /** Keeps what the control under the pointer answered as it went down. */
  answered: (
    event: ReactPointerEvent,
    answer: Pick<Answer, "does" | "counts">
  ) => void;
  /**
   * Whether the press this click ends counts; undefined for a click no press
   * came before, as a script's. Each press is asked once.
   */
  answerTo: (event: MouseEvent, now: Does) => boolean | undefined;
}

const buttonAt = (target: EventTarget | null): Element | null =>
  target instanceof Element ? target.closest("button") : null;

/** Whether the click is this press's; one that names no pointer may be. */
function endsPress(click: Event, press: Press): boolean {
  const { pointerId, pointerType } = click as Partial<PointerEvent>;
  return !pointerType || pointerId === press.pointerId;
}

/**
 * The pair's presses. Heard on the window, before any control hears them, so
 * a press that begins anywhere on the page ends what was kept of the last.
 */
function usePairPresses(places: PairPlaces): PairPresses {
  const { pair } = places;
  const press = useRef<Press | null>(null);
  useEffect(() => {
    const page = pair.current?.ownerDocument.defaultView ?? window;
    const down = (event: PointerEvent) => {
      // A second finger on the page presses nothing: the first one's counts.
      if (!event.isPrimary) return;
      press.current =
        event.button === 0 && controlAt(event.target) !== undefined
          ? {
              pointerId: event.pointerId,
              button: buttonAt(event.target),
              answer: null,
              leftField: false,
            }
          : null;
    };
    const left = (event: FocusEvent) => {
      if (press.current !== null && controlAt(event.target) === undefined) {
        press.current.leftField = true;
      }
    };
    const up = (event: PointerEvent) => {
      const held = press.current;
      if (held === null || held.pointerId !== event.pointerId) return;
      if (buttonAt(event.target) !== held.button) held.answer = null;
    };
    const cancel = (event: PointerEvent) => {
      if (press.current?.pointerId === event.pointerId) press.current = null;
    };
    const click = (event: Event) => {
      if (controlAt(event.target) === undefined) press.current = null;
    };
    page.addEventListener("pointerdown", down, true);
    page.addEventListener("pointerup", up, true);
    page.addEventListener("pointercancel", cancel, true);
    page.addEventListener("click", click, true);
    page.addEventListener("focusout", left, true);
    return () => {
      page.removeEventListener("pointerdown", down, true);
      page.removeEventListener("pointerup", up, true);
      page.removeEventListener("pointercancel", cancel, true);
      page.removeEventListener("click", click, true);
      page.removeEventListener("focusout", left, true);
    };
  }, [pair]);
  return useRef<PairPresses>({
    answered: (event, answer) => {
      const held = press.current;
      if (held === null || held.pointerId !== event.pointerId) return;
      held.answer = {
        ...answer,
        control: controlAt(event.target),
        moment: momentOf(event),
      };
    },
    answerTo: (event, { does, unedited }) => {
      const held = press.current;
      if (held === null) return undefined;
      press.current = null;
      const { answer } = held;
      if (
        answer === null ||
        !answer.counts ||
        !endsPress(event.nativeEvent, held) ||
        answer.control !== controlAt(event.target)
      ) {
        return false;
      }
      if (answer.does === does) return true;
      // A field that tells of its edit only as it is left: the press itself
      // gave the control something to do, and was made for that.
      return (
        held.leftField &&
        answer.does === unedited &&
        places.aimedAt(event, answer.moment)
      );
    },
  }).current;
}

/** What the pair's controls judge a press by. */
interface Pair {
  places: PairPlaces;
  presses: PairPresses;
}

export const PairContext = createContext<Pair | null>(null);

export function usePair(): Pair {
  const places = usePairPlaces();
  const presses = usePairPresses(places);
  return useRef<Pair>({ places, presses }).current;
}

/**
 * How one control of the pair judges a press on it: whether it stood still at
 * that moment, by every `settling` of its own, or the press landed where it
 * already stood.
 *
 * Where what it does changes while the pointer is held down, the press does
 * nothing: it was not made for that. Changed and back again, it counts, since
 * it does what it was made for. So it does where the press itself left a field
 * whose edit gave the control, standing where it stood, something to do.
 */
export function usePairPress({
  settling,
  ...now
}: {
  settling: readonly Settling[];
} & Does): {
  /** The pointer went down on it: whether the press counts. */
  down: (event: ReactPointerEvent) => boolean;
  /**
   * Whether a click on it is refused. Never a keyboard's (Enter or Space on a
   * focused button, which carries no click count), even on a settling control:
   * the author moved the focus there themselves.
   */
  refuses: (event: MouseEvent) => boolean;
} {
  const pair = useContext(PairContext);
  const counts = (event: MouseEvent): boolean => {
    const moment = momentOf(event);
    return (
      !settling.some(each => each.at(moment)) ||
      pair?.places.aimedAt(event, moment) === true
    );
  };
  return {
    down: event => {
      const counted = counts(event);
      pair?.presses.answered(event, { does: now.does, counts: counted });
      return counted;
    },
    refuses: event =>
      event.detail !== 0 &&
      !(pair?.presses.answerTo(event, now) ?? counts(event)),
  };
}
