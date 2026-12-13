/**
 * The folder open in Media, kept outside React so what reads it ahead of the
 * screen sees the same folder the screen will show: Media's route starts its
 * first page while its code is still loading, before anything is mounted to
 * ask. `MediaProvider` reads and sets it, and puts it back to the library's
 * root when the frame that holds it goes, as its own state did.
 *
 * @module context/providers/media-active-folder
 */

let activeFolderId: string | null = null;
const listeners = new Set<() => void>();

/** Be told when the open folder changes; returns the unsubscribe. */
export function subscribeToMediaActiveFolder(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The folder open in Media, or `null` for the library's root. */
export function mediaActiveFolderId(): string | null {
  return activeFolderId;
}

/** Open a folder in Media, or its root (`null`). */
export function setMediaActiveFolderId(id: string | null): void {
  if (id === activeFolderId) return;
  activeFolderId = id;
  for (const listener of listeners) listener();
}
