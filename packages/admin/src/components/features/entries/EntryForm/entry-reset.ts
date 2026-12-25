/**
 * How far an entry arriving in the editor resets the form: kept apart from
 * the form itself, which asks it of every read.
 *
 * @module components/features/entries/EntryForm/entry-reset
 */
import { versionOf } from "@admin/lib/document-version";

import type { EntryData } from "./useEntryForm";

/** What makes an entry a different one for the form: see `useEntryForm`. */
export interface EntryIdentity {
  id: unknown;
  /** When the copy was last written, its `updatedAt`. */
  version: string | null;
  /** The version a save of the copy is judged by, its `_rev`. */
  rev: string | undefined;
  /** The language and read it was loaded for, and a working draft's overlay. */
  place: string;
  /** The entry and language, which a refused save's conflict is about. */
  scope: string;
}

export function entryIdentity(
  entry: EntryData,
  locale: string | undefined,
  readDraft: boolean | undefined
): EntryIdentity {
  return {
    id: entry.id,
    version: typeof entry.updatedAt === "string" ? entry.updatedAt : null,
    rev: versionOf(entry),
    place: JSON.stringify([
      locale ?? null,
      readDraft ?? null,
      entry._isWorkingDraft === true,
    ]),
    scope: JSON.stringify([entry.id, locale ?? null]),
  };
}

/**
 * What the form knows of its own writes, which decides how a newer copy of
 * the entry is taken in: a save in flight, the version the last save stored,
 * and whether the author has just changed the entry outside the form.
 */
export interface OwnWrites {
  inFlight: boolean;
  storedVersion?: string;
  ownChange?: OwnChange;
}

/**
 * A change the author made outside the form (a restore from History, a
 * plugin's surface), being read back.
 */
export interface OwnChange {
  /** The entry it was made on. */
  id: EntryIdentity["id"];
  /** The version on screen when it was made. */
  over: string | null;
  /** The version (`_rev`) it made, where its answer says. */
  made: string | undefined;
}

export type ResetDecision = "keep-unsaved" | "own-change" | "full";

/**
 * Whether `version` is this author's own save coming back: while a save is on
 * its way, or the version their last save stored.
 */
function isOwnEcho(version: string | null, ownSave: OwnWrites): boolean {
  return (
    ownSave.inFlight || (version !== null && version === ownSave.storedVersion)
  );
}

/**
 * Whether `version` is, or may be, this author's own write: their save coming
 * back (`isOwnEcho`), or a change they made outside the form. What the lock asks
 * before telling the author of someone else's change, so their own save is
 * never told as one.
 */
export function isOwnWrite(version: string, ownSave: OwnWrites): boolean {
  return (
    isOwnEcho(version, ownSave) ||
    isVersionMade(ownSave.ownChange?.made, version)
  );
}

/**
 * How far an arriving entry resets the form. A different entry, language, read
 * or working-draft overlay starts it again; so does a new version, unless it is
 * this author's own save coming back (while the save is in flight, or matching
 * the version it stored). The same identity again — a save's own optimistic
 * copy or rollback, or newer content a working-draft save left the version of
 * unchanged — and this author's own echo both keep what is unsaved.
 *
 * 🔴 `rev` is compared only with the version the author's own change made,
 * never to tell a newer copy from the one on screen. Two copies can share an
 * `updatedAt`, and telling them apart here by `rev` would start the form
 * again from a colleague's copy and drop the author's unsaved edits. Kept
 * instead, the edits still go out from the version they began from, so the
 * server refuses the save and the author is asked.
 */
export function resetDecision(
  last: EntryIdentity | undefined,
  next: EntryIdentity,
  ownSave: OwnWrites
): ResetDecision {
  if (last === undefined) return "full";
  if (last.id !== next.id || last.place !== next.place) return "full";
  // The exact version, asked before the times are: those can be equal, and a
  // copy passed over as the one on screen leaves the next save going out from
  // the version before the change.
  if (isCopyMade(next, ownSave.ownChange)) return "own-change";
  if (last.version === next.version) return "keep-unsaved";
  if (isOwnEcho(next.version, ownSave)) return "keep-unsaved";
  // A version newer than the one on screen when the author's own plugin
  // surface changed the entry: unsaved edits stay over it, as over their own
  // save, and the copy starts from it. A read that started before the change
  // brings no newer version and is judged as it always was.
  return newerThan(next, ownSave.ownChange) ? "own-change" : "full";
}

/**
 * Whether the author's own change is no longer awaited once `next` has been
 * taken in: it was that change's copy, however far it reset the form (a
 * change that makes the first pending one starts the form again), or it is
 * another entry. Still awaited after that, somebody else's newer version
 * would pass for the author's own, and a save would go over it unseen.
 */
export function ownChangeEnds(
  ownChange: OwnChange | undefined,
  next: EntryIdentity,
  decision: ResetDecision
): boolean {
  return (
    decision === "own-change" ||
    ownChange?.id !== next.id ||
    isCopyMade(next, ownChange) ||
    newerThan(next, ownChange)
  );
}

/** Whether `next` is the entry at exactly the version the own change made. */
function isCopyMade(
  next: EntryIdentity,
  ownChange: OwnChange | undefined
): boolean {
  return (
    ownChange !== undefined &&
    ownChange.id === next.id &&
    isVersionMade(ownChange.made, next.rev)
  );
}

/**
 * Whether a copy read at `rev` is the one at the version the author's own
 * change `made`. Compared whole, never by time: a document's `updatedAt` can
 * be kept to the second, or be the published copy's, so two versions can
 * share it, and a newer one need not be the author's.
 */
export function isVersionMade(
  made: string | undefined,
  rev: string | undefined
): boolean {
  return made !== undefined && made === rev;
}

/**
 * Whether `next` is newer than the version an expected own change was made
 * over, where the change did not say which version it made. Where it did,
 * a newer version that is not that one is someone else's. Versions are the
 * entry's `updatedAt`, so newer is later in time; a change made over a copy
 * with no version is passed by any version.
 */
function newerThan(
  next: EntryIdentity,
  ownChange: OwnChange | undefined
): boolean {
  if (ownChange === undefined || ownChange.made !== undefined) return false;
  if (next.version === null) return false;
  if (ownChange.over === null) return true;
  return Date.parse(next.version) > Date.parse(ownChange.over);
}
