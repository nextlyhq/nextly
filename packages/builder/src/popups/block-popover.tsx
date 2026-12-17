"use client";

/**
 * The popover content every popup that edits a block is built from: the
 * builder's held popup (`builder-popover`) with the one rule all of them
 * keep about when a change counts.
 *
 * - **A change applies as it is made, and closing keeps it.** However the
 *   popup closes (a click outside, Escape, focus leaving it, its own close
 *   button), a value still being typed in one of its fields is finished
 *   first, by taking focus off the field as leaving it would, so the field
 *   writes it with every rule it applies on the way out. Nothing is thrown
 *   away for the way the popup was closed.
 * - **Escape while typing puts the text back and keeps the popup open.** In
 *   a field whose edit the editor tracks (`store/field-edit`), Escape puts
 *   back the value from before the edit, on the canvas too, recording
 *   nothing. In any other text field (a search, a typed colour), it puts back
 *   the text from before the author last typed in it. Only once there is
 *   nothing to put back does Escape close the popup.
 * - **One undo takes the popup's change back.** The history is marked as the
 *   popup opens, and the steps made while it was open are joined into one as
 *   it closes (`store/joined-steps`), where the editor provides
 *   {@link BlockPopupSteps}. Each write is still a step of its own while the
 *   popup is open, so an undo pressed inside it works as anywhere.
 * - **A press outside ends the popup's change before the control pressed
 *   writes.** The popup closes on the click that ends a press outside it,
 *   and the control pressed runs its own click before that close. So the
 *   change is finished, and its steps joined, as that click begins: the
 *   control's write is the author's next step, after the popup's, and the
 *   first undo takes it back alone. A press the popup does not close for
 *   (let go elsewhere, or stopped above the page) ends nothing.
 *
 * Such a popup offers no Save, Apply or Cancel: there is nothing to confirm
 * and nothing to discard (`block-popover.source.test.ts` holds every popup
 * that edits a block to that).
 *
 * @module popups/block-popover
 */
import * as React from "react";

import { isElement, isInput } from "../canvas/dom-kind";
import { escapeFieldEdit } from "../store/field-edit";
import type { JoinedSteps, StepsMark } from "../store/joined-steps";

import {
  BuilderPopoverContent,
  type BuilderPopoverContentProps,
} from "./builder-popover";

/**
 * The editor's history steps, for the popups drawn over it: provided where
 * the block's settings are drawn. Without it a popup's writes stay a step
 * each, and everything else here holds. @experimental
 */
export const BlockPopupSteps: React.Context<JoinedSteps | undefined> =
  React.createContext<JoinedSteps | undefined>(undefined);

/**
 * The props of the builder's popup content, for a popup that edits a block.
 * @experimental
 */
export type BlockPopoverContentProps = BuilderPopoverContentProps & {
  /**
   * A press outside the popup is ending in the click it closes on, handed
   * that press's pointerdown: called before the control pressed runs its
   * click, and before the popup closes. For an edit the popup holds that no
   * field's blur finishes, such as a picker's gesture, to be ended here in
   * the order the author made it.
   */
  readonly onPressOutside?: (event: PointerEvent) => void;
};

/**
 * Finish a value still being typed in a field of `root`: focus off the
 * field, as leaving it would, so the field writes what it holds. A field that
 * writes as it is typed has written it already, and its blur only ends the
 * run of typing.
 */
function finishTyping(root: HTMLElement | null): void {
  const active = root?.ownerDocument.activeElement;
  if (root === null || !isInput(active) || !root.contains(active)) return;
  active.blur();
}

/**
 * What the author typed into each text field of the popup, so Escape can put
 * back the text from before. `before` is the text as the field was focused or
 * last finished with Enter; `typed` is the text the author's last keystroke
 * left. A field whose text has moved since without a keystroke (a step, a
 * pick, the stored value coming back) holds no typing to put back.
 */
interface Typing {
  before: string;
  typed: string | undefined;
}

/** The input types whose text the author types, as a field's `type` reads. */
const TEXT_TYPES = new Set(["text", "search", "url"]);

