/**
 * What `nextly migrate` is asked with: its command options, as given and as resolved, and
 * the migration files it reads. Types only, so the command's wiring loads nothing heavy.
 */

import type { LocalizationMigrationIntent } from "../../../domains/i18n/migration/migration-intent";
import type { AcceptDataLossOption } from "../../utils/data-loss-consent";

/**
 * Options specific to the migrate command
 */
export interface MigrateCommandOptions {
  /**
   * Show what would be migrated without executing; unset means a real run.
   */
  dryRun?: boolean;

  /**
   * Run only N migrations.
   */
  step?: number;

  /**
   * Clear a stale migrate lock before running (e.g. left by a crashed run).
   * @default false
   */
  forceUnlock?: boolean;

  /**
   * One try's bound for a busy table, in whole seconds, as typed (`--lock-timeout`); checked with
   * the total before anything changes (`busyTableBounds`).
   */
  lockTimeout?: string;

  /** Every try's bound together, in whole seconds, as typed (`--lock-timeout-total`). */
  lockTimeoutTotal?: string;

  /**
   * Copy existing content into the translation tables of localized entities that carry no record
   * of ever having transitioned.
   *
   * Opt-in, and it has to be. An entity with no record is either an install that enabled
   * localization before Nextly began recording transitions, or one that has been localized since
   * birth and owes nothing — and nothing on disk tells the two apart. That is the same conclusion
   * this whole mechanism rests on: which language existing values are in cannot be recovered by
   * looking at them, which is why it is recorded rather than inferred. Guessing here would
   * manufacture a default-locale translation for every entry, including ones deliberately authored
   * in another language only.
   *
   * Running it is the operator supplying the one missing fact: that their main tables hold content
   * in the configured default locale. Rows that already have a translation in that locale are left
   * alone, so it is safe to repeat and cannot overwrite a real translation.
   *
   * @default false
   */
  repairLocalization?: boolean;

  /**
   * The operator's statement that the database is backed up
   * (`--backup-confirmed`). Read only where an earlier release left work on
   * the database: its migration records, which the run moves into
   * `nextly_schema_events`, and data it stored, which the run brings up to
   * date once its migrations have applied. Each is done once this is given,
   * or once a person at a terminal says yes.
   * @default false
   */
  backupConfirmed?: boolean;

  /**
   * Consent to the data a migration file deletes: alone, every deletion of
   * the run; with tables and `table.column` pairs, only those
   * (`--accept-data-loss=posts,pages.summary`). Same as
   * `NEXTLY_ACCEPT_DATA_LOSS`.
   */
  acceptDataLoss?: AcceptDataLossOption;
}

/**
 * Combined options (global + command-specific)
 */
export interface ResolvedMigrateOptions extends MigrateCommandOptions {
  config?: string;
  verbose?: boolean;
  quiet?: boolean;
  cwd?: string;
  /**
   * Throw a failure instead of ending the process with it, for a command that
   * runs `nextly migrate` inside work of its own: `migrate:fresh` holds the
   * schema lock around it and must release the lock before it exits. The
   * caller ends the command with the error, through `exitWithError`.
   */
  throwOnFailure?: boolean;
}

/**
 * Migration source type
 */
export type MigrationSource = "core" | "app";

/**
 * Parsed migration file data
 */
export interface ParsedMigration {
  /** Migration file name (without extension) */
  name: string;
  /** Full file path */
  filePath: string;
  /** UP SQL statements */
  upSql: string;
  /** DOWN SQL statements */
  downSql: string;
  /** SHA-256 checksum of file content */
  checksum: string;
  /** The file's whole text, as read */
  content: string;
  /** Original checksum from file header (if present) */
  originalChecksum?: string;
  /** Collection slugs (if present in file header) */
  collections: string[];
  /** Single slugs (if present in file header) */
  singles: string[];
  /** Component slugs (if present in file header) */
  components: string[];
  /**
   * What a companion migration declares it is FOR, when it declares anything.
   *
   * Undefined for ordinary migrations and for companion files written before the field existed;
   * both apply verbatim, which is what they have always done.
   */
  localization?: LocalizationMigrationIntent;
  /** The language its header records for its answers (`recordedAnswerLanguage`), where it does. */
  answersIn?: string;
  /** Timestamp extracted from filename */
  timestamp: string;
  /** Source of the migration (core bundled or app) */
  source: MigrationSource;
  /**
   * False when the file's first line is `-- nextly:no-transaction`: its UP
   * and DOWN run outside a transaction, statement by statement.
   */
  transaction: boolean;
}
