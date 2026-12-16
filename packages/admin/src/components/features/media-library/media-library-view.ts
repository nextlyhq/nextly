/**
 * Which view of the library is on screen: every item, or one of the views
 * beside the folders (images missing alt text, items nothing uses). Shared by
 * the sidebar, which picks it, and the library, which lists it; a folder
 * picked in either clears it, since a view spans every folder.
 */

import {
  isCancelledError,
  type QueryClient,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import {
  hasDrawnAnAnswer,
  onAnswerDrawn,
  preferencesAnsweredOnDevice,
  preferencesFromStartup,
  useChangeMyPreferences,
  useMyPreferences,
} from "@admin/hooks/queries/useMyPreferences";
import {
  deviceMemorySession,
  forgetHeldPreference,
  onDeviceMemoryChange,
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
 * Where a device alone kept the person's choice of grid or list, before the
 * server kept it with their other preferences. Never read again: forgotten
 * whenever Media opens, so the person's choice is the server's.
 */
const MEDIA_VIEW_MODE_KEY = "nextly:admin:media:view-mode";

/** The views Media draws its items in; the grid is the default. */
export type MediaViewMode = "grid" | "list";

/**
 * Whether Media's loading outline takes the shape of the view the server last
 * answered on this device for the person. On, the outline keeps the shape of
 * their view while their session is confirmed, and a device that kept nothing
 * (a new browser, or after signing out) draws the neutral outline, so nobody
 * sees the grid before their list. A view changed on another device since
 * shows its old shape until then; off, the outline is always neutral, at the
 * cost of the shape on a person's usual device. Media's own view is the
 * server's either way.
 */
const MEDIA_OUTLINE_FROM_DEVICE_COPY = true;

/** The view the server last answered on this device for the person, if any. */
function viewKeptOnDevice(): MediaViewMode | undefined {
  return preferencesAnsweredOnDevice()?.mediaView;
}

/**
 * The view Media's loading outline draws while the session is confirmed, or
 * `undefined` for the neutral outline, which draws neither view
 * (`MEDIA_OUTLINE_FROM_DEVICE_COPY`). Media's own wait draws the same view's
 * shape, so the view never changes between the two.
 */
export function outlinedMediaView(): MediaViewMode | undefined {
  return MEDIA_OUTLINE_FROM_DEVICE_COPY ? viewKeptOnDevice() : undefined;
}

/**
 * The view known for the person, in the order Media trusts them: the server's
 * answer the page has drawn, else the startup request's, else (once their
 * preferences could not be read) the view kept on this device or the grid.
 * `undefined` while none is known, so Media waits rather than guess. The
 * startup answer is read only when no confirmed view came.
 */
function knownMediaView(
  queryClient: QueryClient,
  {
    confirmed,
    unread,
  }: { confirmed: MediaViewMode | undefined; unread: boolean }
): MediaViewMode | undefined {
  if (confirmed !== undefined) return confirmed;
  const fromStartup = preferencesFromStartup(queryClient)?.mediaView;
  if (fromStartup !== undefined) return fromStartup;
  return unread ? (viewKeptOnDevice() ?? "grid") : undefined;
}

/**
 * Media's view, kept for the person on the server with their other
 * preferences (`useMyPreferences`), so it follows them to any device.
 *
 * It is the view this page draws of their preferences: the server's answer,
 * or a choice made here, drawn at once and sent behind it. Preferences the page
 * drew ahead of any answer (another preference changed before the first read
 * answered) do not count: their view was never the server's. In the render made
 * as the session is confirmed, that answer is read from the startup request,
 * which carried it with the session (`preferencesFromStartup`), so Media
 * draws the person's view from its first render. Where the startup request did
 * not carry it, the view is `undefined` until the page's own read answers, and
 * Media draws neither view meanwhile; a read that fails ends in the view the
 * server last answered on this device for the person, as the Content panel's
 * folds do, or else the grid. So Media never draws one view and then swaps to
 * the other.
 *
 * Once drawn, the view changes only when the person chooses: it is held from
 * the first value Media draws, so a later answer of the server's (to a fold
 * changed in the Content panel, say) carrying a view chosen on another device
 * does not redraw Media under them; that view is drawn on the next visit.
 */
export function useMediaViewMode(): [
  MediaViewMode | undefined,
  (next: MediaViewMode) => void,
] {
  const queryClient = useQueryClient();
  const preferences = useMyPreferences();
  const change = useChangeMyPreferences();

  useEffect(() => {
    forgetHeldPreference(MEDIA_VIEW_MODE_KEY);
  }, []);

  // The view Media has drawn, held from the first one known and changed only
  // by the person's choice; held for the session it was drawn in, so a person
  // the page confirms after a sign-out or a switch is never drawn the last
  // one's.
  const session = useSyncExternalStore(
    onDeviceMemoryChange,
    deviceMemorySession,
    deviceMemorySession
  );
  const [held, setHeld] = useState<
    { view: MediaViewMode; session: number } | undefined
  >(undefined);
  const drawn = held?.session === session ? held.view : undefined;
  // The page's preferences count only once they hold an answer of the
  // server's for this person: a change of another preference made before the
  // first read answered draws its preferences on the device's copy or the
  // defaults, whose view the server never confirmed.
  // Read whatever it holds, and whether it was read at all, so either changing
  // draws Media again: the query draws again only for what a render read.
  const data = preferences.data;
  // An error that only says the read was let go for a change is no failure
  // to read: that change's own answer brings the preferences. Only a read that
  // failed, or a page that gave up reading them (`notePreferencesUnread`), is.
  const failure = preferences.error;
  const unread = preferences.isError && !isCancelledError(failure);
  // Followed on its own: an answer equal to what was drawn ahead of it
  // changes nothing in the data, yet ends the wait for the server's word.
  const answered = useSyncExternalStore(
    onAnswerDrawn,
    () => hasDrawnAnAnswer(queryClient),
    () => false
  );
  const known = knownMediaView(queryClient, {
    confirmed: answered ? data?.mediaView : undefined,
    unread,
  });
  const view = drawn ?? known;
  useEffect(() => {
    if (drawn === undefined && known !== undefined) {
      // A choice made after this render committed and before this effect ran
      // (a click landing in between) is already held for the session: kept.
      setHeld(previous =>
        previous?.session === session ? previous : { view: known, session }
      );
    }
  }, [drawn, known, session]);
  const choose = useCallback(
    (next: MediaViewMode) => {
      setHeld({ view: next, session: deviceMemorySession() });
      change({ mediaView: next });
    },
    [change]
  );
  return [view, choose];
}
