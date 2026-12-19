/**
 * The version an editor's copy started from, and the conflict a save made
 * from it opens when the document changed since.
 *
 * One rule, for every editor form: the copy carries the version it started
 * from, sends it with every write, and moves it only when the copy on screen
 * is replaced by a read or by a write the server answered. A save refused
 * because the document changed since pins the form, keeping the edits on
 * screen, until the author chooses: load the current version (the edits kept
 * as a recovery point that remembers the version they began from), or save
 * theirs anyway (an overwrite naming the version they began from, so history
 * records whose changes it replaced).
 *
 * The form keeps its own rules for when a read resets it; it asks `pinned`
 * before applying one, and `adoptRead` when it does.
 */
import { useMemo, useRef, useState } from "react";

import {
  DOCUMENT_OVERWRITE_KEY,
  DOCUMENT_VERSION_KEY,
  staleVersionOf,
  versionOf,
  type StaleVersion,
} from "@admin/lib/document-version";
import { versionApi, type VersionScope } from "@admin/services/versionApi";

import {
  nothingOlder,
  storedAs,
  type Base,
  type Read,
  type ViewContent,
} from "./version-base";

/** A refused save, as the conflict dialog shows it. */
export interface VersionConflict {
  stale: StaleVersion;
  /** Why the last choice did not go through, to show beside the choices. */
  failure?: string;
}

/**
 * How a hold on the form last ended: the edits it held were saved, over the
 * newer version where the author chose to, or the current version replaced
 * them. A new object each time, so its identity says it happened again.
 */
export type ConflictSettled = { kind: "saved"; at: Date } | { kind: "loaded" };

/**
 * Somebody else's newer version, read while the form holds unsaved work and
 * so kept off it. A read names nobody: who made the change, and when, is the
 * lock's to say.
 */
export interface ChangeRead {
  currentVersion: string;
  /** Whether it took a published document down. */
  unpublished: boolean;
}

interface Pinned {
  stale: StaleVersion;
  /** The newest version known of, so one told already isn't told again. */
  newest: string;
  /**
   * The refused write, without its version; null for a hold on a change the
   * lock told of, where no write was refused and there is nothing to replay.
   */
  payload: Record<string, unknown> | null;
  /**
   * The form values the refused write was made from, where the form keeps
   * values the write does not carry as they are, such as a link the editor
   * cannot see, held as a placeholder.
   */
  shown?: Record<string, unknown>;
  /** The version the refused edits began from. */
  startedFrom: string | undefined;
}

export interface VersionConflictState {
  /** The conflict to show, or null when no save is refused. */
  conflict: VersionConflict | null;
  /**
   * How the last hold ended, or null while none has: what the document's
   * save state takes in, since the author's choices store or replace the
   * edits without going through its Save.
   */
  settled: ConflictSettled | null;
  /** Whether a refused save holds the form: no read may reset it. */
  pinned: () => boolean;
  /** The version the copy on screen started from. */
  startedFrom: () => string | undefined;
  /** `payload` with the version the copy started from, when it has one. */
  withVersion: <T extends Record<string, unknown>>(payload: T) => T;
  /**
   * The form takes in `doc`, as read; `read` says its values and what the
   * form keeps over them. The version moves only where nothing the next save
   * sends is older than `doc` (see `version-base`).
   */
  adoptRead: (doc: unknown, read?: Omit<Read, "version">) => void;
  /** A document view opened over the form, with its own copy; returns its close. */
  viewOpened: (view: ViewContent) => () => void;
  /**
   * Whether the current version the author chose to load is still being read:
   * until it is, a document view is not drawn over the copy it replaces.
   */
  awaitingRead: boolean;
  setAwaitingRead: (awaiting: boolean) => void;
  /**
   * Counts the documents and languages the form has moved to: a document view
   * is drawn afresh for each, over the values read for it.
   */
  documents: number;
  /**
   * Called as a write starts: what its outcomes do. Each applies only while
   * the copy the write was made from is still the one on screen; a read that
   * replaced it since, of another entry or language, holds that document's
   * own version, and a refusal of the earlier write is not about it.
   */
  writeFor: () => VersionWrite;
  /**
   * Edits restored from a recovery point now hold the form: the version they
   * began from, or the one on screen for a point saved before versions.
   */
  adoptRecovered: (startedFrom: string | undefined) => void;
  /** The form values the refused write was made from, while pinned. */
  refusedValues: () => Record<string, unknown> | undefined;
  /**
   * Hold the form on someone else's change the lock told of, before any save
   * was refused: no read resets the edits until the author chooses, and the
   * dialog stays closed. Loading the current version keeps the edits as it
   * does after a refusal; a save from them is refused and opens the dialog.
   * A form already held keeps the hold it has.
   */
  holdForChange: (stale: StaleVersion) => void;
  /**
   * Hold the form on somebody else's newer version, just read: as
   * `holdForChange`, with the change to tell the author of. A version the
   * form is already held on, or a save was refused for, is not told again.
   */
  holdForRead: (read: ChangeRead) => void;
  /** What `holdForRead` last held the form on, until the hold ends. */
  changeRead: ChangeRead | null;
  /** The refused write again, saving over the newer version on purpose. */
  overwrite: () => Record<string, unknown> | null;
  /**
   * Keep `values` as a recovery point that remembers the version they began
   * from, before the form loads the current version. Rejects, leaving the
   * conflict open with the reason, when the point cannot be written.
   */
  keepEdits: (
    scope: VersionScope | null,
    values: Record<string, unknown>,
    locale: string | null | undefined
  ) => Promise<void>;
  /** The version the refused edits began from, while pinned. */
  refusedFrom: () => string | undefined;
  /** Say why a choice did not go through, keeping the conflict open. */
  failed: (message: string) => void;
  /** Close the conflict: the author chose, and the choice went through. */
  release: () => void;
}

