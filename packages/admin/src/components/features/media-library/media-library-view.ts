/**
 * Which view of the library is on screen: every item, or one of the views
 * beside the folders (images missing alt text, items nothing uses). Shared by
 * the sidebar, which picks it, and the library, which lists it; a folder
 * picked in either clears it, since a view spans every folder.
 */

import { useCallback, useState, useSyncExternalStore } from "react";

import {
  recallPreference,
  rememberPreference,
} from "@admin/lib/device-memory/device-memory";
import type { MediaLibraryView } from "@admin/types/media";

let current: MediaLibraryView | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot(): MediaLibraryView | null {
  return current;
}

/**
 * The view on screen, or `null` for every item, read outside React (by
 * Media's first page, asked before the screen is mounted).
 */
export function mediaLibraryView(): MediaLibraryView | null {
  return current;
}

/** Show a view, or every item (`null`). */
export function setMediaLibraryView(view: MediaLibraryView | null): void {
  if (view === current) return;
  current = view;
  for (const listener of listeners) listener();
}

/** The view on screen, or `null` for every item. */
export function useMediaLibraryView(): MediaLibraryView | null {
  return useSyncExternalStore(subscribe, snapshot, () => null);
}

/** What each view is called, on its row and above its items. */
export const MEDIA_LIBRARY_VIEW_LABELS: Record<MediaLibraryView, string> = {
  "missing-alt": "Missing alt text",
  unused: "Unused",
};

/**
 * Where the person's choice of grid or list is kept on this device, read by
 * Media itself and by the outline drawn while its screen loads, so both
 * draw the same view.
 */
export const MEDIA_VIEW_MODE_KEY = "nextly:admin:media:view-mode";

/** The views Media draws its items in; the grid is the default. */
export type MediaViewMode = "grid" | "list";

/** Whether a kept value is one of the views. */
const isMediaViewMode = (value: string): value is MediaViewMode =>
  value === "grid" || value === "list";

/**
 * The view kept on this device, or the grid where none (or no valid one) is.
 * The one answer Media and its loading outline both draw from, so they never
 * draw different views.
 */
export function keptMediaViewMode(): MediaViewMode {
  try {
    // Through the device memory, which reads storage that throws as nothing.
    const kept = recallPreference(MEDIA_VIEW_MODE_KEY);
    return kept !== null && isMediaViewMode(kept) ? kept : "grid";
  } catch {
    return "grid";
  }
}

/**
 * Media's view, read in its first render from {@link keptMediaViewMode}, so
 * the kept view is drawn first and never swapped in after the other, and
 * kept on this device when the person chooses one. Media is drawn only in the
 * browser, after the admin has hydrated, so reading storage here is safe.
 */
export function useMediaViewMode(): [
  MediaViewMode,
  (next: MediaViewMode) => void,
] {
  const [view, setView] = useState<MediaViewMode>(keptMediaViewMode);
  const choose = useCallback((next: MediaViewMode) => {
    setView(next);
    try {
      // Kept through the device memory, which keeps nothing where the site
      // turned remembering off.
      rememberPreference(MEDIA_VIEW_MODE_KEY, next);
    } catch {
      // Not kept: the view still changes on screen.
    }
  }, []);
  return [view, choose];
}
