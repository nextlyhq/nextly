/**
 * The site's content languages as Settings shows and changes them.
 *
 * A configuration that declares the languages locks the list: it is shown, and every change is
 * refused with where the list is set. Otherwise a change is decided whole before anything is
 * written (`planLanguageChange`), the rows it changes are written in one transaction, and the
 * registry is read again at once, so this instance serves the new list on its next request and
 * every other instance within the registry's interval. The cache tags of every collection and
 * Single are flushed too, since a public read made without a locale is cached under them alone and
 * serves the default language as it was when cached.
 *
 * @module domains/i18n/services/language-settings-service
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { RequestActor } from "../../../auth/request-actor";
import { toDbError } from "../../../database/errors";
import { NextlyError } from "../../../errors/nextly-error";
import type {
  CacheRevalidator,
  RevalidateConfig,
} from "../../../revalidation/types";
import { LANGUAGES_TABLE } from "../../../schemas/languages/table-name";
import type { LanguageDirection } from "../../../schemas/languages/types";
import { drizzleHandleOf } from "../../../shared/lib/drizzle-handle-of";
import { LockedBaseline } from "../../../shared/lib/locked-baseline";
import {
  sameStoredValue,
  type StoredAs,
} from "../../../shared/lib/same-stored-value";
import { isUniqueViolation } from "../../../shared/lib/unique-violation";
import type { Logger } from "../../../shared/types/index";
import { lockActivityActor } from "../../audit/activity-actor-lock";
import { recordSettingsActivity } from "../../audit/record-settings-activity";
import { flushEveryContentScope } from "../../flush-content-change";
import { PLUGIN_SETTINGS_ACTIVITY_COLLECTION as SETTINGS_ACTIVITY_COLLECTION } from "../../plugins/settings-activity";
import { fallbackCodes, IMPLICIT_LANGUAGE } from "../config/stored-languages";
import {
  countPendingChangesIn,
  type DefaultChangeSummary,
  pendingChangesIn,
  summarizeDefaultChange,
} from "../default-language-change";
import {
  type LanguageChange,
  type LanguageRow,
  planLanguageChange,
} from "../language-changes";
import type { LanguageRegistry } from "../language-registry";

/** One language as Settings shows it. */
export interface LanguageView {
  code: string;
  label: string;
  direction: LanguageDirection;
  fallback: string[];
  position: number;
  isDefault: boolean;
  active: boolean;
}

export interface LanguageListView {
  /** The configuration declares the languages, so Settings may only show them. */
  lockedByConfig: boolean;
  languages: LanguageView[];
}

const COLUMNS = [
  "code",
  "label",
  "direction",
  "fallback",
  "position",
  "isDefault",
  "active",
  "revision",
] as const;

/** The languages as Settings shows them, from the stored rows: English alone while none are. */
function viewOf(rows: readonly LanguageRow[]): LanguageListView {
  return {
    lockedByConfig: false,
    languages:
      rows.length > 0 ? rows.map(toView).sort(byPosition) : [IMPLICIT_ENGLISH],
  };
}

/** The site's one language while nothing is stored, as Settings shows it. */
const IMPLICIT_ENGLISH: LanguageView = toView({
  ...IMPLICIT_LANGUAGE,
  revision: 0,
});

/** A collection or Single as a language change flushes it: its slug, and whether it opted out. */
export interface CachedContentRef {
  slug: string;
  revalidate?: RevalidateConfig | null;
}

/**
 * What a language change needs to bust the cached content reads. Every read of every collection
 * and Single can change with the language list, and no content row is written, so no ordinary
 * write busts them.
 */
export interface LanguageChangeContentCache {
  /** Every registered collection and Single, read when a change has committed. */
  content(): Promise<{
    collections: readonly CachedContentRef[];
    singles: readonly CachedContentRef[];
  }>;
  /**
   * The revalidator, resolved when a change has committed rather than at construction, so a
   * cache adapter registered after boot is the one flushed.
   */
  revalidator(): CacheRevalidator | undefined;
}

