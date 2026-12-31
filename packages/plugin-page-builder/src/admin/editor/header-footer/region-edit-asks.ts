/**
 * What is asked of in-place editing from outside the editor's body, by a
 * header & footer's id: to start editing its area once the canvas draws it
 * (a page's new header, made from its "Header & footer" menu, is edited at
 * once), or to end the editing of it (one deleted while it is edited).
 *
 * Its own module, free of the editing itself, so the page's menu and the
 * Pages panel can ask without importing the editor, which imports them. The
 * builder open here carries the asks out (`useRegionAsks` in
 * `region-editing.tsx`).
 *
 * @module admin/editor/header-footer/region-edit-asks
 */
import type { RegionArea } from "@nextlyhq/blocks-engine";
import { useSyncExternalStore } from "react";

/** One ask of in-place editing. */
export type RegionAsk =
  | { readonly kind: "edit"; readonly setId: string; readonly area: RegionArea }
  | { readonly kind: "end"; readonly setId: string };

/**
 * The one ask waiting, and who listens for it; and the header & footer whose
 * region is edited in place now, if any.
 */
const asks: {
  current: RegionAsk | null;
  editing: string | undefined;
  readonly listeners: Set<() => void>;
} = { current: null, editing: undefined, listeners: new Set() };

function setAsk(ask: RegionAsk | null): void {
  asks.current = ask;
  for (const listener of asks.listeners) listener();
}

function subscribe(listener: () => void): () => void {
  asks.listeners.add(listener);
  return () => asks.listeners.delete(listener);
}

/** Start editing `area` of header & footer `setId` once the canvas draws it. */
export function askToEditRegion(setId: string, area: RegionArea): void {
  setAsk({ kind: "edit", setId, area });
}

/** End the in-place editing of header & footer `setId`, if it is edited. */
export function askToEndRegionEditing(setId: string): void {
  setAsk({ kind: "end", setId });
}

/** Drop an edit asked of `setId` that has not started: it was taken back. */
export function forgetRegionEditAsk(setId: string): void {
  if (asks.current?.setId === setId) setAsk(null);
}

/** Whether a region of header & footer `setId` is edited in place now. */
export function isEditingRegionOf(setId: string): boolean {
  return asks.editing === setId;
}

/** The ask waiting, read by the builder that carries it out. */
export function useRegionAsk(): RegionAsk | null {
  return useSyncExternalStore(
    subscribe,
    () => asks.current,
    () => null
  );
}

/** The ask is carried out, or answered as nothing to do. */
export function clearRegionAsk(): void {
  setAsk(null);
}

/** Which header & footer's region the builder edits now, if any. */
export function setEditedRegionSet(setId: string | undefined): void {
  asks.editing = setId;
}