/** `payload` naming `version` as the one it began from, when there is one. */
function withStartingVersion<T extends Record<string, unknown>>(
  payload: T,
  version: string | undefined
): T {
  return version === undefined
    ? payload
    : { ...payload, [DOCUMENT_VERSION_KEY]: version };
}

/** One write's outcomes, bound to the copy it was made from; see `writeFor`. */
export interface VersionWrite {
  /**
   * The write's answer stored `item`: its version is the copy's now. `sent`
   * is the form's values the write was made from, where it carried them; a
   * write of the status alone left the content as it stood.
   */
  answered: (item: unknown, sent?: Record<string, unknown>) => void;
  /**
   * The write went through: a hold on the copy it was made from no longer
   * holds it. A copy shown since keeps its own hold.
   */
  released: () => void;
  /**
   * Pin the form when `error` refuses `payload` because the document changed
   * since; answers whether it did. `shown` is the form values the write was
   * made from, where the form keeps values the write does not carry as is.
   */
  refused: (
    error: unknown,
    payload: Record<string, unknown>,
    shown?: Record<string, unknown>
  ) => boolean;
  /**
   * A rejection handler for a write of `payload`: pins the form, as
   * `refused` does, then rejects with the same error.
   */
  refusedThen: (
    payload: Record<string, unknown>,
    shown?: Record<string, unknown>
  ) => (error: unknown) => never;
}

/** What a form's version holds across renders: its copy's, and a refused save. */
interface Tracked {
  startedFrom: string | undefined;
  /** Counts the copies the form has held, each read or restore a new one. */
  copy: number;
  pin: Pinned | null;
  /** The form's values now: what the next save is made from. */
  values: () => Record<string, unknown>;
  /**
   * The form's values as they stood at `startedFrom`: what every later read
   * is judged against, and moved only when that version is. Null while they
   * are not known, as for edits from a recovery point, and then no read moves
   * the version.
   */
  base: Base | null;
  /** The open view, whose own copy the next save sends. */
  view: ViewContent | null;
  /** A read the form took while something older than it would still be sent. */
  untaken: Read | null;
  setAwaitingRead: (awaiting: boolean) => void;
  setChangeRead: (read: ChangeRead | null) => void;
  setDocuments: (count: (documents: number) => number) => void;
  setConflict: (conflict: VersionConflict | null) => void;
  setSettled: (settled: ConflictSettled) => void;
}

function adoptAnswered(
  tracked: Tracked,
  item: unknown,
  sent: Record<string, unknown> | undefined
): void {
  // A write that answers with no version (an older server) leaves the copy
  // where it was rather than unversioned.
  tracked.startedFrom = versionOf(item) ?? tracked.startedFrom;
  // Accepted, so nothing read and left untaken is newer than the copy. What
  // it sent is stored now; one that sent no content changed none.
  tracked.untaken = null;
  if (sent !== undefined) tracked.base = storedAs(sent, item);
}

