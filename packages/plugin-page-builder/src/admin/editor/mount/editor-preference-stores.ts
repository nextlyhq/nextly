/**
 * Where the editor keeps the author's own choices in this browser: the
 * shell's panels, device and zoom, and whether the getting-started card was
 * dismissed. Each is kept under the author's own key, so two authors of one
 * browser each keep their own, and through the admin's preference store,
 * never the browser's storage directly: that store holds the site's switch
 * that keeps nothing on the device, and forgets the author on sign-out.
 *
 * Every key is spelled under the admin's own prefix, so sign-out clears it
 * even on a page that never opened the editor.
 *
 * @module editor-preference-stores
 */
import type { PreferenceStore } from "@nextlyhq/builder";
import {
  CHECKLIST_STORAGE_KEY,
  userPreferenceStore,
} from "@nextlyhq/builder/shell";
import { devicePreferenceStore } from "@nextlyhq/plugin-sdk/admin";

/**
 * The author's choices the builder kept under `nx-pb-<name>:<id>`, a key
 * the admin's sign-out reaches only where the editor registered it on the
 * same page. Each is now kept under `nextly:page-builder:<name>:<id>`.
 */
const MOVED_CHOICES = [
  "design-folds",
  "font-previews",
  "pages-folds",
  "two-regions",
  "insert-counts",
  "repeated-text-hint",
] as const;

/**
 * Moves one of `userId`'s choices from its old key to its new one: a value
 * still under the old key is written to the new one, unless the new key
 * already holds one, and the old key is removed, so nobody loses a choice
 * and nothing is left behind. Repeating it does nothing more.
 */
function moveChoice(
  name: (typeof MOVED_CHOICES)[number],
  userId: string
): PreferenceStore {
  const store = devicePreferenceStore(`nextly:page-builder:${name}:${userId}`);
  const before = devicePreferenceStore(`nx-pb-${name}:${userId}`);
  const kept = before.read();
  if (kept !== null) {
    if (store.read() === null) store.write(kept);
    before.remove();
  }
  return store;
}

/**
 * Where the builder keeps one of an author's choices, `name`, for author
 * `userId`: `nextly:page-builder:<name>:<id>`, the spelling the builder's
 * other stores use, which the admin's sign-out clears with every `nextly:`
 * key. With no author known there is none. A value under the old key is
 * moved first ({@link moveChoice}).
 */
function builderStoreFor(
  name: (typeof MOVED_CHOICES)[number],
  userId: string | null
): PreferenceStore | undefined {
  return userId === null ? undefined : moveChoice(name, userId);
}

/**
 * Where the shell keeps this author's panel, device and zoom: their record,
 * and the one kept before records were per author, are both opened through
 * the admin's store. While no one is known it keeps nothing; the shell moves
 * to the author's store once their id arrives.
 */
export function shellPreferenceStore(userId: string | null): PreferenceStore {
  // Opened as the editor mounts for the author, so every choice they kept
  // under an old key moves now, not only once the screen that reads it is
  // drawn: signing out from a page without the editor then clears them all.
  if (userId !== null) {
    for (const name of MOVED_CHOICES) moveChoice(name, userId);
  }
  // With no author the shell's own answer is a store that keeps nothing, and
  // the admin's store is not opened at all, as for the other stores here.
  return userId === null
    ? userPreferenceStore(null)
    : userPreferenceStore(userId, devicePreferenceStore);
}

/**
 * Where the getting-started card's dismissal is kept: under the author's own
 * key, so dismissing it is one author's choice in a browser two people share.
 * With no author known there is none, and the editor offers no card.
 */
export function checklistStoreFor(
  userId: string | null
): PreferenceStore | undefined {
  return userId === null
    ? undefined
    : devicePreferenceStore(`${CHECKLIST_STORAGE_KEY}:${userId}`);
}

/**
 * Where the Design panel's folded groups are kept: under the author's own
 * key, so a group one author folds stays folded for them on this site
 * across reloads, and another author's panel opens as they left it. With no
 * author known there is none, and every group opens.
 */
export function designFoldsStoreFor(
  userId: string | null
): PreferenceStore | undefined {
  return builderStoreFor("design-folds", userId);
}

/**
 * Where an author's choice to show Google Fonts previews is kept: under their
 * own key, so they are asked once, in the builder or on the admin's Fonts
 * page alike. With no author known there is none, and they are asked on
 * every visit.
 */
export function fontPreviewsStoreFor(
  userId: string | null
): PreferenceStore | undefined {
  return builderStoreFor("font-previews", userId);
}

/**
 * Where the Pages panel's folded groups are kept: under the author's own
 * key, as the Design panel's are, so "Pages", "Header & footer" and
 * "Collection templates" open as that author left them on this site.
 */
export function pagesFoldsStoreFor(
  userId: string | null
): PreferenceStore | undefined {
  return builderStoreFor("pages-folds", userId);
}

/**
 * Where the author's dismissals of the two-headers notice are kept: under
 * the author's own key, so a notice one author dismisses on a page stays
 * dismissed for them and still shows for another.
 */
export function twoRegionsStoreFor(
  userId: string | null
): PreferenceStore | undefined {
  return builderStoreFor("two-regions", userId);
}

/**
 * Where the author's insert counts are kept, which the in-place picker reads
 * its six most used blocks from: under the author's own key, so one person's
 * habits are what "most used" means to them. With no author known there is
 * none, and the picker shows the default six.
 */
export function insertCountsStoreFor(
  userId: string | null
): PreferenceStore | undefined {
  return builderStoreFor("insert-counts", userId);
}

/**
 * Where it is kept that the author has seen the one-time hint on text typed
 * into a collection template: under their own key on this device, so it is
 * shown to them once and still shows for another author of the browser.
 * With no author known there is none, and the hint is not shown.
 */
export function repeatedTextHintStoreFor(
  userId: string | null
): PreferenceStore | undefined {
  return builderStoreFor("repeated-text-hint", userId);
}
