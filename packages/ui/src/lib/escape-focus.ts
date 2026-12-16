import * as React from "react";
import { flushSync } from "react-dom";

/**
 * Escape closes a layer (a menu, a popover, a select's list, a dialog) and
 * gives the focus back at once, not from Radix's timer.
 *
 * Radix returns the focus from its focus scope's unmount timer
 * (`setTimeout(0)`), run after the layer is gone, and until it runs nothing
 * holds the focus: a key pressed in that gap reaches the page's body, and an
 * editor that reads "nothing focused" as "on the page" acts on it there. The
 * layers here settle the focus while the Escape is still being handled:
 *
 * - once the layer has closed. The settling waits for the Escape to reach
 *   the document's root element, after Radix has asked the layer's owner to
 *   close, and applies that close first (`flushSync`; in a browser it has
 *   been applied already). A modal layer's focus trap is let go only then,
 *   so the focus is never sent out and pulled back in; and a controlled
 *   layer whose owner keeps it open keeps its focus.
 * - where the layer would put it. The caller's own close focus
 *   (`onCloseAutoFocus`), when it has one, is asked now instead of later;
 *   where it keeps Radix's default, or has no handler, the focus goes to the
 *   trigger that opened the layer (WAI-ARIA APG: Escape returns focus to the
 *   element that opened it).
 *
 * It is left as it was, to Radix's own return, when:
 *
 * - the caller keeps the Escape (`preventDefault` in its `onEscapeKeyDown`);
 * - the layer had already closed: an Escape pressed while it is still drawn
 *   on its way out (a closing animation) is not a second close;
 * - the focus is already somewhere else by then, put there on purpose (by
 *   the caller's Escape, or its owner as it closed). The focus still inside
 *   the layer, or on nothing at all, is the layer's to place;
 * - the page around the layer is still hidden from assistive technology: a
 *   modal layer drawn on its way out keeps the rest of the page
 *   `aria-hidden` until it is gone, and focus is not put inside content a
 *   screen reader is told to skip;
 * - no trigger is found (`findTrigger`) and the caller has no close focus of
 *   its own.
 *
 * The move is the Escape's own, not the author leaving the layer: the
 * caller's "outside" handlers do not hear it, and it does not close the layer
 * a second time. Once the focus is settled, Radix's late return does nothing,
 * so a focus the next key has moved on since is not pulled back, and the
 * caller's close focus runs once per close. A layer opened again before
 * that return came (during its closing animation) forgets the settling, so
 * its next close is handled afresh.
 */

/**
 * What the layer's content takes about closing, as Radix names it. Written
 * as methods, whose parameters are compared both ways, so each layer's own
 * event types (Radix's custom "outside" events) fit; none reads `this`.
 */
interface LayerCloseHandlers {
  onEscapeKeyDown?(this: void, event: KeyboardEvent): void;
  onCloseAutoFocus?(this: void, event: Event): void;
  onFocusOutside?(this: void, event: Event): void;
  onInteractOutside?(this: void, event: Event): void;
}

/** How a layer differs from the others, where it does. */
interface EscapeFocusOptions {
  /**
   * Whether the content takes "outside" handlers. Radix's select list keeps
   * every focus outside it from closing it, and takes none.
   */
  outside?: boolean;
  /** Give the focus back without scrolling, as Radix's select list does. */
  preventScroll?: boolean;
}

/**
 * The trigger as Radix ties it to its content: the one element saying it
 * controls the content (`aria-controls`, set only while the layer is open),
 * so a menu a caller relabelled still finds its own button. A content whose
 * id a caller replaced is named by none, and is left to Radix.
 */
function findTrigger(content: HTMLElement): HTMLElement | null {
  const id = content.id;
  if (id === "") return null;
  for (const element of content.ownerDocument.querySelectorAll(
    "[aria-controls]"
  )) {
    if (element.getAttribute("aria-controls") !== id) continue;
    if (content.contains(element)) continue;
    return isFocusable(element) ? element : null;
  }
  return null;
}

