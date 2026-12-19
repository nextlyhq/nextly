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
  /** The language and the read it was loaded for. */
  place: string;
  /** Whether a working draft is laid over the published copy. */
  pending: boolean;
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
    place: JSON.stringify([locale ?? null, readDraft ?? null]),
    pending: entry._isWorkingDraft === true,
    scope: JSON.stringify([entry.id, locale ?? null]),
  };
}

/**
 * What the form knows of its own writes, which decides how a newer copy of
 * the entry is taken in: a save in flight, what the last save stored, whether
 * the author has just changed the entry outside the form, and whether they
 * asked for the stored copy in place of what they have.
 */
export interface OwnWrites {
  inFlight: boolean;
  stored?: StoredCopy;
  ownChange?: OwnChange;
  /**
   * The version the author's discard of their pending change answered: the
   * copy of exactly that version replaces everything on screen, a field's own
   * unsaved work included. Any other is judged as usual, so somebody else's
   * newer version is never taken for the discard's.
   */
  discarded?: string;
  /** A refused publish is being recovered: its read replaces everything. */
  replaces?: boolean;
}

/** What a save stored, for recognising its copy when it is read back. */
export interface StoredCopy {
  /** When, its `updatedAt`. */
  version: string | null;
  rev: string | undefined;
}

/** What a save's answer stored. */
export function storedCopyOf(row: EntryData): StoredCopy {
  return {
    version: typeof row.updatedAt === "string" ? row.updatedAt : null,
    rev: versionOf(row),
  };
}

/**
 * A change the author made outside the form (a restore from History, a
 * plugin's surface), being read back.
 */
export interface OwnChange {
  /** The entry it was made on. */
  id: EntryIdentity["id"];
  /** The copy on screen when it was made: its time and its version. */
  over: string | null;
  overRev?: string | undefined;
  /** The version (`_rev`) it made, where its answer says. */
  made: string | undefined;
}

/** The copy on screen, as a newer one is judged against it. */
export interface CopyOnScreen {
  /** The version it began from, which the next save names. */
  startedFrom: string | undefined;
  /** Whether it holds work of the author's own that is not saved. */
  unsaved: boolean;
}

/**
 * - `keep-unsaved`: the same version, or the author's own save: what is
 *   unsaved stays over it.
 * - `own-change`: the author's own change from elsewhere: the same, and the
 *   copy starts from it.
 * - `hold`: somebody else's newer version, while the author has unsaved work:
 *   nothing on screen changes, and the author is asked.
 * - `full`: the form starts again from it.
 */
export type ResetDecision = "keep-unsaved" | "own-change" | "hold" | "full";

/**
 * How far an arriving entry resets the form.
 *
 * 🔴 Somebody else's newer version never replaces unsaved work: the author may
 * not have seen it, and nothing says it was there. It is held off instead, and
 * the copy on screen keeps the version it began from, so the next save is
 * refused by the server and asked about, as any save over a newer version is.
 *
 * That needs both versions. A copy that names none is sent with none, and the
 * server then has nothing to refuse: holding it off would put the older fields
 * over the newer ones unasked, so the form starts again from it, as it always
 * has.
 */
export function resetDecision(
  last: EntryIdentity | undefined,
  next: EntryIdentity,
  ownSave: OwnWrites,
  copy: CopyOnScreen
): ResetDecision {
  if (last === undefined) return "full";
  if (last.id !== next.id || last.place !== next.place) return "full";
  if (ownSave.replaces === true) return "full";
  if (isVersionMade(ownSave.discarded, next.rev)) return "full";
  // The exact version, asked before the times are: those can be equal, and a
  // copy passed over as the one on screen leaves the next save going out from
  // the version before the change.
  if (isCopyMade(next, ownSave.ownChange)) return "own-change";
  if (isSameCopy(last, next)) return "keep-unsaved";
  if (isOwnSave(next, ownSave, copy)) return "keep-unsaved";
  // A version newer than the one on screen when the author's own plugin
  // surface changed the entry: unsaved edits stay over it, as over their own
  // save, and the copy starts from it. A read that started before the change
  // brings no newer version and is judged as it always was.
  if (newerThan(next, ownSave.ownChange)) return "own-change";
  const refusable = copy.startedFrom !== undefined && next.rev !== undefined;
  return copy.unsaved && refusable ? "hold" : "full";
}

/**
 * Whether `next` is the copy last taken in, read again. Its version says so
 * where both name one: a pending change keeps the published copy's time, and
 * a time kept to the second is shared by two writes made in that second.
 */
export function isSameCopy(last: EntryIdentity, next: EntryIdentity): boolean {
  return (
    last.version === next.version &&
    last.pending === next.pending &&
    (last.rev === undefined || next.rev === undefined || last.rev === next.rev)
  );
}

/** Whether `next` is what the author's own save stored, or is storing. */
function isOwnSave(
  next: EntryIdentity,
  { inFlight, stored }: OwnWrites,
  { startedFrom }: CopyOnScreen
): boolean {
  if (inFlight) return true;
  if (next.rev !== undefined && next.rev === startedFrom) return true;
  if (stored === undefined) return false;
  return stored.rev !== undefined && next.rev !== undefined
    ? stored.rev === next.rev
    : stored.version !== null && stored.version === next.version;
}

/**
 * Whether the author's own change is no longer awaited once `next` has been
 * taken in: it was that change's copy, however far it reset the form, or it is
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
  // The same time and another version: the change was made in that second, or
  // is a pending one, which keeps the published copy's time.
  if (next.version === ownChange.over) {
    return (
      next.rev !== undefined &&
      ownChange.overRev !== undefined &&
      next.rev !== ownChange.overRev
    );
  }
  return Date.parse(next.version) > Date.parse(ownChange.over);
}
