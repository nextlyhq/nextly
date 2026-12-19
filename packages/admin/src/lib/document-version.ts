/**
 * The admin's side of a document's version.
 *
 * Every read of an entry or a Single carries its version (`_rev`), an opaque
 * string the editor sends back with each save of that copy. A save made from
 * an older version than the stored one is refused with `STALE_VERSION`, whose
 * data says what the version now is and, to a reader, who changed it and
 * when. The keys are spelled here, once for the whole admin: the server's
 * constants live in modules that import its database code, which the admin's
 * bundle must never reach. `document-version.test.ts` pins them to the
 * server's.
 *
 * @module lib/document-version
 */
import { isApiError } from "./api/parseApiError";

/** The key a read puts the version under, and a write sends it back in. */
export const DOCUMENT_VERSION_KEY = "_rev";

/** The key a write sets to save over a newer version on purpose. */
export const DOCUMENT_OVERWRITE_KEY = "_overwrite";

/** The key a bulk update by ids sends each document's version under. */
export const DOCUMENT_REVS_KEY = "revs";

/**
 * The language a read names to read every language at once: the one read
 * whose version names them all.
 */
export const EVERY_LANGUAGE = "all";

/** The code and status of the refusal of a save made from an older version. */
export const STALE_VERSION_CODE = "STALE_VERSION";
export const STALE_VERSION_STATUS = 409;

/** Who or what made the change a refusal names, as the server describes them. */
export interface VersionChanger {
  kind: string;
  /** A person's name as their account gives it now; null for anyone else. */
  name: string | null;
}

