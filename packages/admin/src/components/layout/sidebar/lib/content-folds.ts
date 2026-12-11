/**
 * Which of the Content panel's headings the person folded, kept for them on
 * the server so every device draws the panel as they left it.
 *
 * The folds are the person's preferences (`useMyPreferences`), which a fresh
 * tab has from the startup request, with the menu, before the panel draws.
 * Until they answer, the panel's frame (the menu the device remembers) draws
 * the folds the server last answered on this device. A fold is drawn at once
 * and kept behind it.
 *
 * The device's own folds of before the server kept them are forgotten once
 * and never read: the next fold keeps them on the server.
 *
 * @module components/layout/sidebar/lib/content-folds
 */
import { useCallback, useEffect, useMemo } from "react";

import {
  preferencesAnsweredOnDevice,
  useChangeMyPreferences,
  useDrawnPreferences,
  useMyPreferences,
} from "@admin/hooks/queries/useMyPreferences";
import { forgetHeldPreference } from "@admin/lib/device-memory/device-memory";

/** Where the device alone kept the folds, before the server kept them. */
const DEVICE_FOLDS_KEY = "nextly:admin:content-panel-folds";

/** The fold key of a heading: `collections`, `singles` or `group:<slug>`. */
export function groupFoldKey(slug: string): string {
  return `group:${slug}`;
}

let deviceFoldsForgotten = false;

/** Forget the folds the device alone kept, once per page. */
function forgetDeviceFolds(): void {
  if (deviceFoldsForgotten) return;
  deviceFoldsForgotten = true;
  forgetHeldPreference(DEVICE_FOLDS_KEY);
}

export interface ContentFolds {
  isFolded: (key: string) => boolean;
  toggle: (key: string) => void;
}

/**
 * The panel's folds: what this page draws of the person's preferences, or
 * until they answer the last the server answered on this device. Reads
 * nothing itself, so the frame drawn before the session is known can draw
 * them; the panel's own read brings the answer. A toggle is drawn at once and
 * kept on the server.
 */
export function useContentFolds(): ContentFolds {
  const preferences = useMyPreferences({ read: false });
  const change = useChangeMyPreferences();
  const drawn = useDrawnPreferences();
  const answered = preferences.data?.contentFolds;

  useEffect(() => {
    forgetDeviceFolds();
  }, []);

  const folded = useMemo(
    () => new Set(answered ?? preferencesAnsweredOnDevice()?.contentFolds),
    [answered]
  );
  const toggle = useCallback(
    (key: string) => {
      // From what this page draws now, not this render's set, so two quick
      // toggles both apply.
      const now =
        drawn()?.contentFolds ??
        preferencesAnsweredOnDevice()?.contentFolds ??
        [];
      change({ contentFolds: { [key]: !now.includes(key) } });
    },
    [change, drawn]
  );
  const isFolded = useCallback((key: string) => folded.has(key), [folded]);
  return { isFolded, toggle };
}
