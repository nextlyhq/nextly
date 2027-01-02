/**
 * For an answer that can't be taken back, such as "Approve": the button takes
 * a press only from a person who has the page in front of them. This module
 * decides which presses those are; the page draws the button and the note.
 *
 * A press is taken when
 * - the page has been visible and focused, with the button drawn, for
 *   `IN_FRONT_MS` without a break. The wait begins again each time the page
 *   gains or loses focus, is shown or hidden, and at a press made during it;
 * - after that the person has used the page: moved the mouse over it, pressed
 *   a key other than the one that presses the button, or touched it somewhere
 *   else. The press itself is never that sign;
 * - it began on the button, and ended there, after both.
 *
 * Not every way of pressing can give a sign beforehand. A finger, a pen that
 * doesn't hover, a key on a button focused already, and the click a screen
 * reader, a switch or voice control makes may come with none, so for these
 * the page being in front for longer, `IN_FRONT_LONGER_MS`, takes its place.
 * A mouse always can move, so for a mouse no wait does.
 *
 * Time is counted by this page's own timers, not read from an event's
 * `timeStamp`: a timer that runs late only makes the wait longer, while a
 * time stamp has to be compared with a clock browsers don't agree on across
 * windows.
 *
 * It imports React and nothing else.
 */
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";

/** Longer than the second press of a double click takes to follow the first. */
export const IN_FRONT_MS = 600;

/** How long stands in for a sign of use, where a press can't come with one. */
export const IN_FRONT_LONGER_MS = 1500;

/** Farther than a hand moves the mouse by pressing it, in screen pixels. */
const MOVED_PX = 5;

/** Refused as early this many times in a row, the page says where to go. */
const EARLY_IN_A_ROW = 3;

/** What becomes of a press: taken, made too early, or by a mouse at rest. */
type Verdict = "taken" | "early" | "early-by-mouse" | "at-rest";

interface Watch {
  /** What becomes of the press this click ends. */
  judge: (click: MouseEvent) => Verdict;
  stop: () => void;
}