/** An element `focus()` can be called on, from any window. */
function isFocusable(element: Element): element is HTMLElement {
  return "focus" in element && typeof element.focus === "function";
}

/** The layer is open: its owner kept it so, or has not closed it yet. */
function isOpen(content: HTMLElement): boolean {
  return content.isConnected && content.getAttribute("data-state") === "open";
}

/** Nothing else holds the focus: it is in the layer, or on nothing at all. */
function focusIsTheLayers(content: HTMLElement): boolean {
  const doc = content.ownerDocument;
  const active = doc.activeElement;
  return active === null || active === doc.body || content.contains(active);
}

/** Inside content marked hidden from assistive technology. */
const isHidden = (element: Element): boolean =>
  element.closest('[aria-hidden="true"]') !== null;

/**
 * The page around a layer that is still drawn is hidden: a modal layer marks
 * everything beside it (`hideOthers`, which leaves `data-aria-hidden`) until
 * it is gone. Read at the trigger where there is one, so a layer inside
 * another modal one is judged by where its own focus would go.
 */
function pageStillHidden(
  content: HTMLElement,
  trigger: HTMLElement | null
): boolean {
  if (!content.isConnected) return false;
  if (trigger !== null) return isHidden(trigger);
  return Array.from(content.ownerDocument.body.children).some(
    child =>
      !child.contains(content) &&
      child.hasAttribute("data-aria-hidden") &&
      isHidden(child)
  );
}

/**
 * The event a layer's close focus is asked with, as Radix's focus scope
 * makes it: cancelable, so `preventDefault` says "I placed it".
 */
function closeFocusEvent(content: HTMLElement): Event {
  const view = content.ownerDocument.defaultView;
  const Custom = view === null ? CustomEvent : view.CustomEvent;
  return new Custom("focusScope.autoFocusOnUnmount", {
    bubbles: false,
    cancelable: true,
  });
}

/**
 * Call `forget` once `content`, still drawn as it closes, opens again: the
 * close it was settled for then never reaches Radix's late return. Returns
 * the watch's end.
 */
function watchReopening(content: HTMLElement, forget: () => void): () => void {
  const view = content.ownerDocument.defaultView;
  if (view === null || !content.isConnected) return () => undefined;
  const watch = new view.MutationObserver(() => {
    if (content.getAttribute("data-state") !== "open") return;
    watch.disconnect();
    forget();
  });
  watch.observe(content, { attributes: true, attributeFilter: ["data-state"] });
  return () => watch.disconnect();
}

/** Hand a node to a ref of either kind; what a callback ref returns. */
function assignRef<T>(ref: React.Ref<T> | undefined, node: T | null) {
  if (typeof ref === "function") return ref(node);
  if (ref !== null && ref !== undefined) ref.current = node;
  return undefined;
}

/**
 * The content's close handlers and ref, for a layer whose Escape gives the
 * focus back at once: hand `ref` and `props` to Radix's content in place of
 * the caller's, whose handlers and ref still run. `props` is the caller's,
 * with the close handlers replaced.
 */
export function useEscapeFocus<
  P extends LayerCloseHandlers,
  T extends HTMLElement,