export class LanguageSettingsService {
  constructor(
    private readonly adapter: DrizzleAdapter,
    private readonly registry: LanguageRegistry,
    /** Told when the registry cannot be read again, or the cache flushed, after a commit. */
    private readonly logger?: Pick<Logger, "warn">,
    /** Absent where nothing caches content reads, so nothing is flushed. */
    private readonly contentCache?: LanguageChangeContentCache
  ) {}

  /** The languages, the removed ones included so they can be added back. */
  async list(): Promise<LanguageListView> {
    const configured = this.registry.lockedByConfig
      ? this.registry.current()
      : undefined;
    if (configured) {
      return {
        lockedByConfig: true,
        languages: configured.locales.map((locale, position) => ({
          code: locale.code,
          label: locale.label,
          direction: locale.rtl ? "rtl" : "ltr",
          fallback: locale.fallbackLocale,
          position,
          isDefault: locale.code === configured.defaultLocale,
          active: true,
        })),
      };
    }
    return viewOf(await this.storedRows());
  }

  /**
   * What making `code` the default would touch, for the admin to confirm first.
   *
   * @throws NextlyError `VALIDATION_ERROR` when the configuration locks the list, or `code` is not
   *   an active language
   */
  async previewDefaultChange(code: string): Promise<DefaultChangeSummary> {
    this.refuseWhenLocked();
    const rows = await this.storedRows();
    const from = defaultCodeOf(rows);
    const to = defaultCodeOf(
      planLanguageChange(rows, { kind: "setDefault", code })
    );
    return summarizeDefaultChange(this.adapter, from, to);
  }

  /**
   * Applies `change` and answers with the list after it.
   *
   * @throws NextlyError `VALIDATION_ERROR` when the configuration locks the list, when a default
   *   change meets pending changes in the current default, or when the change is refused
   *   (`planLanguageChange`)
   */
  async change(
    change: LanguageChange,
    /** Who made it, named by the change's activity row; none writes no row. */
    actor?: RequestActor | null
  ): Promise<LanguageListView> {
    this.refuseWhenLocked();
    // Asked before the transaction, so it cannot run inside it on another connection.
    const draftsKept =
      change.kind === "setDefault" &&
      (await this.adapter.tableExists("nextly_versions"));
    if (change.kind === "setDefault") {
      await this.refusePendingDefaultChanges();
    }
    const written = await this.writeChange(change, draftsKept, actor);
    // The rows are committed: a failure from here on must not read as the change failing, since
    // a retried add would then be refused as a duplicate of itself. The answer is the list as
    // written, and an instance that cannot read it again now does so within its interval.
    await this.registry.refresh({ force: true }).catch((error: unknown) => {
      this.logger?.warn(
        `[languages] The language list was saved, but this server could not read it again: ${
          error instanceof Error ? error.message : String(error)
        }. It reads it again within a second.`
      );
    });
    await this.flushContentCache().catch((error: unknown) => {
      this.logger?.warn(
        `[languages] The language list was saved, but cached pages could not be refreshed: ${
          error instanceof Error ? error.message : String(error)
        }. Pages cached without a time limit keep their previous language until their content changes.`
      );
    });
    return viewOf(written);
  }

  /**
   * Flushes the cache tags of every collection and Single (`flushEveryContentScope`). A read
   * made without a locale is cached under those tags alone, so it is resolved again in the new
   * default.
   */
  private async flushContentCache(): Promise<void> {
    if (!this.contentCache) return;
    await flushEveryContentScope(this.contentCache);
  }