/** The text fields Escape can put back without an editor's field edit. */
function isTextField(target: EventTarget | null): target is HTMLInputElement {
  return isInput(target) && TEXT_TYPES.has(target.type);
}

/**
 * Show `text` in `field` as the author typing it would, so the component
 * that owns the field hears it through its own change handler: the value is
 * set through the element's own setter, which the framework watches, then an
 * input event is sent.
 */
function typeInto(field: HTMLInputElement, text: string): void {
  const view = field.ownerDocument.defaultView;
  if (view === null) return;
  const value = Object.getOwnPropertyDescriptor(
    view.HTMLInputElement.prototype,
    "value"
  );
  // The setter is called on the field itself, never detached from it.
  if (value?.set === undefined) return;
  value.set.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * The typing of the popup's text fields: `follow` goes on the content,
 * `putBack` answers whether Escape in `target` put typed text back, and
 * `forget` drops the typing a field's own edit has just put back.
 */
function useTypedText(): {
  readonly follow: {
    readonly onFocusCapture: React.FocusEventHandler<HTMLDivElement>;
    readonly onInputCapture: React.FormEventHandler<HTMLDivElement>;
    readonly onKeyDown: React.KeyboardEventHandler<HTMLDivElement>;
  };
  readonly putBack: (target: EventTarget | null) => boolean;
  readonly forget: (target: EventTarget | null) => void;
} {
  const fields = React.useRef(new WeakMap<HTMLInputElement, Typing>());
  const begin = (field: HTMLInputElement): void => {
    fields.current.set(field, { before: field.value, typed: undefined });
  };
  return {
    follow: {
      onFocusCapture: event => {
        if (isTextField(event.target)) begin(event.target);
      },
      onInputCapture: event => {
        const field = event.target;
        if (!isTextField(field)) return;
        if (!fields.current.has(field)) begin(field);
        const typing = fields.current.get(field);
        if (typing !== undefined) typing.typed = field.value;
      },
      // Enter finishes what was typed: Escape after it has nothing to put
      // back. Heard as the key bubbles, after the field's own Enter has run.
      // An Enter that only confirms an input method's letters finishes
      // nothing, so what was there before stays what Escape puts back.
      onKeyDown: event => {
        const field = event.target;
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" && isTextField(field)) begin(field);
      },
    },
    putBack: target => {
      if (!isTextField(target)) return false;
      const typing = fields.current.get(target);
      if (typing?.typed === undefined) return false;
      // Moved since the last keystroke by something else: no typing left.
      if (target.value !== typing.typed || typing.typed === typing.before) {
        return false;
      }
      const { before } = typing;
      typeInto(target, before);
      fields.current.set(target, { before, typed: undefined });
      return true;
    },
    forget: target => {
      if (!isTextField(target)) return;
      const typing = fields.current.get(target);
      if (typing !== undefined) typing.typed = undefined;
    },
  };
}

/** One opening's steps, as a press outside reaches them. */
interface OpeningSteps {
  /** Join what this opening wrote into one step, now. */
  readonly join: () => void;
  /** Mark the history again, where a join left the popup open. */
  readonly resume: () => void;
}

/**
 * A press outside the popup that ends in its click, heard as that click
 * begins: before the control pressed runs its own, and before the popup
 * closes, which it does once the click has reached the page.
 *
 * Only what the popup itself would close for. The press began outside the
 * popup's React tree, so a press in a menu or list it draws in a layer of its
 * own is inside, and a press while such a layer is open only closes the
 * layer. It ended in a click, so a press let go elsewhere, a touch that
 * scrolled, or a context menu is none. And no part of it was stopped on its
 * way up the page, which is how the popup tells an overlay above the page (a
 * browser extension's) from the page itself. A press the popup does not close
 * for is not heard here either.
 *
 * Armed on the next turn, as the popup's own outside press is, so the press
 * that opened it is not one.
 */
function usePressOutside(
  content: HTMLDivElement | null,
  inside: React.RefObject<boolean>,
  pressed: (event: PointerEvent) => void
): void {
  const latest = React.useRef(pressed);
  React.useEffect(() => {
    latest.current = pressed;
  });
  React.useEffect(() => {
    const owner = content?.ownerDocument;
    const view = owner?.defaultView;
    if (owner === undefined || view === null || view === undefined) return;
    // The press under way, when it began outside, and the parts of it seen
    // going down the page and not yet coming back up.
    let press: PointerEvent | null = null;
    const unreturned = new Set<string>();
    const begins = (): void => {
      inside.current = false;
      press = null;
      unreturned.clear();
    };
    const began = (event: PointerEvent): void => {
      // Not while a layer above the popup (a list it drew, open) takes the
      // page's presses: that press closes the layer, and the popup stays.
      // The popup is then drawn with no pointer events of its own, which is
      // how its dismissal tells the same thing.
      const below = content?.style.pointerEvents === "none";
      if (!inside.current && !below && event.button === 0) press = event;
      inside.current = false;
    };
    // A press that ends without its click (a touch that scrolls, a context
    // menu) is over, so a later click from the keyboard is not its end.
    const abandoned = (): void => {
      press = null;
    };
    const down = (event: Event): void => {
      if (press !== null) unreturned.add(event.type);
    };
    const up = (event: Event): void => {
      unreturned.delete(event.type);
    };
    const clicks = (): void => {
      const outside = press;
      press = null;
      if (outside !== null && unreturned.size === 0) latest.current(outside);
    };
    const parts = [
      "pointerup",
      "mousedown",
      "mouseup",
      "touchstart",
      "touchend",
    ] as const;
    const endings = ["pointercancel", "contextmenu", "keydown"] as const;
    const armed = view.setTimeout(() => {
      owner.addEventListener("pointerdown", begins, true);
      owner.addEventListener("pointerdown", began);
      for (const part of parts) {
        owner.addEventListener(part, down, true);
        owner.addEventListener(part, up);
      }
      for (const ending of endings) {
        owner.addEventListener(ending, abandoned, true);
      }
      owner.addEventListener("click", clicks, true);
    }, 0);
    return () => {
      view.clearTimeout(armed);
      owner.removeEventListener("pointerdown", begins, true);
      owner.removeEventListener("pointerdown", began);
      for (const part of parts) {
        owner.removeEventListener(part, down, true);
        owner.removeEventListener(part, up);
      }
      for (const ending of endings) {
        owner.removeEventListener(ending, abandoned, true);
      }
      owner.removeEventListener("click", clicks, true);
    };
  }, [content, inside]);
}

/**
 * The history's steps for one opening of the popup: marked as its content
 * mounts, and joined as it closes, once. Drawn inside the content, so it
 * lives exactly as long as one opening does. A content kept mounted through
 * a closing animation is joined as it is marked closed (`data-state`), not
 * when the animation ends, so an edit made just after closing is a step of
 * its own.
 */
function OneStep({
  content,
  steps: handle,
}: {
  content: React.RefObject<HTMLDivElement | null>;
  /** Where the popup reaches this opening's steps from a press outside. */
  steps: React.RefObject<OpeningSteps | null>;
}): null {
  const steps = React.useContext(BlockPopupSteps);
  const latest = React.useRef(steps);
  latest.current = steps;
  // Marked before anything in the popup can write: a layout effect, which
  // runs before the author can press anything in it.
  const mark = React.useRef<StepsMark | null>(null);
  const join = React.useCallback((): void => {
    if (mark.current !== null) latest.current?.joinSince(mark.current);
    mark.current = null;
  }, []);
  React.useLayoutEffect(() => {
    mark.current = latest.current?.mark() ?? null;
    return join;
  }, [join]);
  // A press outside joins at once; a popup still open after it (a press
  // that ended in no click) marks again at the next thing done inside it.
  React.useLayoutEffect(() => {
    handle.current = {
      join,
      resume: () => {
        mark.current ??= latest.current?.mark() ?? null;
      },
    };
    return () => {
      handle.current = null;
    };
  }, [handle, join]);
  // The content's own element is attached after this, so it is watched from
  // a passive effect.
  React.useEffect(() => {
    const node = content.current;
    const view = node?.ownerDocument.defaultView;
    if (node === null || node === undefined) return;
    if (view === null || view === undefined) return;
    // Closing joins; opening again before the closing animation ends keeps
    // the same element, so it is marked again here rather than on mount.
    const watch = new view.MutationObserver(() => {
      const state = node.getAttribute("data-state");
      if (state === "closed") join();
      else if (state === "open" && mark.current === null) {
        mark.current = latest.current?.mark() ?? null;
      }
    });
    watch.observe(node, { attributes: true, attributeFilter: ["data-state"] });
    return () => watch.disconnect();
  }, [content, join]);
  return null;
}

/**
 * The builder's popup content for a popup that edits a block: the props of
 * {@link BuilderPopoverContent}, with the rule above kept around the caller's
 * own close handlers, which still run. @experimental
 */
export const BlockPopoverContent: React.ForwardRefExoticComponent<
  BlockPopoverContentProps & React.RefAttributes<HTMLDivElement>
> = React.forwardRef<HTMLDivElement, BlockPopoverContentProps>(
  function BlockPopoverContent(
    {
      onEscapeKeyDown,
      onPointerDownOutside,
      onFocusOutside,
      onFocusCapture,
      onInputCapture,
      onKeyDown,
      onKeyDownCapture,
      onPointerDownCapture,
      onPressOutside,
      children,
      ...props
    },
    forwardedRef
  ) {
    const content = React.useRef<HTMLDivElement | null>(null);
    // The element as well, so the outside press is heard once it is there:
    // the content attaches after this renders.
    const [element, setElement] = React.useState<HTMLDivElement | null>(null);
    const typed = useTypedText();
    const steps = React.useRef<OpeningSteps | null>(null);
    // Set as a press inside the popup's React tree passes through it, and
    // read as the press reaches the document.
    const inside = React.useRef(false);
    usePressOutside(element, inside, event => {
      // The popup's own edit first, then whatever its fields still hold,
      // then its steps joined: all before the control pressed writes.
      onPressOutside?.(event);
      finishTyping(content.current);
      steps.current?.join();
    });
    const ref = React.useCallback(
      (node: HTMLDivElement | null): void => {
        content.current = node;
        setElement(node);
        if (typeof forwardedRef === "function") forwardedRef(node);
        else if (forwardedRef !== null) forwardedRef.current = node;
      },
      [forwardedRef]
    );
    return (
      <BuilderPopoverContent
        {...props}
        ref={ref}
        onPointerDownCapture={event => {
          inside.current = true;
          steps.current?.resume();
          onPointerDownCapture?.(event);
        }}
        onFocusCapture={event => {
          steps.current?.resume();
          typed.follow.onFocusCapture(event);
          onFocusCapture?.(event);
        }}
        onKeyDownCapture={event => {
          steps.current?.resume();
          onKeyDownCapture?.(event);
        }}
        onInputCapture={event => {
          typed.follow.onInputCapture(event);
          onInputCapture?.(event);
        }}
        onKeyDown={event => {
          onKeyDown?.(event);
          typed.follow.onKeyDown(event);
        }}
        onEscapeKeyDown={event => {
          // Mid-composition, the key belongs to the input method.
          if (event.isComposing) {
            event.preventDefault();
            return;
          }
          const origin = isElement(event.target) ? event.target : null;
          // The innermost thing first: typing put back, the popup still open.
          // A field with an edit of its own answers for itself; only a field
          // without one has its typing put back here.
          const own = escapeFieldEdit(origin);
          if (own === "put-back") typed.forget(origin);
          if (own === "put-back" || (own === "none" && typed.putBack(origin))) {
            event.preventDefault();
            return;
          }
          finishTyping(content.current);
          onEscapeKeyDown?.(event);
        }}
        onPointerDownOutside={event => {
          onPointerDownOutside?.(event);
          // Finished before the popup goes. The press's click has finished
          // it already (`usePressOutside`); a press that ended in none, which
          // closes the popup at once, has not.
          if (!event.defaultPrevented) finishTyping(content.current);
        }}
        onFocusOutside={event => {
          onFocusOutside?.(event);
          if (!event.defaultPrevented) finishTyping(content.current);
        }}
      >
        {children}
        <OneStep content={content} steps={steps} />
      </BuilderPopoverContent>
    );
  }
);