>(
  props: P,
  forwarded: React.Ref<T> | undefined,
  options: EscapeFocusOptions = {}
): { ref: React.RefCallback<T>; props: P } {
  const { outside = true, preventScroll = false } = options;
  const {
    onEscapeKeyDown,
    onCloseAutoFocus,
    onFocusOutside,
    onInteractOutside,
    ...rest
  } = props;
  const contentRef = React.useRef<T | null>(null);
  // Set while the focus is placed: the move out of the layer is the
  // Escape's, not the author leaving it.
  const placing = React.useRef(false);
  // Set by an Escape that settled the focus, until Radix's late return:
  // whether the focus was placed, so that return must do nothing.
  const settled = React.useRef<{ placed: boolean } | null>(null);
  // The end of the watch for the layer opening again before that return.
  const unwatch = React.useRef<() => void>(() => undefined);

  const forget = React.useCallback((): void => {
    unwatch.current();
    unwatch.current = () => undefined;
    settled.current = null;
  }, []);

  const ref = React.useCallback(
    (node: T | null) => {
      contentRef.current = node;
      const detach = assignRef(forwarded, node);
      if (typeof detach !== "function") return undefined;
      // A React 19 callback ref's own detach work, kept: React runs it
      // instead of handing the ref a null.
      return () => {
        contentRef.current = null;
        detach();
      };
    },
    [forwarded]
  );

  const settle = React.useCallback(
    (layer: T, trigger: HTMLElement | null): void => {
      // The close Radix has just asked for, applied before anything is read:
      // a modal layer's trap lets go only once it is.
      flushSync(() => undefined);
      if (isOpen(layer) || !focusIsTheLayers(layer)) return;
      if (pageStillHidden(layer, trigger)) return;
      placing.current = true;
      try {
        let placed = false;
        if (onCloseAutoFocus !== undefined) {
          const event = closeFocusEvent(layer);
          onCloseAutoFocus(event);
          placed = event.defaultPrevented;
        }
        if (!placed && trigger?.isConnected === true) {
          trigger.focus({ preventScroll });
          placed = trigger.ownerDocument.activeElement === trigger;
        }
        // The caller's close focus has been asked, so it is not asked again
        // when Radix's return comes, whether or not it placed the focus.
        if (placed || onCloseAutoFocus !== undefined) {
          settled.current = { placed };
          unwatch.current = watchReopening(layer, forget);
        }
      } finally {
        placing.current = false;
      }
    },
    [onCloseAutoFocus, preventScroll, forget]
  );

  const escape = React.useCallback(
    (event: KeyboardEvent): void => {
      onEscapeKeyDown?.(event);
      const layer = contentRef.current;
      // Already closed and still drawn on its way out: not a close of its own.
      if (layer === null || !isOpen(layer)) return;
      forget();
      const target = event.target;
      if (event.defaultPrevented) return;
      if (target === null || !("ownerDocument" in target)) return;
      const root = (target as Node).ownerDocument?.documentElement;
      if (root === null || root === undefined) return;
      // Found now: a trigger says it controls the layer only while it is open.
      const trigger = findTrigger(layer);
      // Radix asks the owner to close the layer after this returns, still in
      // this listener on the document; the Escape then reaches the root
      // element, where the close is applied and the focus settled.
      const atRoot = (next: Event): void => {
        root.removeEventListener("keydown", atRoot, true);
        if (next === event) settle(layer, trigger);
      };
      root.addEventListener("keydown", atRoot, true);
    },
    [onEscapeKeyDown, forget, settle]
  );

  const focusOutside = React.useCallback(
    (event: Event): void => {
      if (placing.current) event.preventDefault();
      else onFocusOutside?.(event);
    },
    [onFocusOutside]
  );

  const interactOutside = React.useCallback(
    (event: Event): void => {
      if (!placing.current) onInteractOutside?.(event);
    },
    [onInteractOutside]
  );

  const closeAutoFocus = React.useCallback(
    (event: Event): void => {
      const last = settled.current;
      forget();
      if (last === null) onCloseAutoFocus?.(event);
      else if (last.placed) event.preventDefault();
    },
    [onCloseAutoFocus, forget]
  );

  // Ended with the layer, should it go before Radix's return came.
  React.useEffect(() => forget, [forget]);

  const handlers = outside
    ? {
        onEscapeKeyDown: escape,
        onCloseAutoFocus: closeAutoFocus,
        onFocusOutside: focusOutside,
        onInteractOutside: interactOutside,
      }
    : { onEscapeKeyDown: escape, onCloseAutoFocus: closeAutoFocus };
  // The caller's props with its close handlers replaced by these, which call
  // the caller's in turn.
  return { ref, props: { ...rest, ...handlers } as P };
}