  /**
   * Plans `change` against the stored rows, locked, and writes the rows it changes, in one
   * transaction.
   *
   * With nothing stored the locked read locks no row, so a change made at the same moment also
   * plans from the implicit English list, and its insert of English meets this one's: a duplicate
   * on PostgreSQL and SQLite, a deadlock on MySQL. The loser is run again, in a transaction of its
   * own now the failed one has rolled back, and plans from what the winner stored. On MySQL that
   * second attempt can deadlock as well, at its locked read: it waits behind the winner's
   * uncommitted English row, and the winner's next insert, of a language that sorts before
   * English, falls in the gap that waiting read covers. So every attempt that loses either way is
   * run again, a bounded number of times, each after a short wait that lets the winner commit
   * (`LOST_RACE_RETRIES`).
   *
   * @returns the stored list as the change left it
   * @throws NextlyError `CONFLICT` when every attempt lost to a change made at the same moment
   */
  private async writeChange(
    change: LanguageChange,
    draftsKept: boolean,
    actor: RequestActor | null | undefined
  ): Promise<LanguageRow[]> {
    // Of the attempt running now: set again by each one.
    let wasEmpty = false;
    try {
      return await this.adapter.transaction(
        async tx => {
          wasEmpty = false;
          // The person making the change first, before the language rows (`lockActivityActor`).
          await lockActivityActor(
            tx,
            actor,
            this.adapter,
            this.adapter.getCapabilities().dialect
          );
          // Locked, so a second change made at the same moment plans from this one's result:
          // planned from the same rows, both would write the same next revision, and the
          // fingerprint would stay where the first left it, hiding the second from every other
          // instance. SQLite takes no row lock and needs none, as its writers already run one at
          // a time. What the change's row says moved is compared with these rows too.
          const locked = await LockedBaseline.select<LanguageRow>(
            tx,
            LANGUAGES_TABLE,
            { columns: [...COLUMNS] }
          );
          const rows = locked.value;
          wasEmpty = rows.length === 0;
          // Asked again where the change is written: the admin confirms from a summary that can
          // stay open for minutes, and a draft saved meanwhile in the current default would be
          // left behind.
          if (draftsKept) {
            const current = defaultCodeOf(rows);
            refuseWhenPending(
              current,
              await countPendingChangesIn(tx, current)
            );
          }
          const planned = planLanguageChange(rows, change);
          const was = new Map(rows.map(row => [row.code, row]));
          const now = new Date();
          for (const row of planned) {
            const old = was.get(row.code);
            if (old && old.revision === row.revision) continue;
            const values = {
              label: row.label,
              direction: row.direction,
              fallback: row.fallback,
              position: row.position,
              isDefault: row.isDefault,
              active: row.active,
              revision: row.revision,
              updatedAt: now,
            };
            if (old) {
              await tx.update(LANGUAGES_TABLE, values, {
                and: [{ column: "code", op: "=", value: row.code }],
              });
            } else {
              await tx.insert(LANGUAGES_TABLE, {
                code: row.code,
                ...values,
                createdAt: now,
              });
            }
          }
          const moved = languagesMoved(locked, planned);
          if (moved.languages.length > 0) {
            // In the change's transaction: the row commits with the languages, and an attempt
            // that lost a race and is run again leaves none of its own.
            await recordSettingsActivity(
              {
                action: "update",
                collection: SETTINGS_ACTIVITY_COLLECTION,
                entityId: LANGUAGES_AREA,
                entityTitle: "Languages",
                changedFields: moved.details,
                metadata: {
                  area: LANGUAGES_AREA,
                  operation: change.kind,
                  languages: moved.languages,
                },
                actor,
              },
              { tx: drizzleHandleOf(tx) }
            );
          }
          return planned;
        },
        {
          retryCount: LOST_RACE_RETRIES,
          // MySQL runs a deadlock again of its own accord; a duplicate of English is asked here.
          retryWhen: error => wasEmpty && isUniqueViolation(error),
        }
      );
    } catch (error) {
      if (lostToChangeAtSameMoment(this.adapter, wasEmpty, error)) {
        throw NextlyError.conflict({
          reason: "state",
          message:
            "Another change to the languages was being saved at the same moment. Try again.",
        });
      }
      throw error;
    }
  }

  private refuseWhenLocked(): void {
    if (!this.registry.lockedByConfig) return;
    throw NextlyError.validation({
      errors: [
        {
          path: "languages",
          code: "languages_locked_by_config",
          message:
            "This site's languages are set in its configuration (the `localization` block), so they can only be changed there.",
        },
      ],
      logContext: { reason: "language-list-locked-by-config" },
    });
  }