/** Watches the page the button is on, from now until it is stopped. */
function watchPage(button: () => HTMLElement | null): Watch {
  const listening = new AbortController();
  const { signal } = listening;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFront: "no" | "a-moment" | "longer" = "no";
  let used = false;
  /** Where the mouse was last seen at rest; null until it is seen. */
  let rest: { x: number; y: number } | null = null;
  /** The press under way on the button, judged as it began. */
  let press: { by: "mouse" | "other" | "key"; verdict: Verdict } | null = null;

  const isInFront = (): boolean =>
    document.visibilityState === "visible" && document.hasFocus();

  const isOnButton = (target: EventTarget | null): boolean =>
    target instanceof Node && button()?.contains(target) === true;

  /** A press made too early: a mouse has to move as well. */
  const early = (by: "mouse" | "other" | "key"): Verdict =>
    by === "mouse" ? "early-by-mouse" : "early";

  /** Begin the wait again; a press under way no longer counts. */
  function begin(): void {
    clearTimeout(timer);
    inFront = "no";
    used = false;
    rest = null;
    if (press !== null) press = { by: press.by, verdict: early(press.by) };
    const began = isInFront();
    timer = setTimeout(() => {
      // Not in front for all of it: wait again, whether or not an event said
      // so.
      if (!began || !isInFront()) {
        begin();
        return;
      }
      inFront = "a-moment";
      timer = setTimeout(() => {
        inFront = "longer";
      }, IN_FRONT_LONGER_MS - IN_FRONT_MS);
    }, IN_FRONT_MS);
  }

  /** What becomes of a press that begins now. */
  function verdictNow(by: "mouse" | "other"): Verdict {
    if (inFront === "no" || !isInFront()) return early(by);
    if (used) return "taken";
    if (by === "mouse") return "at-rest";
    return inFront === "longer" ? "taken" : "early";
  }

  function pointerMoved(event: PointerEvent): void {
    // A finger's or a pen's move while it touches is part of its press.
    if (event.pointerType === "touch") return;
    const at = { x: event.screenX, y: event.screenY };
    // The first place seen is where the mouse rests, not a move: a browser
    // also reports it when the page appears under a mouse that lies still.
    if (inFront === "no" || event.buttons !== 0 || rest === null) {
      rest = at;
    } else if (Math.hypot(at.x - rest.x, at.y - rest.y) >= MOVED_PX) {
      used = true;
    }
  }

  function pointerPressed(event: PointerEvent): void {
    const by = event.pointerType === "mouse" ? "mouse" : "other";
    const onButton = isOnButton(event.target);
    const verdict = verdictNow(by);
    if (inFront === "no") begin();
    else if (by === "other" && !onButton) used = true;
    press = onButton ? { by, verdict } : null;
    if (by === "mouse") rest = { x: event.screenX, y: event.screenY };
  }

  function keyPressed(event: KeyboardEvent): void {
    const presses = event.key === "Enter" || event.key === " ";
    if (!presses || !isOnButton(event.target)) {
      if (inFront !== "no" && !event.repeat) used = true;
      return;
    }
    // A key held down repeats: its press began before this.
    const verdict = event.repeat ? "early" : verdictNow("other");
    if (inFront === "no") begin();
    press = { by: "key", verdict };
  }

  function pointerLeft(event: PointerEvent): void {
    // Off the page, or onto another window: it moves here again before it
    // presses.
    if (event.pointerType !== "mouse") return;
    used = false;
    rest = null;
  }

  // Seen as they come in, before anything in the page can stop them. A key is
  // only noted here, never taken: whoever owns it still gets it.
  const page = document.documentElement;
  const first = { signal, capture: true };
  page.addEventListener("pointermove", pointerMoved, first);
  page.addEventListener("pointerdown", pointerPressed, first);
  page.addEventListener("keydown", keyPressed, first);
  // Not captured: a captured `focus` or `pointerleave` would also be each
  // element's own.
  page.addEventListener("pointerleave", pointerLeft, { signal });
  document.addEventListener("visibilitychange", begin, { signal });
  for (const type of ["focus", "blur", "pageshow"]) {
    window.addEventListener(type, begin, { signal });
  }
  begin();

  return {
    judge: click => {
      const begun = press;
      press = null;
      // A click counts its presses in `detail`: none for one made by a key or
      // by assistive technology.
      const pressed = click.detail > 0;
      if (begun !== null && pressed === (begun.by !== "key")) {
        return begun.verdict;
      }
      // Its press wasn't seen on the button: a mouse is still judged as one,
      // where the browser says what clicked.
      const byMouse =
        pressed && "pointerType" in click && click.pointerType === "mouse";
      return verdictNow(byMouse ? "mouse" : "other");
    },
    stop: () => {
      clearTimeout(timer);
      listening.abort();
    },
  };
}

/** What the page says of a press that wasn't taken. */
export interface PressNote {
  readonly text: string;
  /** Another for each press, so the same words are announced again. */
  readonly key: number;
}

/**
 * The press of the button called `name`, handed to `onPress` when a person
 * with the page in front of them made it. Any other does nothing but leave a
 * note, to draw under the button in a live region that is there from the
 * start: the button keeps its look, and the focus stays where it is.
 */
export function usePersonsPress(
  name: string,
  onPress: () => void
): {
  buttonRef: RefObject<HTMLButtonElement | null>;
  onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  note: PressNote | null;
} {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const watch = useRef<Watch | null>(null);
  const earlyInARow = useRef(0);
  const [note, setNote] = useState<PressNote | null>(null);

  useEffect(() => {
    const watching = watchPage(() => buttonRef.current);
    watch.current = watching;
    return () => {
      watching.stop();
      watch.current = null;
    };
  }, []);

  function onClick(event: ReactMouseEvent<HTMLButtonElement>): void {
    const verdict = watch.current?.judge(event.nativeEvent) ?? "early";
    const isEarly = verdict === "early" || verdict === "early-by-mouse";
    earlyInARow.current = isEarly ? earlyInARow.current + 1 : 0;
    if (verdict === "taken") {
      setNote(null);
      onPress();
      return;
    }
    const why = isEarly
      ? `: this page had only just come into view. Read it, ${verdict === "early" ? "" : "move the pointer, "}`
      : ". Move the pointer, ";
    const instead =
      earlyInARow.current < EARLY_IN_A_ROW
        ? ""
        : " If this keeps happening, open this page in your own browser.";
    const text = `Nothing was sent${why}then press “${name}” again.${instead}`;
    setNote(previous => ({ text, key: (previous?.key ?? 0) + 1 }));
  }

  return { buttonRef, onClick, note };
}