/** Names `read`'s version, with its values as the base from then on. */
function name(tracked: Tracked, read: Read): void {
  tracked.startedFrom = read.version;
  tracked.base = read.values === undefined ? null : { values: read.values };
  tracked.untaken = null;
  tracked.copy += 1;
}

/**
 * Names an untaken read once nothing the form would send is older than it: a
 * view that closed handed back its older copy or none, and an edit kept over
 * a value that changed may have been taken back.
 */
function takeUntaken(tracked: Tracked): void {
  const { untaken, base } = tracked;
  if (untaken === null) return;
  const held = { ...untaken, keeps: Object.keys(tracked.values()) };
  if (nothingOlder(held, base, tracked.values(), null)) name(tracked, untaken);
}

/** The version a save names now. */
function startedFromNow(tracked: Tracked): string | undefined {
  // Asked as it is read, and not under an open view, whose own copy the save
  // sends: that moves with the view.
  if (tracked.view === null) takeUntaken(tracked);
  return tracked.startedFrom;
}

function viewOpened(tracked: Tracked, view: ViewContent): () => void {
  takeUntaken(tracked);
  tracked.view = view;
  return () => {
    if (tracked.view === view) tracked.view = null;
  };
}

function adoptRecovered(tracked: Tracked, recovered: string | undefined): void {
  // A new copy either way, so a write made from the one it replaced is not
  // taken for it. A point saved before versions keeps the version on screen.
  tracked.copy += 1;
  if (recovered !== undefined) tracked.startedFrom = recovered;
  // What the document held at that version is not known here, so nothing read
  // before or after is taken for unchanged: the next save says.
  tracked.base = null;
  tracked.untaken = null;
}

function adoptRead(
  tracked: Tracked,
  doc: unknown,
  given: Omit<Read, "version"> = {}
): void {
  const read: Read = { ...given, version: versionOf(doc) };
  // Another document or language: the view open now shows the one left, so it
  // is told to open again, and its copy goes with it.
  if (read.another === true) tracked.setDocuments(count => count + 1);
  // The form's first read, and one of the version already named.
  const first = tracked.copy === 0;
  if (
    first ||
    read.another === true ||
    read.version === tracked.startedFrom ||
    nothingOlder(read, tracked.base, tracked.values(), tracked.view)
  ) {
    name(tracked, read);
    return;
  }
  tracked.untaken = read;
}

function writeFor(tracked: Tracked): VersionWrite {
  const copy = tracked.copy;
  const shownStill = () => tracked.copy === copy;
  const refused = (
    error: unknown,
    payload: Record<string, unknown>,
    shown?: Record<string, unknown>
  ) => shownStill() && pinRefusal(tracked, error, payload, shown);
  return {
    answered: (item, sent) => {
      if (shownStill()) adoptAnswered(tracked, item, sent);
    },
    released: () => {
      if (shownStill()) release(tracked, { kind: "saved", at: new Date() });
    },
    refused,
    refusedThen: (payload, shown) => (error: unknown) => {
      refused(error, payload, shown);
      throw error;
    },
  };
}

function pinRefusal(
  tracked: Tracked,
  error: unknown,
  payload: Record<string, unknown>,
  shown?: Record<string, unknown>
): boolean {
  const stale = staleVersionOf(error);
  if (!stale) return false;
  const { [DOCUMENT_VERSION_KEY]: _sent, ...rest } = payload;
  tracked.pin = {
    stale,
    newest: stale.currentVersion,
    payload: rest,
    startedFrom: tracked.startedFrom,
    ...(shown === undefined ? {} : { shown }),
  };
  tracked.setConflict({ stale });
  return true;
}

function overwriteOf(tracked: Tracked): Record<string, unknown> | null {
  const held = tracked.pin;
  // Nothing to save over with: a hold on a told change refused no write, and
  // an empty overwrite would save none of the edits on screen.
  if (!held?.payload) return null;
  // The version the edits began from, so history names whose changes the
  // overwrite replaced.
  return withStartingVersion(
    { ...held.payload, [DOCUMENT_OVERWRITE_KEY]: true },
    held.startedFrom
  );
}

