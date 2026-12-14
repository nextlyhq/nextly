/**
 * What the restore write takes: one entry or Single as it was where it came
 * from, with every value a person's write decides for itself (its id, dates,
 * author, status marker, revision and last changer) given rather than
 * decided, in every language it has, and optionally its version history.
 *
 * The import engine builds these from an archive, a pulled or pushed site or
 * an importer's records. Nothing outside core builds one: the write is
 * reached only through the engine, which judges permissions and approvals
 * before it writes.
 *
 * @module domains/data/restore-write/types
 */
import type { UserContext } from "../../collections/services/collection-types";

/** Whether the entry belongs to a collection or is a Single's document. */
export type RestoredEntityKind = "collection" | "single";

/**
 * Who last changed a row, as its three changer columns hold it
 * (`_changed_by_kind`, `_changed_by_id`, `_changed_by_principal_kind`).
 */
export interface RestoredChanger {
  kind: string;
  id: string | null;
  principalKind: string | null;
}

/** One language of a translated entry, as its row in that language held it. */
export interface RestoredLanguage {
  /** The entry's translated values in this language, by field name. */
  values: Record<string, unknown>;
  /** The language's own status, on a collection or Single with one. */
  status?: string | null;
  /** The language's version counter. */
  revision: number;
  /** When the language's values last changed. */
  updatedAt: Date;
  /** When the language's counter last moved, and who moved it. */
  changedAt: Date | null;
  changedBy: RestoredChanger | null;
}

/** One version of the entry's history, as it was recorded where it came from. */
export interface RestoredVersion {
  versionNo: number;
  /** The status the version recorded. */
  status: string;
  /** The language the version's snapshot holds; null for one with no languages. */
  locale: string | null;
  /** The document as the version recorded it. */
  snapshot: unknown;
  label: string | null;
  /** The version it restored, where it was a restore. */
  sourceVersionNo: number | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  /**
   * The version each field of a selective restore came from, as
   * `{ field: versionNo }`; absent or null for any other version.
   */
  fieldSources?: Readonly<Record<string, number>> | null;
  /**
   * The languages and whether the shared part the version changed; absent or
   * null where the source did not record them.
   */
  changedParts?: { locales: readonly string[]; shared: boolean } | null;
}

/**
 * A working draft the entry held where it came from: a pending change not yet
 * published, the shared one (`locale` null) or one language's.
 */
export interface RestoredWorkingDraft {
  /** The language it holds; null for the shared part, or a document with no languages. */
  locale: string | null;
  /** The document as the draft holds it. */
  snapshot: unknown;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  /** The parts it holds; absent or null where the source did not record them. */
  changedParts?: { locales: readonly string[]; shared: boolean } | null;
}

/** One entry or Single, as it was where it came from. */
export interface RestoredEntry {
  kind: RestoredEntityKind;
  /** The collection's or Single's slug. */
  slug: string;
  id: string;
  createdAt: Date;
  updatedAt: Date;
  /** Who made it. Collections only: a Single's table has no such column. */
  createdBy?: string | null;
  /** Its status, on a collection or Single with one. */
  status?: string | null;
  firstPublishedAt: Date | null;
  /** Its version counter. */
  revision: number;
  /** When its counter last moved, and who moved it. */
  changedAt: Date | null;
  changedBy: RestoredChanger | null;
  /**
   * Its values that are the same in every language, by field name: every
   * value, where the collection or Single has no languages.
   */
  values: Record<string, unknown>;
  /** Each language it has, by language code. Empty where it has none. */
  languages: Readonly<Record<string, RestoredLanguage>>;
  /**
   * Its version history, oldest first. The versions the target's history
   * lacks are added; one it holds already is kept as it is. Absent where the
   * source carried none: an entry new to the target then records one version
   * in each language marked as imported. An entry the target holds records
   * one version in each language naming the run either way.
   */
  versions?: readonly RestoredVersion[];
  /**
   * Its working drafts, at most one per language and one shared. Each is
   * stored as the entry's working draft once any the target held is set
   * aside in its history.
   */
  workingDrafts?: readonly RestoredWorkingDraft[];
}

/** The run a restore write belongs to, and who it runs for. */
export interface RestoreRun {
  /**
   * The run's id, which the versions the run records name: of an entry with
   * no history, and of an entry the target held.
   */
  runId: string;
  /**
   * The person the run is for: field access is judged as them, and the
   * versions the run records name them as their author.
   */
  person: UserContext;
}

/** One reason the write refused an entry: a field, and the language it is in. */
export interface RestoreIssue {
  /** The field's path, dot-joined, as a person's refused save names it. */
  path: string;
  code: string;
  message: string;
  /** The language the value is in; null for one shared by every language. */
  locale: string | null;
}

/**
 * What the write did with one entry: wrote it, or refused it, naming the
 * entry and each field, with nothing of it written.
 */
export type RestoreWriteAnswer =
  | { restored: true; id: string }
  | {
      restored: false;
      entry: { kind: RestoredEntityKind; slug: string; id: string };
      issues: RestoreIssue[];
    };
