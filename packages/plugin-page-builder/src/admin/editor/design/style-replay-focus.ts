"use client";

/**
 * Keeping the keyboard's place across a style step's undo or redo.
 *
 * While a style step replays, the surface holding a copy of the style is
 * inert, which takes the focus from the control the author was on, and
 * then remounts, which replaces that control. An author who pressed the
 * Undo key in the Design panel would otherwise be left on the page itself,
 * to start again from the top. So where the focus was inside the surface
 * is remembered as it moves, and once the surface is back, the focus goes
 * to the same control: found by the variable or colour it stands for,
 * else by its role and name, else the control now in its place, else the
 * surface's first control.
 *
 * The focus is put back only when it was inside the surface as the step
 * began and has landed nowhere since (the page itself): an author who
 * pressed the top bar's Undo, or moved on while the step replayed, keeps
 * the focus where it is.
 *
 * @module admin/editor/design/style-replay-focus
 */
import { useCallback, useEffect, useRef } from "react";

/** The attributes a control is known by across a remount, in order. */
const IDENTITY_ATTRIBUTES = [
  "data-variable-key",
  "data-colour-identity",
] as const;

/** What the keyboard can stop on. */
const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Where the focus was inside a surface, told in terms that outlive it. */
interface FocusPlace {
  readonly identity: readonly [string, string] | undefined;
  readonly role: string;
  readonly name: string;
  /** Its place among the surface's controls. */
  readonly index: number;
}

/** A control's role: its stated one, else its element's. */
function roleOf(element: Element): string {
  return element.getAttribute("role") ?? element.tagName.toLowerCase();
}

/** A control's name as an author hears it: its label, else its text. */
function nameOf(element: Element): string {
  return (
    element.getAttribute("aria-label") ??
    element.textContent ??
    ""
  ).trim();
}

function controlsIn(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)];
}

function placeOf(root: Element, element: Element): FocusPlace {
  const attribute = IDENTITY_ATTRIBUTES.find(name =>
    element.hasAttribute(name)
  );
  return {
    identity:
      attribute === undefined
        ? undefined
        : [attribute, element.getAttribute(attribute) ?? ""],
    role: roleOf(element),
    name: nameOf(element),
    index: controlsIn(root).indexOf(element as HTMLElement),
  };
}

/** The control standing for `place` in the surface as it is now. */
function controlFor(root: Element, place: FocusPlace): HTMLElement | undefined {
  const controls = controlsIn(root);
  const [attribute, value] = place.identity ?? [];
  const same =
    (attribute === undefined
      ? undefined
      : controls.find(each => each.getAttribute(attribute) === value)) ??
    controls.find(
      each =>
        place.identity === undefined &&
        roleOf(each) === place.role &&
        nameOf(each) === place.name
    );
  if (same !== undefined) return same;
  if (controls.length === 0) return undefined;
  return controls[Math.min(Math.max(place.index, 0), controls.length - 1)];
}

/** Whether the focus is on nothing an author chose: the page itself. */
function focusIsLost(document: Document): boolean {
  const active = document.activeElement;
  return active === null || active === document.body;
}

/**
 * Remembers where the focus is inside the surface, and puts it back after
 * a replay. Hands back the ref for the surface's element, which is
 * replaced on each remount, and is told when the replay is over
 * (`settling` turning false, or a new `revision`).
 */
export function useFocusKeptAcrossReplay(
  revision: number | string,
  settling: boolean
): (element: HTMLElement | null) => void {
  const surface = useRef<HTMLElement | null>(null);
  const place = useRef<FocusPlace | undefined>(undefined);

  // Kept as the focus moves: inside the surface, where; anywhere else, no
  // place, so a focus that left the surface is never brought back. Focus
  // taken by the surface going inert lands on the page and moves nothing.
  useEffect(() => {
    const document = surface.current?.ownerDocument ?? globalThis.document;
    const seen = (event: FocusEvent): void => {
      const root = surface.current;
      const target = event.target;
      place.current =
        root !== null && target instanceof Element && root.contains(target)
          ? placeOf(root, target)
          : undefined;
    };
    document.addEventListener("focusin", seen);
    return () => document.removeEventListener("focusin", seen);
  }, []);

  // Once the replay is over, one frame on, the focus goes back where it
  // was, if it is still on the page itself.
  useEffect(() => {
    if (settling || place.current === undefined) return;
    const root = surface.current;
    const document = root?.ownerDocument;
    if (root === null || document === undefined) return;
    const frame = requestAnimationFrame(() => {
      const kept = place.current;
      if (kept === undefined || !focusIsLost(document)) return;
      controlFor(root, kept)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [revision, settling]);

  return useCallback((element: HTMLElement | null) => {
    surface.current = element;
    // A surface drawn with the focus already inside it: that place counts.
    const active = element?.ownerDocument.activeElement;
    if (
      element !== null &&
      active instanceof Element &&
      element.contains(active)
    ) {
      place.current = placeOf(element, active);
    }
  }, []);
}
