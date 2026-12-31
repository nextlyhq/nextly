/**
 * The editor chrome's tooltip: the one every control beside the canvas uses.
 *
 * Two things the shared `@nextlyhq/ui` tooltip cannot know, because they are
 * the editor's:
 *
 * - **The canvas is a frame.** A pointer leaving a control for the canvas
 *   passes into another document, so this one sees no further move, and Radix,
 *   waiting to learn whether the pointer is heading for the tooltip, kept it
 *   open over the canvas. The frame's own element does receive `pointerover`
 *   as the pointer enters it, so that closes the tooltip. Moving onto the
 *   tooltip itself still keeps it (WCAG 1.4.13), and so does keyboard focus on
 *   its control: for an icon-only control the tooltip is its only visible
 *   name, and the author is still on it.
 * - **Focus handed back is not the author arriving.** A control whose own
 *   popup or menu is open keeps its tooltip closed (`popupOpen`); closing,
 *   that popup hands focus back to it. Opened by that focus, the tooltip
 *   covered the list the author had come back to, and with no pointer on it
 *   and nothing to blur it, it stayed. So the focus that arrives as the
 *   popup closes opens no tooltip; the pointer moving on the control, or a
 *   later focus, does.
 * - **Rows sit close.** Below its control by default, over the next row, which
 *   the author is not reading while pointing here; above, it covered the value
 *   of the row before. Kept clear of the panel's edges.
 *
 * Each surface keeps its own `TooltipProvider`, which sets the delay.
 *
 * @module chrome-tooltip
 */
import { Tooltip, TooltipContent, TooltipTrigger } from "@nextlyhq/ui";
import * as React from "react";

import { isElement, isIFrame } from "../canvas/dom-kind";

/** How far a tooltip keeps from the edges of what holds it, in pixels. */
const COLLISION_PADDING = 8;

export interface ChromeTooltipProps {
  /** What the tooltip says. */
  content: React.ReactNode;
  /** The control it names: one element, which becomes the trigger. */
  children: React.ReactElement;
  /** Which side of the control it opens on; below when absent. */
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  /** Classes for the tooltip's content. */
  className?: string;
  /**
   * Keeps the tooltip closed while its control stays wrapped: a control whose
   * tooltip comes and goes keeps one element, so focus on it survives.
   */
  disabled?: boolean;
  /**
   * The control's own popup or menu is open: the tooltip stays closed, and
   * the focus the popup hands back as it closes does not open it.
   */
  popupOpen?: boolean;
  /**
   * A tap opens the tooltip too, and a second tap or one elsewhere closes it:
   * for help that lives only in the tooltip, which a touch screen with no
   * hover would otherwise never show.
   */
  opensOnTap?: boolean;
}

/**
 * How long after a popup closes a focus on its control counts as the one
 * the popup handed back, in milliseconds: the popup returns focus as it
 * goes, within a frame or two, never as late as an author's next key.
 */
const HANDED_BACK_MS = 400;

/**
 * The tooltip held closed once the control's popup closes: closed at once,
 * whatever opened it meanwhile, and a focus that arrives in the moment
 * after is taken as the popup's hand-back, which opens nothing. The pointer
 * moving on the control lets it go, as does any later focus.
 */
function useHeldAfterPopup(
  popupOpen: boolean,
  onOpenChange: (open: boolean) => void
): {
  held: boolean;
  release: () => void;
  /** Prevents a handed-back focus, which then opens no tooltip. */
  onFocus: (event: React.FocusEvent) => void;
} {
  const [held, setHeld] = React.useState(false);
  const was = React.useRef(popupOpen);
  const closedAt = React.useRef(Number.NEGATIVE_INFINITY);
  React.useLayoutEffect(() => {
    if (was.current && !popupOpen) {
      closedAt.current = performance.now();
      onOpenChange(false);
      setHeld(true);
    }
    was.current = popupOpen;
  }, [popupOpen, onOpenChange]);
  const release = React.useCallback(() => setHeld(false), []);
  const onFocus = React.useCallback((event: React.FocusEvent) => {
    if (performance.now() - closedAt.current < HANDED_BACK_MS) {
      // Before the tooltip's own focus handler, which a prevented event
      // skips, so the handed-back focus does not open it.
      event.preventDefault();
      return;
    }
    setHeld(false);
  }, []);
  return { held, release, onFocus };
}

/**
 * A tooltip's open state that also closes when the pointer moves into a frame,
 * unless its control has keyboard focus.
 */
function useClosedByFrames(): {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: React.RefObject<HTMLButtonElement | null>;
} {
  const [open, setOpen] = React.useState(false);
  const trigger = React.useRef<HTMLButtonElement | null>(null);
  React.useEffect(() => {
    if (!open) return;
    const intoFrame = (event: PointerEvent) => {
      if (!isIFrame(event.target)) return;
      // `:focus-visible`, not focus: a clicked control keeps focus too, and
      // its tooltip was opened by the pointer that has now left it.
      if (trigger.current?.matches(":focus-visible") === true) return;
      setOpen(false);
    };
    // The trigger's own document: the shell can be drawn inside a frame of
    // its own, where the canvas frame's events never reach the outer one.
    const at = trigger.current?.ownerDocument ?? document;
    at.addEventListener("pointerover", intoFrame, true);
    return () => at.removeEventListener("pointerover", intoFrame, true);
  }, [open]);
  return { open, onOpenChange: setOpen, trigger };
}

/**
 * A tap that toggles the tooltip: open after a tap on a closed one, closed
 * after a tap on an open one or a tap anywhere else. The state is read as
 * the finger comes down, before the tooltip's own handler closes it for any
 * press, and acted on as it lifts, after the focus the tap brings, which the
 * tooltip ignores after a press, and the click that follows is kept from
 * closing it again; so a tap opens it once. A pen or a mouse is left to
 * hover.
 */