function fail(tracked: Tracked, message: string): void {
  const held = tracked.pin;
  // A hold on a told change has no dialog to say it in, nor a refused write
  // to save anyway: its notice says it, where the change was told.
  if (held?.payload)
    tracked.setConflict({ stale: held.stale, failure: message });
}

async function keepEdits(
  tracked: Tracked,
  scope: VersionScope | null,
  values: Record<string, unknown>,
  locale: string | null | undefined
): Promise<void> {
  if (!scope) {
    throw new Error("This document has no recovery points to keep edits in.");
  }
  await versionApi.saveAutosave(
    scope,
    withStartingVersion(values, tracked.pin?.startedFrom),
    locale
  );
}

function holdForChange(tracked: Tracked, stale: StaleVersion): void {
  if (tracked.pin !== null) {
    tracked.pin.newest = stale.currentVersion;
    return;
  }
  // No refused write to replay: a save made later sends its own.
  tracked.pin = {
    stale,
    newest: stale.currentVersion,
    payload: null,
    startedFrom: tracked.startedFrom,
  };
}

function holdForRead(tracked: Tracked, read: ChangeRead): void {
  const { currentVersion } = read;
  // The copy's own version is nobody's change.
  if (currentVersion === tracked.startedFrom) return;
  if (tracked.pin?.newest === currentVersion) return;
  holdForChange(tracked, { currentVersion });
  tracked.setChangeRead(read);
}

function release(tracked: Tracked, settled: ConflictSettled): void {
  // Only a hold that was there ended: an ordinary save's own answer is the
  // save state's to record.
  if (tracked.pin !== null) tracked.setSettled(settled);
  tracked.pin = null;
  tracked.setConflict(null);
  tracked.setChangeRead(null);
}

/** A form's version actions, over what `tracked` holds. */
function actionsOver(
  tracked: Tracked
): Omit<
  VersionConflictState,
  "conflict" | "settled" | "awaitingRead" | "documents" | "changeRead"
> {
  return {
    pinned: () => tracked.pin !== null,
    startedFrom: () => startedFromNow(tracked),
    withVersion: <T extends Record<string, unknown>>(payload: T): T =>
      withStartingVersion(payload, startedFromNow(tracked)),
    adoptRead: (doc, read) => adoptRead(tracked, doc, read),
    viewOpened: view => viewOpened(tracked, view),
    setAwaitingRead: tracked.setAwaitingRead,
    writeFor: () => {
      startedFromNow(tracked);
      return writeFor(tracked);
    },
    adoptRecovered: (recovered: string | undefined) =>
      adoptRecovered(tracked, recovered),
    refusedValues: () => tracked.pin?.shown,
    holdForChange: (stale: StaleVersion) => holdForChange(tracked, stale),
    holdForRead: (read: ChangeRead) => holdForRead(tracked, read),
    overwrite: () => overwriteOf(tracked),
    keepEdits: (scope, values, locale) =>
      keepEdits(tracked, scope, values, locale),
    refusedFrom: () => tracked.pin?.startedFrom,
    failed: (message: string) => fail(tracked, message),
    release: () => release(tracked, { kind: "loaded" }),
  };
}

export function useVersionConflict(
  /** The form's values now, read when a version is judged. */
  values: () => Record<string, unknown>
): VersionConflictState {
  const [conflict, setConflict] = useState<VersionConflict | null>(null);
  const [settled, setSettled] = useState<ConflictSettled | null>(null);
  const [awaitingRead, setAwaitingRead] = useState(false);
  const [documents, setDocuments] = useState(0);
  const [changeRead, setChangeRead] = useState<ChangeRead | null>(null);
  const valuesNow = useRef(values);
  valuesNow.current = values;
  // Made once, so every action is stable for the form's life and a form's
  // effects can depend on them.
  const [actions] = useState(() =>
    actionsOver({
      startedFrom: undefined,
      copy: 0,
      pin: null,
      values: () => valuesNow.current(),
      base: null,
      view: null,
      untaken: null,
      setAwaitingRead,
      setChangeRead,
      setDocuments,
      setConflict,
      setSettled,
    })
  );
  // One object while neither changes, so a form's effects can
  // depend on it without running again on every render.
  return useMemo(
    () => ({
      conflict,
      settled,
      awaitingRead,
      documents,
      changeRead,
      ...actions,
    }),
    [conflict, settled, awaitingRead, documents, changeRead, actions]
  );
}