/** What a refusal of a save made from an older version says. */
export interface StaleVersion {
  /** The version the document holds now, spelled for the save's languages. */
  currentVersion: string;
  /** Who or what changed it last: only to a caller who may read it. */
  changedBy?: VersionChanger;
  /** When, as an ISO 8601 time: only to a caller who may read it. */
  changedAt?: string;
  /**
   * The newest history version of the part the save writes, where the
   * document keeps history and the caller may read it: what a comparison
   * starts from.
   */
  historyVersion?: { version: number; locale: string | null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The version a read put on `doc`, or undefined where it carries none. */
export function versionOf(doc: unknown): string | undefined {
  if (!isRecord(doc)) return undefined;
  const version = doc[DOCUMENT_VERSION_KEY];
  return typeof version === "string" && version.length > 0
    ? version
    : undefined;
}

/**
 * The editor's copy of a document, as a publish of chosen parts compares it:
 * the version it started from, and the read it was loaded with.
 */
export interface ShownCopy {
  version: string | undefined;
  locale?: string;
  draft?: boolean;
  /**
   * The document the editor records recovery points under (`documentRecordingKey`), so a write
   * made outside the editor's own save waits for one on its way, as the editor's own do.
   */
  recordings?: string | null;
}

/**
 * Where an editor puts how to read the copy it shows, for an action drawn outside it (the page's
 * own) that must send what the editor's copy started from, as the editor's own actions do. Empty
 * while no editor is drawn.
 */
export interface ShownCopyHandle {
  current: (() => ShownCopy) | null;
}

/**
 * What a write held back because the document changed since says. Not that the
 * editor now shows the current version: over unsaved edits it doesn't.
 */
const CHANGED_SINCE_OPENED =
  "This document changed since you opened it, so nothing was published. Look at the current version, then publish again if you still want to.";

/** A write held back: the language on screen changed since the editor opened it. */
class ChangedSinceOpened extends Error {
  constructor() {
    super(CHANGED_SINCE_OPENED);
    this.name = "ChangedSinceOpened";
  }
}

/** The statuses of a read refused to its caller, rather than failed. */
const READ_REFUSED = new Set([403, 404]);

/**
 * A publish by a caller refused the read of one of the document's languages:
 * it can carry no version naming every language, so it says it is made over
 * whatever each holds, which the server records as an overwrite.
 */
export const OVERWRITE_EVERY_LANGUAGE = { overwrite: true } as const;

/** What a publish judged on every language says it was made from. */
export type EveryLanguageVersion = string | typeof OVERWRITE_EVERY_LANGUAGE;

/** What such a publish sends: its version, the overwrite choice, or nothing. */
export function everyLanguageBody(
  version: EveryLanguageVersion | undefined
): Record<string, unknown> {
  if (version === undefined) return {};
  return typeof version === "string"
    ? { [DOCUMENT_VERSION_KEY]: version }
    : { [DOCUMENT_OVERWRITE_KEY]: true };
}

/**
 * The version a publish of chosen parts sends: a read of every language's,
 * since the publish is judged on the document's own row and each language's.
 * From an editor, the language on screen is read too, the way the editor read
 * it, and must still be at the version the editor's copy started from, or the
 * publish would make live a change the editor never saw. Every language is
 * read first: a save between the two reads makes the second differ, and one
 * after both is refused by the server against the first. Only the versions'
 * equality is asked; neither is taken apart.
 */
export async function versionToPublishEveryLanguage(
  readEvery: () => Promise<unknown>,
  shown: ShownCopy | undefined,
  readShown: (copy: ShownCopy) => Promise<unknown>
): Promise<EveryLanguageVersion | undefined> {
  let refused = false;
  const every = await readEvery().catch((reason: unknown) => {
    // A caller who may publish may still be refused a read of one of the
    // languages: the publish then chooses to overwrite, and the server
    // decides what it may publish.
    if (isApiError(reason) && READ_REFUSED.has(reason.status)) {
      refused = true;
      return undefined;
    }
    throw reason;
  });
  await refuseIfMovedSinceShown(shown, readShown);
  return refused ? OVERWRITE_EVERY_LANGUAGE : versionOf(every);
}

/**
 * The version a publish of chosen parts sends where the server described them: the one the
 * description was made from, so a part changed since is refused rather than put live as something
 * else. From an editor, the language on screen must still be as the editor opened it.
 */
export async function versionDescribed(
  described: string,
  shown: ShownCopy | undefined,
  readShown: (copy: ShownCopy) => Promise<unknown>
): Promise<string> {
  await refuseIfMovedSinceShown(shown, readShown);
  return described;
}

/** Refuses a write from an editor whose language on screen changed since it was opened. */
async function refuseIfMovedSinceShown(
  shown: ShownCopy | undefined,
  readShown: (copy: ShownCopy) => Promise<unknown>
): Promise<void> {
  if (shown?.version === undefined) return;
  if (versionOf(await readShown(shown)) !== shown.version) {
    throw new ChangedSinceOpened();
  }
}

/** Whether a write was refused because the document changed since the editor's copy, before it was sent or by the server. */
export function refusedAsChangedSince(error: unknown): boolean {
  return (
    error instanceof ChangedSinceOpened || staleVersionOf(error) !== undefined
  );
}

/** What a discard refused because the document changed since says. */
export const DISCARD_CHANGED_SINCE =
  "This document changed since you opened it, so nothing was discarded. Look at the current version, then discard again if you still want to.";

/**
 * What a refusal of a save made from an older version says, from the error a
 * write threw; undefined for any other failure. Each optional part is kept
 * only when it has the shape the server gives it, so a malformed one is left
 * out rather than shown.
 */
export function staleVersionOf(error: unknown): StaleVersion | undefined {
  if (!isApiError(error)) return undefined;
  if (
    error.status !== STALE_VERSION_STATUS ||
    error.code !== STALE_VERSION_CODE
  ) {
    return undefined;
  }
  const data = error.data;
  if (!data || typeof data.currentVersion !== "string") return undefined;
  const stale: StaleVersion = { currentVersion: data.currentVersion };
  const by = data.changedBy;
  if (
    isRecord(by) &&
    typeof by.kind === "string" &&
    (by.name === null || typeof by.name === "string")
  ) {
    stale.changedBy = { kind: by.kind, name: by.name };
  }
  if (
    typeof data.changedAt === "string" &&
    !Number.isNaN(Date.parse(data.changedAt))
  ) {
    stale.changedAt = data.changedAt;
  }
  const history = data.historyVersion;
  if (
    isRecord(history) &&
    typeof history.version === "number" &&
    (history.locale === null ||
      history.locale === undefined ||
      typeof history.locale === "string")
  ) {
    stale.historyVersion = {
      version: history.version,
      locale: typeof history.locale === "string" ? history.locale : null,
    };
  }
  return stale;
}

/**
 * Who or what made a change, as a sentence names them: a person by name, and
 * anyone the server names no one for by what they are. "Someone" when the
 * change names nobody, or an account that is gone.
 */
export function changerName(changedBy: VersionChanger | undefined): string {
  if (!changedBy) return "Someone";
  if (changedBy.name?.trim()) return changedBy.name.trim();
  switch (changedBy.kind) {
    case "apiKey":
      return "An API key";
    case "release":
      return "A scheduled release";
    case "agent":
      return "An agent";
    case "system":
      return "Nextly";
    default:
      return "Someone";
  }
}

/**
 * Whether a change carries the name of `person`, the signed-in one. "Names",
 * since a name is all a change gives, and two people can share one.
 */
export function namesPerson(
  changedBy: VersionChanger | undefined,
  person: string | undefined
): boolean {
  const name =
    changedBy?.kind === "person" ? changedBy.name?.trim() : undefined;
  return name !== undefined && name !== "" && name === person?.trim();
}

/**
 * The version a write in `wanted`'s language sends, from an editor showing
 * `shown`: the version its copy started from, for its own language or a
 * write of no language; another language's, which the copy never held, read
 * now. Such a write is judged from that read rather than from what the
 * editor showed, which held none of that language.
 */
export async function versionForLanguage(args: {
  wanted: string | null;
  shown: string | null;
  startedFrom: string | undefined;
  readIn: (locale: string) => Promise<unknown>;
  /** The language on screen, read the way the editor read it. */
  readShown: () => Promise<unknown>;
}): Promise<string | undefined> {
  if (args.wanted === null || args.wanted === args.shown) {
    return args.startedFrom;
  }
  // Another language's version, which the copy never held. A restore also
  // writes the fields every language shares, so the language on screen must
  // still be at the version the copy started from, or the restore would pass
  // over a change to them the editor never saw. Read last, so a save between
  // the two reads is caught by it.
  const wanted = versionOf(await args.readIn(args.wanted));
  if (
    args.startedFrom !== undefined &&
    versionOf(await args.readShown()) !== args.startedFrom
  ) {
    throw new ChangedSinceOpened();
  }
  return wanted;
}

/**
 * Each of `ids`' version, for a bulk update's `revs`: only where every one
 * has a version, since the server refuses versions given for some documents
 * and not others. Undefined otherwise, and for no documents.
 */
export function revsFor(
  ids: readonly string[],
  versions: Readonly<Record<string, string>>
): Record<string, string> | undefined {
  if (ids.length === 0) return undefined;
  const revs: Record<string, string> = {};
  for (const id of ids) {
    const version = versions[id];
    if (version === undefined) return undefined;
    revs[id] = version;
  }
  return revs;
}