function useTapToggle(
  open: boolean,
  onOpenChange: (open: boolean) => void,
  trigger: React.RefObject<HTMLElement | null>
): {
  onPointerDown: (event: React.PointerEvent) => void;
  onPointerUp: (event: React.PointerEvent) => void;
  onClick: (event: React.MouseEvent) => void;
} {
  const openAtPress = React.useRef(false);
  // Whether the click on its way ends a tap, which has already toggled.
  const tapped = React.useRef(false);
  React.useEffect(() => {
    if (!open) return;
    // A press elsewhere in the control's own document closes it, as a tap
    // away from any popup does; one on the control is the toggle's.
    const at = trigger.current?.ownerDocument ?? document;
    const away = (event: PointerEvent) => {
      const target = event.target;
      if (isElement(target) && trigger.current?.contains(target)) return;
      onOpenChange(false);
    };
    at.addEventListener("pointerdown", away, true);
    return () => at.removeEventListener("pointerdown", away, true);
  }, [open, onOpenChange, trigger]);
  return {
    onPointerDown: event => {
      if (event.pointerType === "touch") openAtPress.current = open;
    },
    onPointerUp: event => {
      tapped.current = event.pointerType === "touch";
      if (tapped.current) onOpenChange(!openAtPress.current);
    },
    // The click a tap ends with would close the tooltip the tap just
    // opened, as the trigger closes it on any click: marked handled, the
    // trigger leaves it, and a mouse's click still closes it.
    onClick: event => {
      if (!tapped.current) return;
      tapped.current = false;
      event.preventDefault();
    },
  };
}

/** What the trigger hands its control: handlers, a ref, and its own state. */
interface TriggerProps {
  readonly children: React.ReactElement;
  readonly [prop: string]: unknown;
}

/**
 * Both refs set to the element, the trigger's and the control's own, and
 * cleared when it goes: a callback ref's own clean-up is called (React 19
 * lets a callback ref return one, called in place of a call with `null`),
 * any other callback is called with `null`, and an object ref is emptied.
 */
function bothRefs(
  first: unknown,
  second: unknown
): React.RefCallback<HTMLElement> {
  return element => {
    const cleanups: (() => void)[] = [];
    for (const ref of [first, second]) {
      if (typeof ref === "function") {
        const cleanup: unknown = ref(element);
        cleanups.push(
          typeof cleanup === "function"
            ? () => {
                cleanup();
              }
            : () => {
                ref(null);
              }
        );
      } else if (ref !== null && typeof ref === "object" && "current" in ref) {
        const target = ref as React.RefObject<HTMLElement | null>;
        target.current = element;
        cleanups.push(() => {
          target.current = null;
        });
      }
    }
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  };
}

/**
 * The trigger's props laid over the control's own as the trigger itself would
 * lay them (its handlers after the control's, classes joined, the control's
 * values winning), except its `data-state`.
 */
function mergedOver(
  trigger: Record<string, unknown>,
  own: Record<string, unknown>
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...trigger, ...own };
  for (const [name, value] of Object.entries(trigger)) {
    const mine = own[name];
    if (/^on[A-Z]/.test(name) && typeof value === "function") {
      merged[name] =
        typeof mine === "function"
          ? (...args: unknown[]) => {
              mine(...args);
              value(...args);
            }
          : value;
    }
  }
  if (
    typeof trigger.className === "string" &&
    typeof own.className === "string"
  )
    merged.className = `${trigger.className} ${own.className}`;
  return merged;
}

/**
 * The control under a tooltip, handed everything its trigger passes but the
 * trigger's `data-state`: that is the tooltip's open state, and laid over a
 * switch, a checkbox or a radio it replaced the control's own (checked,
 * unchecked), which the control draws itself by. A switch with a hint drew
 * as an empty outline, on or off.
 */
function KeepsOwnState(props: TriggerProps): React.JSX.Element {
  // The trigger's ref arrives as a prop, as React hands a function component
  // one, and is set together with the control's own.
  const { children, ref, "data-state": _tooltipState, ...trigger } = props;
  // A host or component element: its props are a record, whatever its type
  // leaves them as.
  const control = children as React.ReactElement<Record<string, unknown>>;
  const own = control.props;
  return React.cloneElement(control, {
    ...mergedOver(trigger, own),
    ref: bothRefs(ref, own.ref),
  });
}

export function ChromeTooltip({
  content,
  children,
  side = "bottom",
  align = "center",
  className,
  disabled = false,
  popupOpen = false,
  opensOnTap = false,
}: ChromeTooltipProps): React.JSX.Element {
  const { trigger, open, onOpenChange } = useClosedByFrames();
  const held = useHeldAfterPopup(popupOpen, onOpenChange);
  const tap = useTapToggle(open && opensOnTap, onOpenChange, trigger);
  const shown = open && !disabled && !popupOpen && !held.held;
  return (
    <Tooltip open={shown} onOpenChange={onOpenChange}>
      <TooltipTrigger
        asChild
        ref={trigger}
        onFocus={held.onFocus}
        {...(held.held ? { onPointerMove: held.release } : {})}
        {...(opensOnTap ? tap : {})}
      >
        <KeepsOwnState>{children}</KeepsOwnState>
      </TooltipTrigger>
      <TooltipContent
        side={side}
        align={align}
        collisionPadding={COLLISION_PADDING}
        {...(className === undefined ? {} : { className })}
      >
        {content}
      </TooltipContent>
    </Tooltip>
  );
}