  /** Refuses a default change while the current default has pending changes. */
  private async refusePendingDefaultChanges(): Promise<void> {
    const current = defaultCodeOf(await this.storedRows());
    refuseWhenPending(current, await pendingChangesIn(this.adapter, current));
  }

  private storedRows(): Promise<LanguageRow[]> {
    return this.adapter.transaction(tx =>
      tx.select<LanguageRow>(LANGUAGES_TABLE, { columns: [...COLUMNS] })
    );
  }
}

/** Which of the site's settings a languages row is about. */
const LANGUAGES_AREA = "languages";

/**
 * How each detail of a language is stored, which decides what counts as the
 * same value when a row names the details that moved (`sameStoredValue`).
 */
const LANGUAGE_DETAILS: Readonly<
  Record<
    "label" | "direction" | "fallback" | "position" | "isDefault" | "active",
    StoredAs
  >
> = {
  label: "text",
  direction: "text",
  // Kept as the JSON text of the codes, in order.
  fallback: "text",
  position: "number",
  isDefault: "flag",
  active: "flag",
};

/**
 * What a change moved, compared with the rows as they stood, read under its
 * lock: the codes of the languages it added or whose details moved, and the
 * names of those details, never a value. A language added counts every
 * detail it was given.
 */
function languagesMoved(
  before: LockedBaseline<LanguageRow[]>,
  planned: readonly LanguageRow[]
): { languages: string[]; details: string[] } {
  const was = new Map(before.value.map(row => [row.code, row]));
  const languages = new Set<string>();
  const details = new Set<string>();
  for (const row of planned) {
    const old = was.get(row.code);
    for (const detail of Object.keys(LANGUAGE_DETAILS) as Array<
      keyof typeof LANGUAGE_DETAILS
    >) {
      if (
        old === undefined ||
        !sameStoredValue(old[detail], row[detail], LANGUAGE_DETAILS[detail])
      ) {
        languages.add(row.code);
        details.add(detail);
      }
    }
  }
  return { languages: [...languages].sort(), details: [...details].sort() };
}

/** Refuses a default change while `current`, the default, has `pending` changes. */
function refuseWhenPending(current: string, pending: number): void {
  if (pending === 0) return;
  throw NextlyError.validation({
    errors: [
      {
        path: "code",
        code: "default_has_pending_changes",
        message: `"${current}" has ${pending} pending change(s). Publish or discard them before making another language the default.`,
      },
    ],
    logContext: { reason: "default-language-has-pending-changes", pending },
  });
}

/**
 * How many times a change that lost to one made at the same moment is run again. Each runs after
 * the adapter's wait, longer each time, by when the winner has committed; more than one is needed
 * only when MySQL picks the same change as the loser again.
 */
const LOST_RACE_RETRIES = 3;

/**
 * Whether a change failed for losing to one made at the same moment. With nothing stored,
 * PostgreSQL and SQLite refuse the second insert of English as a duplicate. MySQL's locked read of
 * an empty table takes a gap lock in each transaction, so each insert waits on the other's, and
 * MySQL rolls one back as a deadlock instead, as it does for a deadlock at the loser's next
 * locked read (`writeChange`).
 */
function lostToChangeAtSameMoment(
  adapter: DrizzleAdapter,
  wasEmpty: boolean,
  error: unknown
): boolean {
  // A change refused for what it asks (`planLanguageChange`) lost no race.
  if (NextlyError.is(error)) return false;
  if (wasEmpty && isUniqueViolation(error)) return true;
  return (
    toDbError(adapter.getCapabilities().dialect, error).kind === "deadlock"
  );
}

/** The default language's code, English while nothing is stored. */
function defaultCodeOf(rows: readonly LanguageRow[]): string {
  return rows.find(row => row.active && row.isDefault)?.code ?? "en";
}

function toView(row: LanguageRow): LanguageView {
  return {
    code: row.code,
    label: row.label,
    direction: row.direction,
    fallback: fallbackCodes(row.fallback),
    position: Number(row.position),
    isDefault: Boolean(row.isDefault),
    active: Boolean(row.active),
  };
}

function byPosition(a: LanguageView, b: LanguageView): number {
  return a.position - b.position;
}
