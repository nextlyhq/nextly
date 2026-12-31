/**
 * Entity-agnostic companion `_locales` I/O helpers (i18n).
 *
 * The localized read/write engine originally lived only in the collection services. These
 * helpers factor the parts that are identical for collections, singles, AND components — the
 * companion schema shape, the split of a write into shared-vs-translatable columns, the
 * per-(parent, locale) upsert, and the physical-existence probe — so every entity type routes
 * translatable values to its companion the same way. The read side already has a shared helper
 * (`populateCompanionFields` in `../companion-join`); this module is the schema + write seam.
 *
 * @module domains/i18n/runtime/companion-io
 */

import { isNextBuildPhase } from "@nextlyhq/adapter-drizzle/build-phase";
import type {
  SqlParam,
  SupportedDialect,
  TransactionContext,
} from "@nextlyhq/adapter-drizzle/types";
import { and, eq, sql } from "drizzle-orm";

import type { RequestActor } from "../../../auth/request-actor";
import { isUniqueViolation } from "../../../database/errors";
import { NextlyError } from "../../../errors/nextly-error";
import type { VersionScopeKind } from "../../../schemas/versions/types";
import type { ColumnSpec } from "../../schema/pipeline/diff/types";
import {
  readIndexUniqueness,
  readPgColumnCollations,
} from "../../schema/pipeline/live-table-facts";
import { quoteIdent } from "../../schema/pipeline/sql-templates/identifier-quoting";
import { restatedColumn } from "../../schema/pipeline/sql-templates/mysql-live-restate";
import {
  fieldsStoredOnRow,
  type ColumnOrigin,
} from "../../schema/services/field-column-descriptor";
import { languageRevisionTable } from "../../schema/services/runtime-schema-generator";
import {
  CHANGED_AT_COLUMN,
  changerColumns,
  DOCUMENT_REVISION_COLUMN,
  translationChangeColumns,
} from "../../versions/document-revision";
import { resolveLocalizedFieldNames } from "../classify-fields";
import {
  COMPANION_STRUCTURAL_COLUMNS,
  COMPANION_UPDATED_AT_COLUMN,
} from "../companion-columns";
import type { LocalizedFieldRef } from "../companion-join";
import {
  companionColumnsThatCannotHold,
  judgeCompanionColumns,
} from "../migration/companion-column-holds";
import { companionIndexFacts } from "../migration/reconcile-companion";
import {
  recordedBeforeOf,
  type RecordedEntities,
  type RecordedEntity,
} from "../migration/recorded-before";
import {
  claimGuardCondition,
  clearI18nSeedPending,
  forgetI18nSeededFromMain,
  markI18nSeedPendingSeeded,
  readI18nSeededFromMain,
  readI18nSeedPending,
  recordI18nSeededFromMain,
  recordI18nSeedPending,
} from "../migration/transition-state";
import type {
  I18nSeedPending,
  I18nTransitionKind,
  TransitionStateStore,
} from "../migration/transition-state";
import { storesPerLanguage } from "../per-language-storage";
import {
  hasTranslationColumn,
  keepsTranslationsInside,
  pruneOverlay,
  sameShare,
  splitStoredValue,
  type SharedStructureShape,
} from "../shared-structure";

import {
  companionHasColumn,
  companionTableExists,
  mainTableHasColumns,
  type CompanionIntrospectAdapter,
  type CompanionWriteAdapter,
} from "./companion-probes";
import { toColumn, type CompanionFieldLike } from "./companion-schema-build";
import { encodeStamp } from "./companion-stamp-column";
import { localizableConfigEntities } from "./localizable-config-entities";

/**
 * A held transition, plus the condition a statement can carry to prove it is still held.
 *
 * The two travel together because they are only correct together: the token settles the claim
 * afterwards, and the guard is what keeps the one destructive statement from running for a claim
 * that has since moved on.
 */
interface CompanionClaim {
  token: string;
  guard: { key: string; value: string };
}

// The schema builder is a module of its own (`./companion-schema-build`), so a read path
// that needs only a companion's schema does not load this module's write, reconcile and
// seeding paths, nor what those load. Re-exported here so this module's surface is unchanged.
export {
  buildCompanionSchema,
  localizedFieldRefs,
  markNonTextFields,
} from "./companion-schema-build";
export type { CompanionSchema } from "./companion-schema-build";
// The physical probes are a module of their own (`./companion-probes`) for the same reason:
// readiness (`./companion-readiness`) asks them on every localized read and write, and must
// not load this module's write, reconcile and seeding paths to ask. Re-exported here so this
// module's surface is unchanged.
export {
  companionHasColumn,
  companionTableExists,
  mainTableHasColumns,
} from "./companion-probes";
export type { CompanionIntrospectAdapter } from "./companion-probes";

/**
 * Split a write payload into the values that stay on the main table (shared) and the values that
 * belong on the companion row (translatable). Keys not present in `data` are omitted from both
 * (partial updates touch only what was provided).
 */
export function splitLocalizedWrite(
  data: Record<string, unknown>,
  localizedFields: LocalizedFieldRef[],
  /**
   * What the keys of `data` are: the `column`s of a row already shaped for its table (a Single's,
   * after `keysToSnakeCase`), or the declared `name`s of a field group's instance, whose values
   * were judged under those names. A key of the other kind names no translated field here.
   */
  keyedBy: "column" | "name"
): {
  main: Record<string, unknown>;
  companion: Record<string, unknown>;
  /**
   * The structures of the repeaters and groups keeping one structure in every language, as
   * `main` holds them: each goes to the main row and its translatable values inside to the
   * companion's overlay column, and every language's overlay is pruned against it
   * (`pruneOverlaysOfRemovedRows`) once the write lands.
   */
  sharedStructures: SharedStructureWritten[];
} {
  const refByKey = new Map<string, LocalizedFieldRef>(
    localizedFields.map(ref => [ref[keyedBy], ref])
  );
  const main: Record<string, unknown> = {};
  const companion: Record<string, unknown> = {};
  const sharedStructures: SharedStructureWritten[] = [];
  for (const [key, value] of Object.entries(data)) {
    const ref = refByKey.get(key);
    if (ref?.sharedStructure) {
      // The structure stays on the main row for every language; this language's translatable
      // values inside go to its overlay.
      const split = splitSharedStructureWrite(ref, ref.sharedStructure, value);
      main[key] = split.written.structure;
      companion[ref.column] = split.overlay;
      sharedStructures.push(split.written);
    } else if (ref) {
      companion[ref.column] = value;
    } else {
      main[key] = value;
    }
  }
  return { main, companion, sharedStructures };
}

/**
 * Upsert the companion `_locales` row for `(parentId, locale)` with the provided localized
 * columns. Only the supplied columns are written; other locales' rows and other columns on this
 * row are untouched. Uses the composite PK `(_parent, _locale)` as the conflict target. No-op when
 * `companionData` is empty. Optionally stamps a per-locale `_status` (entities with Draft/Published).
 */
/**
 * How a companion write treats `_updated_at`.
 *
 * - `"stamp"` (default) — write the current time when the write carries translated content.
 * - `"omit"` — leave the column out of the statement entirely, for a companion that physically
 *   predates it. On an existing row this PRESERVES whatever stamp is there.
 * - `"clear"` — write NULL, for an archive replay, where the content being written is older than
 *   whatever the row currently holds and its true chronology is unknown.
 *
 * `"omit"` and `"clear"` are distinct because the conflict clause updates only the columns named:
 * omitting leaves an existing stamp standing, which is exactly wrong when the content beside it
 * is being replaced with something older.
 */
export type CompanionStampMode = "stamp" | "omit" | "clear";

/**
 * The `_updated_at` a companion write should carry, or nothing at all.
 *
 * Exported because TWO write paths reach the companion and both must answer this the same way.
 * The update path goes through {@link upsertCompanionRow}; the collection CREATE path inserts the
 * row directly through its transaction, so it spreads this in instead. A rule computed separately
 * at each would be one edit away from disagreeing, and the disagreement is silent: a locale
 * written by the path that forgot keeps a NULL stamp, reads as UNKNOWN, and is never reported
 * stale. Nobody notices a warning that does not appear.
 *
 * 🔴 CONTENT decides the stamp, not the write. `_updated_at` answers "when was this language last
 * WRITTEN", and a lifecycle transition writes no language. Stamping a `_status`-only change would
 * move the source's timestamp past every target and report the whole site as needing review on an
 * action that changed not one word — and publishing a stale target would clear its warning while
 * the translation still said what it said.
 *
 * Structural columns are subtracted rather than `_status` alone, so a further structural column
 * added later cannot be mistaken for content. Note `_status` arrives BOTH ways — inside
 * `companionData` on an ordinary update, and as the separate `status` argument — so testing the
 * argument alone would miss the common path.
 *
 * @returns `{ _updated_at }` when the write carries translated content, `{}` otherwise, so the
 *   caller can spread it unconditionally.
 */
export function companionContentStamp(
  companionData: Record<string, unknown>,
  companionTableName: string,
  dialect: SupportedDialect,
  now?: Date
): Record<string, unknown> {
  const writesContent = Object.keys(companionData).some(
    column => !COMPANION_STRUCTURAL_COLUMNS.has(column)
  );
  if (!writesContent) return {};
  return {
    // 🔴 Encoded the way Drizzle would encode it, not handed to the driver raw.
    //
    // A `Date` bound straight to a driver writes the LOCAL wall clock into a column that records
    // no time zone, while every timestamp Drizzle writes is UTC. On a UTC server the two agree and
    // nothing looks wrong, which is why the difference survives CI — and this comparison reads
    // BOTH bases, because the back-fill seeds from Drizzle-written version rows. A mixed pair can
    // order backwards, which inverts the staleness answer rather than degrading it.
    [COMPANION_UPDATED_AT_COLUMN]: encodeStamp(
      new Date(now?.getTime() ?? Date.now()),
      companionTableName,
      dialect
    ),
  };
}

export async function upsertCompanionRow(
  adapter: CompanionWriteAdapter,
  companionTableName: string,
  parentId: string,
  locale: string,
  companionData: Record<string, unknown>,
  status?: string,
  options: {
    now?: Date;
    updatedAt?: CompanionStampMode;
    /**
     * Who made this save, when it is a save of the document: the row's version counter is then
     * incremented (a row this creates starts at its default, 1) and its last changer recorded,
     * in this same statement. Absent for a write that is not a save of the language, such as an
     * archive replay.
     */
    savedBy?: RequestActor;
    /**
     * Set when this save already took the row's next version with
     * {@link claimCompanionRevision}: the counter is then not moved a second
     * time. The changer is still written, the same one the claim wrote.
     */
    revisionClaimed?: boolean;
  } = {}
): Promise<void> {
  const withStatus =
    status !== undefined
      ? { ...companionData, _status: status }
      : companionData;
  // Counted BEFORE the timestamp is added, so "nothing to write" still means nothing to write.
  // Stamping first would turn every no-op call into a real write that moves `_updated_at` without
  // any content changing — and since staleness is `source._updated_at > target._updated_at`, that
  // is not a harmless extra row touch: it would mark every other locale stale against a source
  // that nobody edited.
  if (Object.keys(withStatus).length === 0) return;

  // `_updated_at`: when THIS locale was last written. Bound as a `Date`, which every dialect handles —
  // node-postgres and mysql2 serialize it natively, and the SQLite adapter converts it to epoch
  // seconds in `sanitizeSqliteValue`, on BOTH surfaces this function runs over (the adapter's
  // `executeQuery` and a transaction's `execute` via `companionWriteVia`). Verified rather than
  // assumed: the two paths sanitize in different functions, and a `Date` that survived one and
  // not the other would work in a test and throw in production.
  //
  // Opt-out rather than opt-in, because the failure of forgetting is silent. A locale written
  // through a path that skipped the stamp keeps a NULL `_updated_at`, reads as UNKNOWN, and is
  // never reported stale — the warning simply never fires for it, and nobody notices a warning
  // that does not appear.
  //
  // The two non-default modes look alike and are NOT interchangeable, which is why they are named
  // rather than expressed as one boolean.
  //
  // `"omit"` leaves the column out of the statement, for a companion that physically predates it
  // where naming it would fail outright. On an existing row that PRESERVES whatever stamp is
  // there.
  //
  // `"clear"` writes NULL, for an archive replay. Preserving would be wrong there: this upsert
  // replaces a row's content with OLDER archived text, so a locale translated after localization
  // was re-enabled but before `i18n:restore` ran would keep its recent stamp on restored content
  // and read as current. Omitting the column looks like the same thing and is not, because the
  // conflict clause updates only the columns named — the untouched stamp survives.
  //
  // 🔴 CONTENT decides the stamp, not the write. `_updated_at` answers "when was this language
  // last WRITTEN", and a lifecycle transition writes no language. Publishing the source locale is
  // a `_status` change and nothing else — stamping it would move the source's timestamp past
  // every target's and report the whole site as needing review, on an action that changed not one
  // word. The reverse is as bad: publishing a stale target would clear its warning while the
  // translation still says what it said.
  //
  // Structural columns are subtracted rather than `_status` alone, so a further one added to the
  // companion later cannot be mistaken for content by this test. Note `_status` arrives BOTH ways
  // — inside `companionData` on an ordinary update, and as the `status` argument — so testing the
  // argument alone would miss the common path.
  //
  // This also settles a divergence between endpoints: `publishAllLocales` writes `_status` with a
  // raw UPDATE that never reaches this function, so a publish through that path could not stamp
  // anyway. Two lifecycle transitions now behave the same way whichever endpoint performs them.
  const withStamp =
    options.updatedAt === "omit"
      ? withStatus
      : options.updatedAt === "clear"
        ? { ...withStatus, [COMPANION_UPDATED_AT_COLUMN]: null }
        : {
            ...withStatus,
            ...companionContentStamp(
              companionData,
              companionTableName,
              adapter.dialect,
              options.now
            ),
          };
  const withChanger =
    options.savedBy === undefined
      ? withStamp
      : {
          ...withStamp,
          ...translationChangeColumns(
            options.savedBy,
            adapter.dialect,
            options.now
          ),
        };
  const cols = Object.keys(withChanger);

  const isMysql = adapter.dialect === "mysql";
  const q = (id: string) => (isMysql ? `\`${id}\`` : `"${id}"`);
  const params: unknown[] = [];
  const ph = () =>
    adapter.dialect === "postgresql" ? `$${params.length}` : "?";

  // A date field's value is bound as its column stores it, the UTC wall clock, as every write
  // through the translation table's model binds it (`fieldColumnDriverValue`). Bound as a bare
  // `Date`, node-postgres sends the Node process's local wall clock, which a `timestamp` column
  // keeps; mysql2 is pinned to UTC and SQLite stores epoch seconds, so only PostgreSQL differs.
  const { fieldColumnDriverValue } = await import(
    "../../schema/services/runtime-schema-generator"
  );
  const bound = (value: unknown): unknown =>
    adapter.dialect === "postgresql" && value instanceof Date
      ? fieldColumnDriverValue("postgresql", "timestamp", value)
      : value;

  const allCols = ["_parent", "_locale", ...cols];
  const valuePlaceholders = allCols
    .map(c => {
      params.push(
        c === "_parent"
          ? parentId
          : c === "_locale"
            ? locale
            : c === COMPANION_UPDATED_AT_COLUMN
              ? withChanger[c]
              : bound(withChanger[c])
      );
      return ph();
    })
    .join(", ");

  // An existing row's counter moves by one in the conflict branch, from the row's own value under
  // the lock the upsert holds; an inserted row takes the column default.
  const increment =
    options.savedBy === undefined || options.revisionClaimed
      ? []
      : [
          isMysql
            ? `${q(DOCUMENT_REVISION_COLUMN)} = ${q(DOCUMENT_REVISION_COLUMN)} + 1`
            : `${q(DOCUMENT_REVISION_COLUMN)} = ${q(companionTableName)}.${q(DOCUMENT_REVISION_COLUMN)} + 1`,
        ];
  const conflict = isMysql
    ? `ON DUPLICATE KEY UPDATE ${[...cols.map(c => `${q(c)} = VALUES(${q(c)})`), ...increment].join(", ")}`
    : `ON CONFLICT (${q("_parent")}, ${q("_locale")}) DO UPDATE SET ${[
        ...cols.map(c => `${q(c)} = excluded.${q(c)}`),
        ...increment,
      ].join(", ")}`;

  await adapter.executeQuery(
    `INSERT INTO ${q(companionTableName)} (${allCols.map(q).join(", ")}) ` +
      `VALUES (${valuePlaceholders}) ${conflict}`,
    params
  );
}

/**
 * Take a translation row's next version for a save judged on it, as that
 * save's first write of the row, before it writes anything else: a
 * compare-and-set, so it succeeds only when the row still holds the version
 * the save was made from (`expected`), and a stale save is found with
 * nothing of it written.
 *
 * `expected` 0 means the save was made with no row in this language: the
 * row is inserted bare, with its counter at the column default (1) and this
 * save's changer, and its values follow in {@link upsertCompanionRow}. A row
 * already there means someone else's save created it since.
 *
 * Takes no lock on a row that is not there. A locking read of an absent
 * translation row locks a range of the table's key on MySQL, and two
 * documents' first translations that each lock the same range and then
 * insert into it deadlock. Every writer of a document's translation rows
 * holds the document's own row lock first, so nothing else moves this row
 * between the claim and the write that follows it.
 *
 * @returns Whether the row was claimed; false when it is out of date.
 */
export async function claimCompanionRevision(
  tx: Pick<TransactionContext, "getDrizzle" | "execute">,
  dialect: SupportedDialect,
  companionTableName: string,
  parentId: string,
  locale: string,
  expected: number,
  savedBy: RequestActor
): Promise<boolean> {
  if (expected > 0) {
    // Through the translation table's revision model, which declares the
    // counter, the changer and its time; it encodes the time as the row's
    // other writes store it.
    const table = languageRevisionTable(dialect, companionTableName);
    const update = tx
      .getDrizzle<ClaimsRows>()
      .update(table as never)
      .set({
        [DOCUMENT_REVISION_COLUMN]: sql`${sql.identifier(DOCUMENT_REVISION_COLUMN)} + 1`,
        ...changerColumns(savedBy),
        [CHANGED_AT_COLUMN]: new Date(),
      })
      .where(
        and(
          eq(table._parent as never, parentId),
          eq(table._locale as never, locale),
          eq(table[DOCUMENT_REVISION_COLUMN] as never, expected)
        )
      );
    // MySQL answers how many rows changed; the others return them.
    if (dialect === "mysql") {
      const result: unknown = await update;
      const header = (Array.isArray(result) ? result[0] : result) as {
        affectedRows?: number;
      };
      return header?.affectedRows === 1;
    }
    const rows = await update.returning({ parent: table._parent });
    return rows.length === 1;
  }

  // The bare row, through the same revision model: its values follow in the
  // upsert above, on the same transaction. Its counter takes the column's
  // default, 1.
  const table = languageRevisionTable(dialect, companionTableName);
  const insert = tx
    .getDrizzle<InsertsRows>()
    .insert(table as never)
    .values({
      _parent: parentId,
      _locale: locale,
      ...changerColumns(savedBy),
      [CHANGED_AT_COLUMN]: new Date(),
    });
  if (dialect === "mysql") {
    // A duplicate fails this statement alone: MySQL keeps the transaction,
    // which the rest of a batch goes on with.
    try {
      await insert;
      return true;
    } catch (error) {
      if (isUniqueViolation(dialect, error)) return false;
      throw error;
    }
  }
  // PostgreSQL would abort the whole transaction on a failed insert, so the
  // conflict is answered by the statement itself, with the row it inserted.
  const rows = await insert
    .onConflictDoNothing()
    .returning({ parent: table._parent });
  return rows.length === 1;
}

/** A Drizzle handle that updates rows, as `getDrizzle()` answers it. */
/** A Drizzle handle that inserts rows, as `getDrizzle()` answers it. */
interface InsertsRows {
  insert(table: never): {
    values(values: Record<string, unknown>): PromiseLike<unknown> & {
      onConflictDoNothing(): {
        returning(fields: Record<string, unknown>): PromiseLike<unknown[]>;
      };
    };
  };
}

interface ClaimsRows {
  update(table: never): {
    set(values: Record<string, unknown>): {
      where(condition: unknown): PromiseLike<unknown> & {
        returning(fields: Record<string, unknown>): PromiseLike<unknown[]>;
      };
    };
  };
}

/**
 * Present a transaction as the write surface {@link upsertCompanionRow} takes.
 *
 * There is exactly one difference between an adapter and a transaction here: the NAME of the
 * raw-SQL method. `CompanionWriteAdapter.executeQuery` and `TransactionContext.execute` have the
 * same `(sql, params) => Promise<T[]>` shape; only the dialect has to be supplied separately,
 * because a transaction does not carry one.
 *
 * That difference is the entire reason a SECOND hand-written companion upsert existed inside
 * `collection-mutation-service.ts` — the collection write path holds a `tx`, could not pass it
 * here, and grew its own copy of the same INSERT ... ON CONFLICT. Naming the difference in one
 * place is what lets one upsert serve both, so a column added to the companion row (such as
 * `_updated_at`) is written by every path rather than by whichever one the author remembered.
 *
 * @param tx - The caller's open transaction; writes land on its connection, not a pooled one.
 * @param dialect - Read from the calling service, since a transaction does not expose it.
 */
export function companionWriteVia(
  tx: {
    execute<T = unknown>(sql: string, params?: SqlParam[]): Promise<T[]>;
  },
  dialect: SupportedDialect
): CompanionWriteAdapter {
  return {
    dialect,
    // The cast is the one place the two surfaces disagree: `executeQuery` declares `unknown[]`
    // and `execute` declares `SqlParam[]`. The values are companion column values plus the
    // parent id and locale, which is exactly what the previous call site already passed — it
    // simply passed them through a `tx: any`, so nothing checked them at all. Narrowing here
    // is stricter than what it replaces, not looser.
    executeQuery: <T = unknown>(
      sql: string,
      params?: unknown[]
    ): Promise<T[]> => tx.execute<T>(sql, params as SqlParam[] | undefined),
  };
}

/** A repeater's or group's structure as one write put it on the main row. */
export interface SharedStructureWritten {
  /** The field's name, which its rows' provenance records are kept under. */
  field: string;
  /** The overlay column on the translation table. */
  column: string;
  /** The structure written, as stored (JSON text allowed). */
  structure: unknown;
  shape: SharedStructureShape;
  /**
   * The structure the main row held before the write, where the writer read it
   * (`withStructuresBefore`): a component instance whose type changed since then
   * loses every language's text of it (`pruneOverlay`).
   */
  before?: unknown;
}

/**
 * `written` with the structure each container held before the write, read off `stored` (the main
 * row before it), under the field's name or its column as the row spells it. What lets a prune
 * tell a component instance that changed type (`pruneOverlay`).
 */
export function withStructuresBefore(
  written: readonly SharedStructureWritten[],
  stored: Readonly<Record<string, unknown>> | undefined
): SharedStructureWritten[] {
  if (stored === undefined) return [...written];
  return written.map(entry => ({
    ...entry,
    before: storedStructureOf(stored, entry),
  }));
}

/**
 * A container's structure as a stored row holds it: under its field's name, as a row read through
 * the runtime model keys it, else under its column, as a statement's row does. The one lookup
 * every reader of a container's stored structure takes.
 */
export function storedStructureOf(
  stored: Readonly<Record<string, unknown>>,
  field: { field: string; column: string }
): unknown {
  return Object.hasOwn(stored, field.field)
    ? stored[field.field]
    : stored[field.column];
}

/**
 * One written value of a repeater or group keeping one structure in every language
 * (`splitStoredValue`): the structure for the main row, as the write prunes every language's
 * overlay against it, and this language's overlay for the translation row. The one split every
 * write path takes.
 */
export function splitSharedStructureWrite(
  ref: Pick<LocalizedFieldRef, "name" | "column">,
  shape: SharedStructureShape,
  value: unknown
): { written: SharedStructureWritten; overlay: unknown } {
  const { structure, overlay } = splitStoredValue(value, shape);
  return {
    written: { field: ref.name, column: ref.column, structure, shape },
    overlay: storedOverlay(overlay),
  };
}

/**
 * An overlay as it is stored: one holding no text (every value blank, or none) is no translation,
 * stored as none, so every reader that asks whether a language is translated (status, filters, the
 * source a value came from) reads this language as untranslated, as a read falling back already
 * does. The one rule every write of an overlay keeps, a write's and a removed row's prune alike.
 */
function storedOverlay(overlay: unknown): unknown {
  return sameShare(overlay, {}) ? null : overlay;
}

/**
 * The shared structures `payload` puts on the main row: one for each repeater or group of
 * `localizedFields` that keeps one structure in every language, found under its field name or
 * its column, as the main row's write carries it. What a write that holds no split of its own
 * prunes every language's overlay against (`pruneOverlaysOfRemovedRows`).
 */
export function sharedStructuresIn(
  payload: Record<string, unknown>,
  localizedFields: readonly LocalizedFieldRef[]
): SharedStructureWritten[] {
  return localizedFields.flatMap(field => {
    if (!field.sharedStructure) return [];
    const key = Object.hasOwn(payload, field.column)
      ? field.column
      : Object.hasOwn(payload, field.name)
        ? field.name
        : null;
    return key === null
      ? []
      : [
          {
            field: field.name,
            column: field.column,
            structure: payload[key],
            shape: field.sharedStructure,
          },
        ];
  });
}

/** Minimal Drizzle-select surface the overlay pruning reads translation rows through. */
interface OverlaySelectDb {
  select: (projection: Record<string, unknown>) => {
    from: (table: unknown) => {
      where: (cond: unknown) => Promise<Record<string, unknown>[]>;
    };
  };
}

/**
 * Drop, from every language's translation row of `parentId`, the overlay entries of rows a write
 * removed from a repeater's structure (`pruneOverlay`), on the write's transaction. A structure
 * is one for every language, so its rows' translations go with them everywhere at once, rather
 * than lingering until a row given the same id reads them back.
 *
 * Only a row whose overlay changed is rewritten, and without moving its `_updated_at`, its
 * version or its changer: removing a row in one language is not a new translation in another.
 */
export async function pruneOverlaysOfRemovedRows(
  tx: {
    getDrizzle<T = unknown>(): T;
    execute<T = unknown>(sql: string, params?: SqlParam[]): Promise<T[]>;
  },
  dialect: SupportedDialect,
  args: {
    companionTable: unknown;
    companionTableName: string;
    parentId: string;
    written: readonly SharedStructureWritten[];
    /**
     * The languages whose overlay this write put down itself: theirs is the new structure's
     * text already, so a changed component type takes nothing of it.
     */
    writtenLocales?: readonly string[];
  }
): Promise<void> {
  if (args.written.length === 0) return;
  const fresh = new Set(args.writtenLocales ?? []);
  const table = args.companionTable as Record<string, unknown>;
  const projection: Record<string, unknown> = { _locale: table._locale };
  for (const { column } of args.written) projection[column] = table[column];
  const rows = await tx
    .getDrizzle<OverlaySelectDb>()
    .select(projection)
    .from(args.companionTable)
    .where(eq(table._parent as never, args.parentId));
  for (const row of rows) {
    const changed: Record<string, unknown> = {};
    const isFresh = fresh.has(String(row._locale));
    for (const { column, structure, shape, before } of args.written) {
      const stored = row[column];
      if (stored === null || stored === undefined) continue;
      const pruned = pruneOverlay(
        stored,
        structure,
        shape,
        isFresh ? undefined : before
      );
      if (!pruned.changed) continue;
      const kept = storedOverlay(pruned.overlay);
      changed[column] = kept === null ? null : JSON.stringify(kept);
    }
    if (Object.keys(changed).length === 0) continue;
    await upsertCompanionRow(
      companionWriteVia(tx, dialect),
      args.companionTableName,
      args.parentId,
      String(row._locale),
      changed,
      undefined,
      { updatedAt: "omit" }
    );
  }
}

/**
 * Why a code-first run that starts an entity's translation must not copy its values into the
 * translations table that survived turning translation off, or undefined when it may.
 *
 * Turning translation off keeps the translations table, and turning it back on copies the main
 * table's values into that table's columns before the push, and before the reconcile judges a
 * column. A field changed while translation was off may have outgrown its column there, which
 * would cut or refuse its values (a decimal's added digits rounded away). So such a column is
 * judged first, by the rule a column taken as a field's own is judged by
 * (`companionColumnsThatCannotHold`), and the run is refused before anything is copied, pushed or
 * dropped. Only a run whose recorded entity was not translated is asked: undefined
 * `recordedBefore` judges nothing.
 */
export async function survivingCompanionRefusal(
  adapter: CompanionIntrospectAdapter,
  args: {
    tableName: string;
    fields: CompanionFieldLike[];
    dialect: SupportedDialect;
    builtBy: ColumnOrigin;
    recordedBefore?: RecordedEntity | null;
  }
): Promise<Error | undefined> {
  if (args.recordedBefore === undefined) return undefined;
  if (args.recordedBefore?.localized === true) return undefined;
  const live = await liveCompanionColumns(adapter, args.tableName);
  if (live.length === 0) return undefined;
  // The fields a row holds, a group with no name's among them.
  const fields = fieldsStoredOnRow(args.fields);
  const translated = new Set(resolveLocalizedFieldNames(fields, true));
  const cannotHold = companionColumnsThatCannotHold({
    fields: fields.filter(f => translated.has(f.name)),
    live,
    dialect: args.dialect,
    builtBy: args.builtBy,
    surface: "code",
  });
  return cannotHold.length > 0
    ? new Error(cannotHold.map(c => c.refusal.message).join(" "))
    : undefined;
}

/**
 * Refuses a run whose translated entities' companions hold a column the column reconcile would
 * refuse (`judgeCompanionColumns`): one that cannot hold a field the run newly translates, or one
 * that cannot be widened to a field the run changed. `nextly migrate` asks this once its migration
 * files have applied and before their metadata is recorded. Its reconcile runs after the metadata,
 * so a refusal there left the registry on the new definitions, and the next run judged the same
 * change as made before and only warned. Asked here, a refusal leaves the registry as it was, and
 * the next run is refused the same way. Undefined `recordedBefore` judges nothing.
 */
export async function refuseCompanionColumnsThatCannotHold(
  adapter: CompanionIntrospectAdapter,
  config: Parameters<typeof localizableConfigEntities>[0],
  recordedBefore: RecordedEntities | undefined,
  /**
   * The table each field group is stored in, by slug: on a site whose storage moved to the
   * current names, a group's translations table is `fg_<slug>_locales`, which no slug alone says.
   * Absent, the legacy derivation.
   */
  fieldGroupTable?: (slug: string) => string
): Promise<void> {
  if (recordedBefore === undefined) return;
  const reasons: string[] = [];
  const errors: { path: string; code: string; message: string }[] = [];
  const judged: {
    kind: I18nTransitionKind;
    slug: string;
    entity: ReturnType<typeof localizableConfigEntities>[number][1][number];
    tableName: string;
  }[] = [];
  for (const [kind, group, resolveTableName] of localizableConfigEntities(
    config,
    fieldGroupTable
  )) {
    for (const entity of group) {
      // Every entity kept per language: a translated one, or any under
      // `experimental.perLanguageStorage`, whose translatable fields live in its companion too.
      if (!entity.slug || !storesPerLanguage(entity)) continue;
      judged.push({
        kind,
        slug: entity.slug,
        entity,
        tableName: resolveTableName(entity),
      });
    }
  }
  // Every companion's columns from one read of the catalog (`liveColumnsOfEach`): this only
  // judges, changing no table, so the read holds for each of them, where reading companion by
  // companion cost a round trip per translated entity.
  const liveByTable = await liveColumnsOfEach(
    adapter,
    judged.map(({ tableName }) => `${tableName}_locales`)
  );
  for (const { kind, slug, entity, tableName } of judged) {
    const live = liveByTable.get(`${tableName}_locales`) ?? [];
    if (live.length === 0) continue;
    // The fields a row holds, a group with no name's among them.
    const fields = fieldsStoredOnRow(entity.fields ?? []);
    const translated = new Set(resolveLocalizedFieldNames(fields, true));
    const { refused } = judgeCompanionColumns({
      fields: fields.filter(f => translated.has(f.name)),
      recordedBefore: recordedBeforeOf(recordedBefore, kind, slug) ?? null,
      live,
      dialect: adapter.dialect,
      builtBy: "codeFirst",
    });
    for (const { refusal } of refused) {
      errors.push({ ...refusal, path: `${slug}.${refusal.path}` });
      reasons.push(
        `The translations table for "${slug}" (${tableName}_locales): ${refusal.message}`
      );
    }
  }
  if (errors.length === 0) return;
  // The CLI prints a refusal's context, so its reasons travel there as well as in its errors.
  throw NextlyError.validation({ errors, logContext: { reasons } });
}

/**
 * What the column reconcile needs besides reading: a transaction, which holds one connection for
 * a MySQL statement built from the catalog in a session variable (`restatedColumn`).
 */
export interface CompanionReconcileAdapter extends CompanionIntrospectAdapter {
  transaction<T>(
    work: (tx: { execute(sql: string): Promise<unknown> }) => Promise<T>
  ): Promise<T>;
}

/**
 * Alters each `widen` column of `table` to the type its field declares, which holds everything the
 * column holds, and keeps the rest of the column's definition as it is.
 *
 * - PostgreSQL: `ALTER COLUMN ... TYPE` keeps the column's NULL rule and default but sets the new
 *   type's default collation, so a collation of the column's own is restated with its schema
 *   (`readPgColumnCollations`). A decimal's new precision rewrites the table.
 * - MySQL: `MODIFY COLUMN` drops whatever it does not restate, so the statement is built from the
 *   column's own catalog entry with only its type changed (`restatedColumn`), on one connection.
 *   It can rebuild the table.
 * - SQLite enforces no size, so nothing is ever widened there.
 *
 * Each column is one statement that commits on its own. A failure is reported and answers false:
 * the columns already widened stay so, and the next run, which judges the columns again, widens
 * the rest.
 */
async function widenCompanionColumns(
  adapter: CompanionReconcileAdapter,
  table: string,
  widen: readonly { column: string; type: string }[],
  onError?: (error: unknown) => void
): Promise<boolean> {
  if (widen.length === 0) return true;
  try {
    if (adapter.dialect === "postgresql") {
      const q = (name: string) => quoteIdent(name, "postgresql");
      const collations = await readPgColumnCollations(
        adapter.getDrizzle(),
        table
      );
      for (const { column, type } of widen) {
        const collation = collations.get(column);
        // Named with its schema, so a collation outside the search path is the one restated.
        await adapter.executeQuery(
          `ALTER TABLE ${q(table)} ALTER COLUMN ${q(column)} TYPE ${type}` +
            (collation === undefined
              ? ""
              : ` COLLATE ${q(collation.schema)}.${q(collation.name)}`)
        );
      }
    } else if (adapter.dialect === "mysql") {
      for (const { column, type } of widen) {
        await adapter.transaction(async tx => {
          for (const statement of restatedColumn(table, column, { type })) {
            await tx.execute(statement);
          }
        });
      }
    }
    return true;
  } catch (error) {
    onError?.(error);
    return false;
  }
}

/**
 * Add localized columns an EXISTING companion is missing. No-op when the companion is absent —
 * creating it is {@link ensureCompanionTable}'s job.
 *
 * Needed because a companion is created once and then never revisited, while the entity's field
 * list keeps moving. Marking a further field localized on an already-localized entity leaves the
 * companion a column short, and the write splits that value straight into a column that is not
 * there.
 *
 * **Additive only, deliberately.** A field that stops being localized leaves its companion column
 * in place rather than dropping it: this runs unattended, and `db:sync` persists registry metadata
 * BEFORE its destructive prompt, so a drop here would execute even for an operator who then
 * declined the change. An unused column is recoverable; a dropped one is not.
 *
 * Issues DDL, so it belongs to `db:sync` and never to boot — a running deployment must not alter
 * its own schema because a config file changed.
 */
/**
 * The version scope an i18n entity kind records its history under, or `undefined` when it records
 * none — which is what decides whether `_updated_at` can be back-filled for it.
 *
 * Stated once rather than at each call site, because the two are the same question and a second
 * spelling of it would let one unattended path seed a companion the other leaves blank, for the
 * same entity, with nothing to indicate which ran.
 *
 * `fieldGroup` maps to `undefined` structurally: `nextly_versions.scope_kind` has no member for
 * it, so there is no history to read and NULL is the true answer rather than a gap.
 *
 * `single` maps to `undefined` by SCOPE, not by structure — Singles do have version history, and
 * seeding from it would work. It is withheld because nothing surfaces the signal for a Single:
 * there is no Singles worklist, so a back-fill there would populate a column no screen reads,
 * while committing every future reader to whatever it happened to seed.
 *
 * This bounds the BACK-FILL alone. `upsertCompanionRow` stamps every companion write whatever the
 * entity, so Singles accumulate truthful timestamps from now on; only their history stays
 * unknown, which is the same state any locale with no durable versions is in.
 */
export function versionScopeForEntityKind(
  kind: I18nTransitionKind
): VersionScopeKind | undefined {
  return kind === "collection" ? "collection" : undefined;
}

/** The entity a seed's records are kept under. */
interface SeedRecordOwner {
  slug: string;
  kind?: I18nTransitionKind;
  transitionStore?: TransitionStateStore;
}

/**
 * Forgets each copy from a main column that the main table no longer has
 * (`forgetI18nSeededFromMain`): once the column is gone, no move is left to copy it again.
 */
async function forgetCopiesOfDroppedColumns(
  owner: SeedRecordOwner,
  liveMain: readonly ColumnSpec[]
): Promise<void> {
  if (!owner.transitionStore || !owner.kind) return;
  const standing = new Set(liveMain.map(c => c.name));
  const copied = await readI18nSeededFromMain(
    owner.transitionStore,
    owner.kind,
    owner.slug
  );
  await forgetI18nSeededFromMain(
    owner.transitionStore,
    owner.kind,
    owner.slug,
    copied.filter(column => !standing.has(column))
  );
}

/** Records the copied `columns` the main table still has (`recordI18nSeededFromMain`). */
async function recordCopiesStillOnMain(
  owner: Required<SeedRecordOwner>,
  columns: readonly string[],
  liveMain: readonly ColumnSpec[]
): Promise<void> {
  const standing = new Set(liveMain.map(c => c.name));
  await recordI18nSeededFromMain(
    owner.transitionStore,
    owner.kind,
    owner.slug,
    columns.filter(column => standing.has(column))
  );
}

/**
 * Brings an existing companion's translated columns in step with the entity's fields, additively.
 * Resolves false when it reported a failure through `onError`, a refused column among them, so
 * the caller builds nothing more on the companion's columns this run.
 */
export async function reconcileCompanionColumns(
  adapter: CompanionReconcileAdapter,
  args: {
    /**
     * Which builder made the main table. This function CREATES or ALTERS the physical companion, so
     * its columns have to match the ones the main table's builder would produce — a translatable
     * field bounded here while the same declaration is unbounded on main refuses in one language
     * what it accepts in another.
     */
    builtBy: ColumnOrigin;
    slug: string;
    tableName: string;
    fields: CompanionFieldLike[];
    dialect: SupportedDialect;
    status?: boolean;
    /**
     * Which version scope this entity's history is recorded under, enabling the `_updated_at`
     * back-fill. Omit for an entity with no version history — a field group — where
     * NULL is the true answer rather than a gap.
     */
    versionScope?: VersionScopeKind;
    /**
     * The entity as the registry recorded it before this run changed it (`recordedBeforeOf`), so
     * a field the run newly translates is told from one translated before it. `null` for an
     * entity the registry did not hold, every translated field of which is new. Left out by a
     * caller that judges nothing.
     */
    recordedBefore?: RecordedEntity | null;
    /**
     * The site's default language: a container's overlay column added here, for a container whose
     * text is on the main table already, is seeded with it as that language's
     * (`buildOverlaySeedStatements`). Left out, nothing is seeded.
     */
    defaultLocale?: string;
    /**
     * Which kind of entity this is, with the store below: the two name the seed-pending record
     * (`recordI18nSeedPending`). Given both and a default locale, the columns the reconcile adds
     * are recorded before any statement runs and cleared once their seed lands, and a record a
     * crashed run left behind re-seeds here.
     */
    kind?: I18nTransitionKind;
    transitionStore?: TransitionStateStore;
  },
  onError?: (error: unknown) => void,
  /** Told of a column left as it is that cannot hold its field, which fails nothing. */
  onWarning?: (message: string) => void
): Promise<boolean> {
  const companionTableName = `${args.tableName}_locales`;
  // Every column the companion holds: translated fields', and the overlay columns of repeaters and
  // groups keeping translations inside, added like any other missing column. Hoisted so the
  // concurrency recheck in the catch can reuse it.
  // Read from the fields a row holds, a group with no name's among them, as the spec is built.
  const desired = fieldsStoredOnRow(args.fields).filter(f =>
    hasTranslationColumn(f, true)
  );
  // Whether the companion's columns are left in step: false once a failure is reported, so the
  // caller builds nothing more on them, such as a unique index over a column this run refused.
  let failed = false;
  const fail = (error: unknown) => {
    failed = true;
    onError?.(error);
  };
  try {
    if (!(await companionTableExists(adapter, companionTableName)))
      return !failed;
    if (desired.length === 0) return !failed;

    const { introspectLiveSnapshot } = await import(
      "../../schema/pipeline/diff/introspect-live"
    );
    const snapshot = await introspectLiveSnapshot(
      adapter.getDrizzle(),
      adapter.dialect,
      [companionTableName]
    );
    const liveColumns =
      snapshot.tables.find(t => t.name === companionTableName)?.columns ?? [];
    const run: ReconcileRun = {
      adapter,
      args,
      companionTableName,
      desired,
      present: new Set(liveColumns.map(c => c.name)),
      fail,
    };
    if (!(await takeColumnsTranslatedBefore(run, liveColumns, onWarning))) {
      return !failed;
    }
    // `_status` is deliberately NOT reconciled here. Adding the column is one statement and
    // backfilling the default-locale row from the main row is another, and the pair cannot be
    // made retryable from physical shape alone: when the ADD lands and the backfill does not,
    // every later run sees the column present, concludes the companion is in step, and leaves
    // previously published content reading as draft while reporting success. MySQL commits DDL
    // implicitly, so the two cannot be made atomic there either.
    //
    // Deciding it correctly needs a record of whether the backfill has run — the localization
    // transition state this codebase does not keep yet. Until it does, switching Draft/Published
    // on for an already-localized entity belongs to the migration path, which fails loudly on a
    // missing column rather than silently hiding published rows.
    //
    // The localized-column reconcile below has no such weakness: a missing column is visible on
    // every run, so a partial apply simply finishes on the next one.
    const hasStatus = run.present.has("_status");

    // `_updated_at` IS reconciled here, and the contrast with `_status` above is the
    // whole justification rather than an inconsistency.
    //
    // `_status` cannot be added unattended because ADD-then-back-fill is not retryable from
    // physical shape alone: if the ADD lands and the back-fill does not, every later run sees the
    // column present, concludes the companion is in step, and leaves published content reading as
    // draft. The half-applied state is a LIE that repairs itself into permanence.
    //
    // `_updated_at`'s half-applied state is NULL, and NULL already means UNKNOWN to the only
    // thing that reads it — the staleness comparison, which answers "not stale and not known"
    // rather than "fine". The back-fill is guarded by `WHERE _updated_at IS NULL`, so a later run
    // finishes what a partial one started. Nothing degrades into a false statement, so the
    // reasoning that keeps `_status` out does not reach this column.
    const hasUpdatedAt = run.present.has(COMPANION_UPDATED_AT_COLUMN);

    if (!companionHasStatusItNeeds(run, hasStatus)) return !failed;

    // Nothing missing — the overwhelmingly common case, and worth leaving before the statement
    // builder runs. `hasUpdatedAt` is part of the condition rather than a separate check: a
    // companion whose translated columns are all present but which predates `_updated_at` still
    // has work to do, and testing the localized columns alone would return here and leave every
    // such companion permanently unstamped.
    //
    // 🔴 An entity with a VERSION SCOPE never leaves here, and that is deliberate. Its
    // `_updated_at` back-fill owes a statement whose completion physical shape cannot report: a
    // successfully back-filled row whose locale had no durable history is NULL, exactly like one
    // that was never seeded. So the reconcile re-issues the guarded UPDATE rather than inferring
    // completion from the column being present — see `buildUpdatedAtBackfill`. An entity with no
    // version scope emits no back-fill at all, so for it this stays a plain early return.
    const columnsInStep =
      hasUpdatedAt && desired.every(f => run.present.has(toColumn(f.name)));

    // A copy a crash interrupted is finished ahead of the in-step check below
    // (`recoverPendingSeed`): a column whose ADD landed and whose seed never ran is present, so
    // the check would otherwise leave it unseeded for good.
    const inputs = await readRecoveryInputs(run);
    if (inputs === undefined) return !failed;
    if (!(await recoverPendingSeed(run, inputs, hasStatus))) return !failed;

    if (columnsInStep && args.versionScope === undefined) return !failed;

    await addMissingColumns(run, hasStatus, hasUpdatedAt);
    await seedAddedColumns(run, hasStatus);
  } catch (error) {
    // Same check-then-act window as the create path: a concurrent sync or reload may have added
    // the very columns this run was adding, and `ADD COLUMN` is not idempotent. Treat "the shape
    // we wanted is now present" as success, whoever produced it.
    //
    // 🔴 SHAPE only. This says nothing about the `_updated_at` back-fill having run, and must not
    // be read as though it did — a back-filled row whose locale had no durable history is NULL,
    // exactly like one never seeded, so no introspection can report that. The back-fill is
    // re-issued on the next reconcile instead of being inferred complete here.
    if (await companionShapeIsPresent(adapter, companionTableName, desired))
      return !failed;
    fail(error);
  }
  return !failed;
}

/** What `reconcileCompanionColumns` is asked to bring in step. */
type CompanionReconcileArgs = Parameters<typeof reconcileCompanionColumns>[1];

/** One reconcile's inputs and its failure report, shared by its phases. */
interface ReconcileRun {
  adapter: CompanionReconcileAdapter;
  args: CompanionReconcileArgs;
  companionTableName: string;
  /** The fields with a column on the companion, as the spec is built. */
  desired: CompanionFieldLike[];
  /** The companion's columns as the run found them. */
  present: ReadonlySet<string>;
  /** Reports a failure, after which the run leaves the companion's columns as they are. */
  fail: (error: unknown) => void;
}

/**
 * A column already there is taken as its field's. For a field this run newly translates it may be
 * another field's leftover, so it is taken only if it can hold the field's values, judged as the
 * Schema Builder judges it. A field translated before the run had its column then, and the column
 * is widened when the field now declares a wider one (`planColumnsTranslatedBefore`). What cannot
 * be taken or widened stops the reconcile before it changes anything, and the run is told which
 * column and why. Resolves false where the run stops.
 */
async function takeColumnsTranslatedBefore(
  run: ReconcileRun,
  liveColumns: readonly ColumnSpec[],
  onWarning: ((message: string) => void) | undefined
): Promise<boolean> {
  if (run.args.recordedBefore === undefined) return true;
  const { refused, plan } = judgeCompanionColumns({
    fields: run.desired,
    recordedBefore: run.args.recordedBefore,
    live: liveColumns,
    dialect: run.args.dialect,
    builtBy: run.args.builtBy,
  });
  if (refused.length > 0) {
    run.fail(new Error(refused.map(c => c.refusal.message).join(" ")));
    return false;
  }
  for (const warning of plan.warn) onWarning?.(warning.refusal.message);
  return widenCompanionColumns(
    run.adapter,
    run.companionTableName,
    plan.widen,
    run.fail
  );
}

/**
 * Draft/Published was switched on after this companion was created, so `_status` is now required
 * and absent. Reconciling it is unsafe (see `reconcileCompanionColumns`) — but returning quietly
 * is worse than either: the caller persists `status: true`, reports success, and every later
 * per-locale status read or write hits a column that is not there. It is reported, so `db:sync`
 * exits non-zero and the operator learns now rather than at the next publish. False where it is.
 *
 * Only this direction is a problem. Status switched OFF while the column remains is harmless: the
 * column is simply unused, and the additive policy keeps it.
 */
function companionHasStatusItNeeds(
  run: ReconcileRun,
  hasStatus: boolean
): boolean {
  if (run.args.status !== true || hasStatus) return true;
  run.fail(
    new Error(
      `The translations table ${run.companionTableName} predates Draft/Published being enabled ` +
        `for "${run.args.slug}", so it has no _status column. Run \`nextly migrate\` to add it: ` +
        `an unattended sync cannot, because adding the column and back-filling the ` +
        `default locale's status cannot be retried safely if only the first half lands.`
    )
  );
  return false;
}

/**
 * The recovery's own inputs: the seed-pending record and the main table's columns, with each copy
 * of a main column that is gone forgotten. A failure of either read is reported rather than left
 * to the reconcile's catch: that catch takes the columns' presence as success, so a run whose
 * recovery could not even see what was owed would end reporting success over a seed it never ran.
 * Undefined where it failed.
 */
async function readRecoveryInputs(run: ReconcileRun): Promise<
  | {
      pending: I18nSeedPending | undefined;
      liveMain: readonly ColumnSpec[];
    }
  | undefined
> {
  const { args } = run;
  try {
    const pending =
      args.transitionStore && args.kind
        ? await readI18nSeedPending(args.transitionStore, args.kind, args.slug)
        : undefined;
    const liveMain = await liveColumnsOf(run.adapter, args.tableName);
    await forgetCopiesOfDroppedColumns(args, liveMain);
    return { pending, liveMain };
  } catch (error) {
    run.fail(error);
    return undefined;
  }
}

/**
 * Finishes a copy a crash interrupted. The seed is re-issued with `keepWritten`, the same guard the
 * original seed had — a value written since the add is kept, and only what the interrupted copy
 * still owed is filled. The locale comes from the record, never from today's configuration.
 *
 * A record marked `seeded` is the copy that RAN and whose clearing a crash cut short. Its values
 * are already in place, so it is only cleared, and the seed is not re-issued: re-issuing it would
 * read a later deliberate `null` save as an unfilled copy and copy main's stale value back over
 * it. The run goes on after it, so the columns this run still owes are added (`columnsInStep`
 * keeps an in-step companion from doing more). A record without the mark is the copy still owed,
 * and is seeded. Resolves false where the run stops.
 */
async function recoverPendingSeed(
  run: ReconcileRun,
  inputs: {
    pending: I18nSeedPending | undefined;
    liveMain: readonly ColumnSpec[];
  },
  hasStatus: boolean
): Promise<boolean> {
  const { pending, liveMain } = inputs;
  const { args } = run;
  if (
    pending === undefined ||
    pending.columns.length === 0 ||
    args.defaultLocale === undefined
  ) {
    return true;
  }
  if (pending.seeded === true) {
    await clearSeededRecord(args, pending.columns, liveMain);
    return true;
  }
  const onMainNow = new Set(liveMain.map(c => c.name));
  // The pending columns the companion has, for a field it holds, standing on main or not.
  const owed = (standing: boolean) =>
    pending.columns.filter(
      column =>
        run.present.has(column) &&
        onMainNow.has(column) === standing &&
        run.desired.some(f => toColumn(f.name) === column)
    );
  // A pending column the main table no longer holds was moved by the apply's own join step,
  // which copies the value as it drops the column: nothing is owed for it, and a record that
  // names only such columns is cleared rather than left to linger.
  const moved = owed(false);
  if (
    moved.length > 0 &&
    args.transitionStore &&
    args.kind &&
    moved.length === pending.columns.length
  ) {
    await clearI18nSeedPending(
      args.transitionStore,
      args.kind,
      args.slug,
      moved
    );
    return false;
  }
  const interrupted = owed(true);
  if (interrupted.length === 0) return true;
  return reseedInterrupted(run, pending, interrupted, {
    status: hasStatus && onMainNow.has("status"),
  });
}

/** A record whose copy ran: its columns still on main are recorded copied, and it is cleared. */
async function clearSeededRecord(
  owner: SeedRecordOwner,
  columns: readonly string[],
  liveMain: readonly ColumnSpec[]
): Promise<void> {
  if (!owner.transitionStore || !owner.kind) return;
  // The copy ran: its columns still on the main table are the companion's from now on.
  await recordCopiesStillOnMain(
    { ...owner, transitionStore: owner.transitionStore, kind: owner.kind },
    columns,
    liveMain
  );
  await clearI18nSeedPending(
    owner.transitionStore,
    owner.kind,
    owner.slug,
    columns
  );
}

/**
 * The guarded seed of the `interrupted` columns, in the record's own language. These columns were
 * not born here, so a failure cannot take them back out: the run fails and the next one re-issues
 * the seed again. Resolves false where it failed.
 */
async function reseedInterrupted(
  run: ReconcileRun,
  pending: I18nSeedPending,
  interrupted: readonly string[],
  options: { status: boolean }
): Promise<boolean> {
  const { args } = run;
  try {
    const { buildOverlaySeedStatements } = await import(
      "../migration/generate-up"
    );
    for (const stmt of buildOverlaySeedStatements(
      {
        dialect: args.dialect,
        mainTable: args.tableName,
        companionTable: run.companionTableName,
        defaultLocale:
          pending.sourceLocale !== ""
            ? pending.sourceLocale
            : (args.defaultLocale ?? ""),
      },
      interrupted,
      options
    )) {
      await run.adapter.executeQuery(stmt);
    }
    const dropped = await releaseRequiredOnMain(run, interrupted);
    // The copy has run; the record now says so, and the next boot only clears it. A crash before
    // this write leaves the record unmarked, and the next boot re-issues the seed — which keeps
    // what was written in between.
    await settleSeedRecords(
      args,
      interrupted.filter(column => !dropped.includes(column)),
      dropped
    );
  } catch (error) {
    run.fail(error);
    return false;
  }
  return true;
}

/**
 * The required main columns among `copied`, made writable once their values are in the
 * translations table: a translated field's value is written there, so the main insert leaves its
 * column out, and one still NOT NULL refuses every create. A container's main column keeps its
 * structure and is left as it is. Relaxed where the database can; SQLite cannot, so there the
 * column is dropped, its indexes first, as the create of a translations table drops it
 * (`buildLocalizationUpStatements`). Run after the copy and before the record is marked, so a run
 * that stops in between copies again and relaxes then. Answers the columns it dropped.
 */
async function releaseRequiredOnMain(
  run: ReconcileRun,
  copied: readonly string[]
): Promise<string[]> {
  const { args } = run;
  const plain = new Set(
    run.desired
      .filter(f => !keepsTranslationsInside(f, true))
      .map(f => toColumn(f.name))
  );
  const required = (await liveColumnsOf(run.adapter, args.tableName))
    .filter(
      c => c.nullable === false && copied.includes(c.name) && plain.has(c.name)
    )
    .map(c => c.name);
  if (required.length === 0) return [];
  const { indexDropsBeforeColumns, relaxNotNull } = await import(
    "../migration/generate-up"
  );
  if (args.dialect !== "sqlite") {
    await runStatementsInOrder(
      run.adapter,
      required.flatMap(column =>
        relaxNotNull(args.tableName, column, args.dialect)
      )
    );
    return [];
  }
  const { readTableIndexes } = await import(
    "../../schema/pipeline/live-table-facts"
  );
  await runStatementsInOrder(run.adapter, [
    ...indexDropsBeforeColumns(
      {
        dialect: args.dialect,
        mainTable: args.tableName,
        collection: args.slug,
      },
      required,
      await readTableIndexes(
        run.adapter.getDrizzle(),
        args.dialect,
        args.tableName
      )
    ),
    ...required.map(
      column =>
        `ALTER TABLE ${quoteIdent(args.tableName, args.dialect)} DROP COLUMN ${quoteIdent(column, args.dialect)}`
    ),
  ]);
  return required;
}

/**
 * After a seed has run: the pending record is marked seeded, the columns are recorded copied from
 * main columns that still stand (`recordI18nSeededFromMain`), and they are cleared off the pending
 * record. Marked before it is cleared, so a crash in between leaves a record the next boot clears
 * without re-copying; recorded copied, so the move that later drops the main columns does not copy
 * them again over what the author writes, or clears, meanwhile. `withoutCopy` names columns the
 * run settled with no copy behind them — a field whose column no main column ever held — cleared
 * off the record but not recorded copied, since no main column stands for them to keep a later
 * move from filling.
 */
async function settleSeedRecords(
  owner: SeedRecordOwner,
  columns: readonly string[],
  withoutCopy: readonly string[] = []
): Promise<void> {
  if (!owner.transitionStore || !owner.kind) return;
  await markI18nSeedPendingSeeded(
    owner.transitionStore,
    owner.kind,
    owner.slug
  );
  await recordI18nSeededFromMain(
    owner.transitionStore,
    owner.kind,
    owner.slug,
    columns
  );
  await clearI18nSeedPending(owner.transitionStore, owner.kind, owner.slug, [
    ...columns,
    ...withoutCopy,
  ]);
}

/**
 * Adds the companion's missing columns, additively. The columns are recorded as seed-pending
 * before any statement runs: MySQL commits DDL implicitly, so an add and its seed cannot be made
 * atomic, and a process that dies between them leaves the column present and unseeded — which
 * every later run would read as in step, and never copy the default language's value into.
 */
async function addMissingColumns(
  run: ReconcileRun,
  hasStatus: boolean,
  hasUpdatedAt: boolean
): Promise<void> {
  const { args, desired, present } = run;
  // Feed the canonical builder the columns that already exist as `oldLocalized`, so what it
  // emits is exactly the difference. `old` is a subset of `new` by construction here, which
  // is what keeps the result additive.
  const { buildCompanionReconcileStatements } = await import(
    "../migration/reconcile-companion"
  );
  const statements = buildCompanionReconcileStatements({
    slug: args.slug,
    tableName: args.tableName,
    oldLocalized: desired.filter(f => present.has(toColumn(f.name))),
    newLocalized: desired,
    dialect: args.dialect,
    // Report the companion's ACTUAL status shape on both sides, so the builder sees no status
    // change and emits only the column difference — never an ADD or DROP of `_status`.
    builtBy: args.builtBy,
    status: hasStatus,
    companionHasStatus: hasStatus,
    // Introspected, so `false` is a measurement rather than a default. The builder distinguishes
    // it from `undefined` — "nobody looked" — precisely because an unconditional ADD COLUMN
    // would fail on every companion that already has the column.
    companionHasUpdatedAt: hasUpdatedAt,
    versionScope: args.versionScope,
    companionExists: true,
  });
  if (args.transitionStore && args.kind && args.defaultLocale !== undefined) {
    await recordI18nSeedPending(
      args.transitionStore,
      args.kind,
      args.slug,
      desired.map(f => toColumn(f.name)).filter(c => !present.has(c)),
      args.defaultLocale
    );
  }
  for (const stmt of statements) {
    await run.adapter.executeQuery(stmt);
  }
}

/**
 * Seeds the columns this run added. A container whose overlay column was added now and whose text
 * is on the main table already (one an earlier release kept shared, now keeping its text apart):
 * the default language's overlay is seeded from it, as `migrate:create` and the Builder seed it.
 * Left empty, a first save in another language writes the structure without that text, and the
 * default language's text is gone. Run once: the column is present on every later run, so a seed
 * that fails takes its columns back out (`withdrawUnseededOverlays`) and fails the run, and the
 * next run finds them missing, adds them again and seeds them.
 *
 * Every newly added translated column, not only a container's overlay: a plain translated field
 * that the fix moved off the row (one inside a group with no name) has its value still on the
 * main column at this point, and seeding the default language's companion row from it keeps that
 * text readable. Left out, the column is empty and the stored text is gone from every read.
 */
async function seedAddedColumns(
  run: ReconcileRun,
  hasStatus: boolean
): Promise<void> {
  const { args } = run;
  const defaultLocale = args.defaultLocale;
  if (defaultLocale === undefined) return;
  const added = run.desired
    .map(f => toColumn(f.name))
    .filter(column => !run.present.has(column));
  const onMain = new Set(
    (await liveColumnsOf(run.adapter, args.tableName)).map(c => c.name)
  );
  const seeded = added.filter(column => onMain.has(column));
  const { buildOverlaySeedStatements } = await import(
    "../migration/generate-up"
  );
  if (added.length === 0) return;
  // The columns whose main column this run dropped (`releaseRequiredOnMain`): from then on the
  // translations table holds their only copy.
  let dropped: string[] = [];
  try {
    for (const stmt of buildOverlaySeedStatements(
      {
        dialect: args.dialect,
        mainTable: args.tableName,
        companionTable: run.companionTableName,
        defaultLocale,
      },
      seeded,
      { status: hasStatus && onMain.has("status") }
    )) {
      await run.adapter.executeQuery(stmt);
    }
    dropped = await releaseRequiredOnMain(run, seeded);
    // Every column this run added leaves the pending record, whatever its seed had to do: one
    // whose field is brand new has no main column to copy from, and a record naming it would
    // spend the next reconcile clearing itself instead of adding the columns that run owes, and
    // keep a later join from copying a main column the field gains after being shared.
    await settleSeedRecords(
      args,
      seeded.filter(column => !dropped.includes(column)),
      [...added.filter(column => !onMain.has(column)), ...dropped]
    );
  } catch (error) {
    // Not left to the reconcile's catch, which takes the columns' presence as success: here the
    // columns are present and the seed they were added for is not done. The pending record
    // stays, so the next run seeds them again after taking them out. A column whose main column
    // was dropped stays: its copy is done and is the only one, and the next run clears its
    // record, its main column gone.
    run.fail(
      await withdrawUnseededOverlays(
        run.adapter,
        run.companionTableName,
        seeded.filter(column => !dropped.includes(column)),
        args.dialect,
        error
      )
    );
  }
}

/**
 * Takes out the overlay columns a failed seed was owed, so the next reconcile finds them missing,
 * adds them and seeds them again: with the columns left in place, every later run would read the
 * companion as in step and never seed them. Each was added by this run and holds only what the
 * failed seed may have copied in, which the next run copies again. Returns the error to report:
 * the seed's, or, when a column cannot be taken out, one naming the columns left unseeded, since
 * the next run will not seed those by itself.
 */
async function withdrawUnseededOverlays(
  adapter: CompanionReconcileAdapter,
  companionTableName: string,
  columns: readonly string[],
  dialect: SupportedDialect,
  seedError: unknown
): Promise<unknown> {
  const left: string[] = [];
  for (const column of columns) {
    try {
      await adapter.executeQuery(
        `ALTER TABLE ${quoteIdent(companionTableName, dialect)} DROP COLUMN ${quoteIdent(column, dialect)}`
      );
    } catch {
      left.push(column);
    }
  }
  if (left.length === 0) return seedError;
  const reason =
    seedError instanceof Error ? seedError.message : String(seedError);
  return new Error(
    `The default language's text was not copied into ${companionTableName} (${left.join(", ")}): ` +
      `${reason}. The columns could not be taken out again, so a later run will not copy it: ` +
      `drop them and run again.`
  );
}

/**
 * Does the live companion now carry every column this reconcile wanted?
 *
 * Answers only the physical shape, and answers `false` when it cannot look: a table that cannot
 * be re-read has not been shown to be healthy, so the caller reports its original error rather
 * than swallowing it on the strength of a failed check.
 */
async function companionShapeIsPresent(
  adapter: CompanionIntrospectAdapter,
  companionTableName: string,
  desired: CompanionFieldLike[]
): Promise<boolean> {
  try {
    const { introspectLiveSnapshot } = await import(
      "../../schema/pipeline/diff/introspect-live"
    );
    const after = await introspectLiveSnapshot(
      adapter.getDrizzle(),
      adapter.dialect,
      [companionTableName]
    );
    const now = new Set(
      after.tables
        .find(t => t.name === companionTableName)
        ?.columns.map(c => c.name) ?? []
    );
    return (
      now.has(COMPANION_UPDATED_AT_COLUMN) &&
      desired.every(f => now.has(toColumn(f.name)))
    );
  } catch {
    return false;
  }
}

/**
 * Whether an EXISTING companion physically has the per-locale `_status` column. Used by the
 * runtime reconcile to decide whether a later Draft/Published toggle must ADD/DROP `_status`
 * on an already-provisioned companion.
 */
export async function companionHasStatusColumn(
  adapter: CompanionIntrospectAdapter,
  companionTableName: string
): Promise<boolean> {
  return companionHasColumn(adapter, companionTableName, "_status");
}

/**
 * Every column `<tableName>_locales` has in this database, read from the table itself: the answer
 * a planner needs when an earlier apply may have stopped part-way and left the companion in a
 * shape the registry does not record. Empty when there is no companion.
 */
export async function companionColumnNames(
  adapter: CompanionIntrospectAdapter,
  tableName: string
): Promise<string[]> {
  return (await liveCompanionColumns(adapter, tableName)).map(c => c.name);
}

/**
 * The same columns of `<tableName>_locales`, each as this database declares it (type, size,
 * nullability), so a preflight that judges a column's definition and one that needs only its name
 * share one read. Empty when there is no companion.
 */
export async function liveCompanionColumns(
  adapter: CompanionIntrospectAdapter,
  tableName: string
): Promise<readonly ColumnSpec[]> {
  return liveColumnsOf(adapter, `${tableName}_locales`);
}

/** `tableName`'s columns as this database has them; empty when the table is missing. */
export async function liveColumnsOf(
  adapter: CompanionIntrospectAdapter,
  tableName: string
): Promise<readonly ColumnSpec[]> {
  return (await liveColumnsOfEach(adapter, [tableName])).get(tableName) ?? [];
}

/**
 * `liveColumnsOf` for several tables from one read of the catalog: each name's columns, empty for
 * one that is missing. For a caller that reads many tables with no change to them in between,
 * which table by table cost a round trip of each catalog query per table.
 */
async function liveColumnsOfEach(
  adapter: CompanionIntrospectAdapter,
  tableNames: readonly string[]
): Promise<Map<string, readonly ColumnSpec[]>> {
  const { introspectLiveSnapshot } = await import(
    "../../schema/pipeline/diff/introspect-live"
  );
  const snapshot = await introspectLiveSnapshot(
    adapter.getDrizzle(),
    adapter.dialect,
    [...new Set(tableNames)]
  );
  return new Map(
    tableNames.map(name => [
      name,
      snapshot.tables.find(t => t.name === name)?.columns ?? [],
    ])
  );
}

/**
 * What this database holds for a companion transition planned against it, read the one way for
 * every path that reconciles a companion in-process (the collection's schema dialog, a Single's
 * and a field group's reconcile):
 * - `existingMainColumns`: the translatable columns the main table still carries. A disable must
 *   not re-add one that is already there, and must still restore it: presence says the column
 *   exists, never that its value is current, because every localized write went to the companion
 *   alone.
 * - `presentOnCompanion`: the companion columns the new fields' translated fields already have. An
 *   apply that moved a value and stopped before the registry recorded it left its column in place.
 * - `liveCompanionColumns`: every companion column, so a rename, a move or a drop an earlier apply
 *   already made is not made again.
 * - `liveCompanionIndexes` and `liveCompanionNotUnique`: the indexes the companion actually
 *   carries. Read from the database rather than inferred from the fields, because configuration
 *   is not proof of a database object: an entity marked translated and unique before the rule was
 *   enforced carries the flags and no index, and a plan that believed the flags created nothing,
 *   leaving later writes unconstrained.
 *
 * The companion's columns are read once and serve two of these.
 */
export async function liveCompanionShape(
  adapter: CompanionIntrospectAdapter,
  args: {
    tableName: string;
    oldFields: readonly CompanionFieldLike[];
    newFields: readonly CompanionFieldLike[];
    builtBy: ColumnOrigin;
    companionExists: boolean;
  }
): Promise<{
  existingMainColumns: string[];
  presentOnCompanion?: string[];
  liveCompanionColumns?: string[];
  liveCompanionDefinitions?: Readonly<Record<string, ColumnSpec>>;
  liveCompanionIndexes?: readonly string[];
  liveCompanionNotUnique?: readonly string[];
}> {
  const { tableName, companionExists } = args;
  const liveSpecs = companionExists
    ? await liveCompanionColumns(adapter, tableName)
    : undefined;
  const live = liveSpecs?.map(c => c.name);
  return {
    existingMainColumns: (
      await localizedColumnsOnMain(adapter, tableName, args.oldFields)
    ).map(c => c.name),
    presentOnCompanion:
      live === undefined
        ? undefined
        : await translatedColumnsOnCompanion(
            adapter,
            { tableName, fields: args.newFields, builtBy: args.builtBy },
            live
          ),
    liveCompanionColumns: live,
    // Each companion column as it is, whose wider type and default a column restored to the main
    // table takes back (`carriedDefinition`).
    ...(liveSpecs
      ? {
          liveCompanionDefinitions: Object.fromEntries(
            liveSpecs.map(c => [c.name, c] as const)
          ),
        }
      : {}),
    // Only for a companion that exists: there are no indexes on a table that is about to be
    // created, and the transition plans its creates from that.
    ...(companionExists
      ? companionIndexFacts(
          await readIndexUniqueness(
            adapter.getDrizzle(),
            adapter.dialect,
            `${tableName}_locales`
          )
        )
      : {}),
  };
}

/**
 * The companion columns `<tableName>_locales` already has for `fields`' translated fields, for a
 * reconcile to take the companion as it is: an apply that moved a field's value and dropped its
 * main column, then stopped before the registry recorded it, leaves that column in place, and the
 * next apply must not add it again.
 */
export async function translatedColumnsOnCompanion(
  adapter: CompanionIntrospectAdapter,
  args: {
    tableName: string;
    fields: readonly CompanionFieldLike[];
    builtBy: ColumnOrigin;
  },
  /** The companion's columns, when the caller already read them. */
  columns?: readonly string[]
): Promise<string[]> {
  const present = new Set(
    columns ?? (await companionColumnNames(adapter, args.tableName))
  );
  const { fieldToLocalizedColumnSpec } = await import(
    "../migration/field-to-column-spec"
  );
  // The fields a row holds, a group with no name's among them.
  const fields = fieldsStoredOnRow(args.fields);
  return resolveLocalizedFieldNames([...fields], true).flatMap(name => {
    const field = fields.find(f => f.name === name);
    const column = field
      ? fieldToLocalizedColumnSpec(field, adapter.dialect, args.builtBy)?.name
      : undefined;
    return column && present.has(column) ? [column] : [];
  });
}

/**
 * Boot/db:sync helper: physically create the companion `<tableName>_locales` table if it does
 * not already exist. CREATION ONLY — the table is left empty, so an entity that already holds
 * content on its main table will read null for every localized field until that content is
 * copied across; a successful return is not evidence that it was. Idempotent and safe to run on
 * every boot — a no-op once the table exists (or when the entity has no translatable fields).
 * This is the
 * db:sync/dev-boot counterpart to the migration-owned companion creation (`nextly migrate`), so a
 * code-first localized collection / single / component gets a working companion without a manual
 * migrate step. Best-effort: a failure (e.g. main table not yet created) is swallowed so it
 * retries on the next boot.
 *
 * Returns whether THIS call created the table. Only true at the one moment an entity crosses from
 * unlocalized to localized, which is the only moment the current default locale is a safe answer
 * to "what language is the content on the main table in". Callers that record the transition read
 * this rather than assuming, because writing that record for a companion which already existed
 * would attach today's default to content written under some earlier one.
 */
/**
 * The entity's translatable columns that the MAIN table physically carries.
 *
 * Two callers, one question. Creation asks "would an empty companion here hide something" —
 * columns on main mean content may already be there, and once a companion exists every read
 * resolves through it. Disabling asks which columns it must not re-add but must still restore.
 * Both are the same physical fact, so they read it the same way rather than each introspecting
 * to its own shape.
 */
/** One translatable column the main table carries, and whether it accepts nulls. */
export interface MainColumnPresence {
  name: string;
  /**
   * False for a column that was required before localization. Once the companion exists its value
   * is written there instead, so the main insert omits it and the constraint fails every create.
   */
  nullable: boolean;
}

export async function localizedColumnsOnMain(
  adapter: CompanionIntrospectAdapter,
  tableName: string,
  localized: readonly CompanionFieldLike[]
): Promise<MainColumnPresence[]> {
  if (localized.length === 0) return [];
  const present = new Map(
    (await liveColumnsOf(adapter, tableName)).map(
      c => [c.name, c.nullable !== false] as const
    )
  );
  // The fields a row holds: a group with no name has no column of its own, and the fields it
  // lays out are the row's, so they are read in its place.
  return fieldsStoredOnRow(localized)
    .map(f => toColumn(f.name))
    .filter(column => present.has(column))
    .map(name => ({ name, nullable: present.get(name) === true }));
}

/**
 * The translatable columns that BOTH the main table and its companion physically carry.
 *
 * Copying a value in either direction needs a column at each end, and the two paths that copy —
 * restoring main from the companion when localization is turned off, and refreshing a stale
 * companion when it is turned back on — need the same intersection. Resolved in a single
 * introspection so the two sides cannot be observed at different moments, and shared so a column
 * counted as present by one copy direction is present for the other.
 *
 * Field flags are not consulted. Turning localization off usually clears them, and what can be
 * copied is decided by what exists.
 */
export async function localizedColumnsOnBothTables(
  adapter: CompanionIntrospectAdapter,
  tableName: string,
  companionTableName: string,
  fields: readonly CompanionFieldLike[]
): Promise<{
  companionExists: boolean;
  columns: string[];
  /**
   * Whether main carries `status` AND the companion carries `_status`.
   *
   * Publishing state is per-locale while an entity is localized, so it moves in the same
   * directions the values do and has to travel with them. Reported from this snapshot rather
   * than probed separately, for the reason the whole helper exists: an entity can gain or lose
   * Draft/Published in the same edit that changes its localization, and a status answer taken at
   * a different moment than the column list can describe a different table.
   */
  statusOnBoth: boolean;
}> {
  const { introspectLiveSnapshot } = await import(
    "../../schema/pipeline/diff/introspect-live"
  );
  const snapshot = await introspectLiveSnapshot(
    adapter.getDrizzle(),
    adapter.dialect,
    [tableName, companionTableName]
  );
  const columnsOf = (table: string) =>
    snapshot.tables.find(t => t.name === table)?.columns.map(c => c.name);
  const onMain = new Set(columnsOf(tableName) ?? []);
  const companionColumns = columnsOf(companionTableName);
  const onCompanion = new Set(companionColumns ?? []);
  const { fieldToLocalizedColumnSpec } = await import(
    "../migration/field-to-column-spec"
  );
  return {
    // Reported from the same snapshot as the columns, so a caller that has to decide whether the
    // companion is there at all cannot get that answer from a different moment than the columns
    // it then acts on.
    companionExists: companionColumns !== undefined,
    // The fields a row holds: a group with no name's are columns of both tables too.
    columns: fieldsStoredOnRow(fields)
      .map(
        f => fieldToLocalizedColumnSpec(f, adapter.dialect, "codeFirst")?.name
      )
      .filter((name): name is string => typeof name === "string")
      .filter(name => onMain.has(name) && onCompanion.has(name)),
    statusOnBoth: onMain.has("status") && onCompanion.has("_status"),
  };
}

/**
 * Whether creating a companion here would hide anything.
 *
 * Content is what makes it unsafe, not shape. A table that does not exist, or exists with no rows,
 * has nothing to mask — and that is the ordinary case for a new entity, which must be free to get
 * its companion from any caller or its localized writes are refused forever.
 *
 * With rows present, either of two things is enough to defer: translatable columns on the main
 * table hold values an empty companion would mask, and a Draft/Published entity needs a
 * default-locale row carrying each row's status or its published rows drop out of locale-aware
 * reads. The seeding plan treats both as work.
 *
 * The row probe is a raw statement, like the existence probe above it and for the same reason:
 * there is no table object to query through here. Both go when readiness moves to load time.
 */
async function creatingWouldHideContent(
  adapter: CompanionIntrospectAdapter,
  args: { tableName: string; status?: boolean },
  localized: readonly CompanionFieldLike[]
): Promise<boolean> {
  if (!(await mainTableExists(adapter, args.tableName))) return false;

  const columnsAtRisk = await localizedColumnsOnMain(
    adapter,
    args.tableName,
    localized
  );
  if (args.status !== true && columnsAtRisk.length === 0) return false;

  const q = (id: string) =>
    adapter.dialect === "mysql" ? `\`${id}\`` : `"${id}"`;
  const rows = await adapter.executeQuery(
    `SELECT 1 FROM ${q(args.tableName)} LIMIT 1`
  );
  return rows.length > 0;
}

/**
 * What an existing companion still owes, and in which language.
 *
 * Two different situations put content on the main table that the companion does not hold, and
 * they want opposite treatment for the rows the companion DOES hold — which is why this is a
 * shape rather than a locale string.
 */
export interface CompanionSeedDebt {
  /** The language the main table's values are in, as recorded when the transition began. */
  sourceLocale: string;
  /**
   * Whether the companion's existing rows in that locale must be overwritten from main.
   *
   * False while a first copy is still unfinished: the rows already there came from main, and
   * anything written since is a real translation that must survive.
   *
   * True when localization was turned off and back on. Main was authoritative in between, so those
   * rows are stale by definition and leaving them would revert every edit made while it was off.
   */
  overwriteExisting: boolean;
  /**
   * Only copy when the main table still physically carries translatable columns.
   *
   * Set for the operator-requested repair, whose job is to move VALUES that are sitting on main
   * into the companion. Without it, a Draft/Published entity qualifies on the strength of its
   * readable `status` alone and the copy manufactures a default-locale row for every entry that
   * lacks one — including entries deliberately authored in another language only, which have
   * nothing on main to move.
   *
   * Note this does not identify a legacy install. Nothing does: the push leaves translatable
   * columns on main for a from-birth entity too, so physical shape cannot tell a transition that
   * happened before records existed from one that never happened. That is what makes the repair
   * opt-in rather than inferred.
   */
  requireColumnsOnMain?: boolean;
  /**
   * Record the transition, called once the plan is known to describe real work and before any of
   * it runs.
   *
   * Not performed while resolving the debt, because resolving cannot yet tell whether there is
   * anything to do: a repair that turns out to be owed nothing must leave no trace. Ordering is
   * still the module's rule — the record goes in before the statements, since MySQL commits DDL
   * implicitly — because building the plan only reads.
   */
  claim?: () => Promise<CompanionClaim>;
}

/**
 * Turn an entity's recorded transition state into what its existing companion still owes.
 *
 * Every provisioning path needs the same mapping, and getting it wrong is silent: reading
 * `restored` as "nothing owed" leaves a re-enabled entity serving stale rows, and reading `seeded`
 * as owing a copy re-manufactures default-locale rows for entries deliberately authored only in
 * another language. Resolved once here so the paths cannot answer it differently.
 *
 * The locale comes from the record, never from today's configuration. A default locale that
 * changed since must not relabel values written under the old one, which is the reason the
 * transition is recorded rather than inferred.
 */
export async function resolveCompanionSeedDebt(
  store: TransitionStateStore,
  kind: I18nTransitionKind,
  slug: string,
  options: {
    /** The locale the app configures today. What a NEW transition labels main's content with. */
    defaultLocale: string;
    /**
     * Treat an entity with NO record as owing a copy.
     *
     * For installs that transitioned before transitions were recorded. They have a companion and
     * no marker, so nothing can tell whether their content was ever copied across — and the one
     * fact that cannot be re-derived is the language. An operator supplies it by running the
     * repair with their configured default locale, which is the whole of what was missing.
     *
     * Only ever passed by `nextly migrate`. Unattended provisioning must not assume this: a
     * from-birth localized entity is also untracked, and it owes nothing.
     */
    repairUntracked?: boolean;
  }
): Promise<CompanionSeedDebt | null> {
  const { beginI18nTransition, readI18nTransitionState } = await import(
    "../migration/transition-state"
  );
  const recorded = await readI18nTransitionState(store, kind, slug);

  const claimIn = async (
    sourceLocale: string,
    refresh: boolean
  ): Promise<CompanionClaim> => {
    const token = await beginI18nTransition(store, {
      kind,
      slug,
      sourceLocale,
      refresh,
    });
    // Built here because this is where the kind, the slug and the locale are all in hand, and the
    // statement that needs it is several calls down.
    return {
      token,
      guard: claimGuardCondition({
        kind,
        slug,
        sourceLocale,
        token,
        refresh,
      }),
    };
  };
  const claim = (refresh: boolean) => (): Promise<CompanionClaim> =>
    claimIn(options.defaultLocale, refresh);

  // A copy already recorded and unfinished. Continue it in the language it recorded — a default
  // locale that changed since must not relabel values written under the old one.
  //
  // Claimed, even though the record already exists. Resuming is doing the work, and the settlement
  // that follows has to name the claim it closes: without taking the transition over, this run
  // would finish the copy and then be unable to record that it had, leaving the marker `enabling`
  // for every later pass to re-run. Claiming also serialises two runs resuming at once — the one
  // that loses the conditional move stops rather than copying alongside the winner.
  if (recorded.status === "enabling") {
    return {
      sourceLocale: recorded.sourceLocale,
      // Whatever the interrupted claim owed. A re-enable over a companion that outlived a disable
      // records that its copy is destructive, because the state saying so — `restored` — is the one
      // the claim overwrote. Reading it back is what stops a crashed refresh being resumed as an
      // ordinary guarded seed, which would skip the stale rows and settle over them.
      overwriteExisting: recorded.refresh === true,
      claim: () => claimIn(recorded.sourceLocale, recorded.refresh === true),
    };
  }

  // The two cases below are NEW transitions, not continuations, so each records one before any
  // copy runs. Without that the copy would finish and `settleI18nTransition` would then refuse —
  // it has no `enabling` record to settle — leaving the marker untouched and the same failure
  // waiting on every retry. It is also the module's own ordering rule: the record goes in before
  // the statements, because MySQL commits DDL implicitly.

  // The companion outlived a disable. Main has been authoritative ever since and carries no
  // language of its own, so enabling now declares its content to be in TODAY's default — exactly
  // as a first enable does. The restore's locale described what main held at the time and has no
  // claim on what reads will look for once localization is back on; reusing it would label the
  // rows with a locale that may no longer even be configured, and hide every edit made while
  // localization was off.
  if (recorded.status === "restored") {
    return {
      sourceLocale: options.defaultLocale,
      overwriteExisting: true,
      // Recorded on the claim, because claiming replaces the `restored` state that says so.
      claim: claim(true),
    };
  }

  if (recorded.status === "untracked" && options.repairUntracked) {
    return {
      sourceLocale: options.defaultLocale,
      // Never overwriting: rows that already have a default-locale companion row are the ones a
      // previous transition did copy, and their translations must survive the repair.
      overwriteExisting: false,
      // The absence of a record is only evidence of a debt when main still holds the values.
      requireColumnsOnMain: true,
      claim: claim(false),
    };
  }
  return null;
}

/**
 * Runs `statements` in order. On MySQL they run on one connection: a column restated from the
 * database's own description of it (`restatedColumn`) is built in a session variable and run as a
 * prepared statement, which another pooled connection cannot see. MySQL commits each schema
 * statement as it runs, so this pins the connection and does not make the statements atomic.
 * `afterEach` runs once each statement has landed.
 */
async function runStatementsInOrder(
  adapter: CompanionIntrospectAdapter,
  statements: readonly string[],
  afterEach?: () => void
): Promise<void> {
  if (adapter.dialect === "sqlite") {
    // One transaction of the adapter (`inOneSqliteTransaction`): a statement SQLite refuses
    // part-way leaves nothing of the move applied.
    const { inOneSqliteTransaction } = await import(
      "../migration/sqlite-transaction"
    );
    await inOneSqliteTransaction(adapter, async () => {
      for (const statement of statements) {
        await adapter.executeQuery(statement);
        afterEach?.();
      }
    });
    return;
  }
  if (adapter.dialect !== "mysql") {
    for (const statement of statements) {
      await adapter.executeQuery(statement);
      afterEach?.();
    }
    return;
  }
  const db = adapter.getDrizzle<{
    transaction<T>(
      run: (tx: { execute(query: unknown): Promise<unknown> }) => Promise<T>
    ): Promise<T>;
  }>();
  await db.transaction(async tx => {
    for (const statement of statements) {
      await tx.execute(sql.raw(statement));
      afterEach?.();
    }
  });
}

/**
 * Finish a copy that an earlier run started and did not complete.
 *
 * The companion already exists, so its CREATE is not reissued — only the copy is, and only for the
 * rows that have no default-locale companion row yet. That `WHERE NOT EXISTS` is what makes this
 * safe to run repeatedly: a partially seeded companion keeps the rows it already has, and a fully
 * seeded one is a no-op. Re-copying instead would either collide on the composite primary key or
 * overwrite translations written since the transition.
 *
 * `overwriteExisting` adds a correlated UPDATE ahead of that insert, for the one case where the
 * rows already present are the stale ones: a companion that outlived a disable. The insert still
 * follows, because rows created while localization was off have no companion row at all.
 *
 * Nothing is dropped from the main table here. The interrupted run may or may not have relaxed or
 * removed its source columns, and the next schema apply reconciles that; this call is responsible
 * for the content, not the shape.
 */
async function resumeInterruptedSeed(
  adapter: CompanionIntrospectAdapter,
  args: {
    slug: string;
    tableName: string;
    dialect: SupportedDialect;
    /** Which builder made the main table — forwarded to the create it resumes. */
    builtBy: ColumnOrigin;
    status?: boolean;
    sourceLocale?: string;
    overwriteExisting?: boolean;
    requireColumnsOnMain?: boolean;
    claim?: () => Promise<CompanionClaim>;
    settleTransition?: (token: string | undefined) => Promise<boolean>;
  },
  newLocalized: CompanionFieldLike[],
  companionTableName: string,
  onError?: (error: unknown) => void
): Promise<boolean> {
  // The guard belongs to THIS path: it has read the transition record, so it knows the rows the
  // companion already holds are an interrupted copy to be kept rather than the stale remains of a
  // disable. The initial-create path has no such record and asks for the plain seed.
  // No overlay columns: only the copy is taken from the plan, never its CREATE.
  const plan = await buildSeedingCreateStatements(
    adapter,
    args,
    newLocalized,
    [],
    { guardSeed: true }
  );
  if (!plan) return false;

  // Everything the plan emits except the CREATE, which the interrupted run already ran.
  const copy = plan.filter(statement => !statement.startsWith("CREATE TABLE"));
  if (copy.length === 0) return false;

  try {
    // The plan is real, so the transition is recorded — before the first statement, and only now
    // that there is something for it to describe.
    const claimed = await args.claim?.();
    if (args.overwriteExisting) {
      const { columns, statusOnBoth } = await localizedColumnsOnBothTables(
        adapter,
        args.tableName,
        companionTableName,
        newLocalized
      );
      // Publishing state moves while localization is off too, and the surviving companion row
      // keeps whatever `_status` it held when it was last the authority. Refreshed alongside the
      // values, and only when BOTH tables physically carry the column — the entity may have gained
      // or lost Draft/Published in the same period. Read from the same snapshot as the columns, so
      // the two cannot describe the table at different moments.
      const refreshStatus = args.status === true && statusOnBoth;
      if (columns.length > 0 || refreshStatus) {
        // Through the query builder, not a generated statement string: this is a runtime data
        // move, and only the migration FILE needs SQL text. The seed statements below still go
        // through `executeQuery` because they carry DDL, which Drizzle cannot express.
        const { refreshDefaultLocaleFromMain } = await import(
          "./companion-copy"
        );
        await refreshDefaultLocaleFromMain(adapter, {
          tableName: args.tableName,
          companionTableName,
          fields: newLocalized,
          dialect: args.dialect,
          locale: args.sourceLocale ?? "",
          columns,
          status: refreshStatus,
          refreshStatus,
          // The claim, carried into the statement. This copy overwrites the companion's
          // default-locale rows, so a run displaced between claiming and reaching here would
          // destroy translations the run that displaced it has already seeded. Checking ownership
          // beforehand cannot prevent that; a condition the database evaluates with the update can.
          guard: claimed?.guard,
        });
      }
    }
    // Issued as generated. The seed carries its guard from `buildLocalizationUpStatements`,
    // which this path asks for — matching on a statement's leading text to decide whether to
    // rewrite it made the guard a property of whoever executed the statement rather than of the
    // statement itself.
    await runStatementsInOrder(adapter, copy);
    // The interrupted run's debt is discharged, so the record stops describing one.
    // A settlement that did not land means this run no longer holds the transition: someone took
    // it over while the copy ran. Reporting success would let the schema apply that follows drop
    // the main-table columns, and the taker may not have copied their values anywhere yet.
    if (
      args.settleTransition &&
      !(await args.settleTransition(claimed?.token))
    ) {
      onError?.(
        NextlyError.conflict({
          reason: "state",
          message:
            `Localization for "${args.slug}" was taken over by another process while its ` +
            `content was being copied, so this run could not record that the copy finished.`,
          logContext: { slug: args.slug },
        })
      );
      return false;
    }
    return true;
  } catch (error) {
    onError?.(error);
    return false;
  }
}

/**
 * Whether an entity's MAIN table is physically present.
 *
 * Asked through the canonical introspection helper rather than by running a probe query and
 * catching the failure: that shape is valid on SQLite and MySQL and poisons a transaction on
 * PostgreSQL, and it is the pattern the integration harness now fails tests for.
 *
 * Provisioning uses it to tell an entity that may hold content from one the schema apply has not
 * created yet — only the first can be seeded, and only the second has to wait for its main table
 * before a companion can carry a foreign key to it.
 */
export async function mainTableExists(
  adapter: CompanionIntrospectAdapter,
  tableName: string
): Promise<boolean> {
  const { introspectLiveSnapshot } = await import(
    "../../schema/pipeline/diff/introspect-live"
  );
  const snapshot = await introspectLiveSnapshot(
    adapter.getDrizzle(),
    adapter.dialect,
    [tableName]
  );
  return snapshot.tables.some(t => t.name === tableName);
}

/**
 * The create-plus-seed plan, or null when a plain create is what this entity needs.
 *
 * The Schema Builder's localization toggle has always copied the main table's values into the
 * companion as it creates it; the code-first path created an empty table and stopped, so turning
 * localization on in `nextly.config.ts` left existing content sitting on the main table with every
 * read resolving through an empty companion and returning null. Same product, two provisioning
 * paths, opposite outcomes — so this routes the second one through the plan the first already uses.
 *
 * Only the localized columns that PHYSICALLY exist on the main table are seeded from. A field
 * localized in the same change has no main column to copy, and a field name is not a column name
 * (`subTitle` lives at `sub_title`), so the physical shape decides rather than the config.
 *
 * Returns null when there is nothing to copy — no source locale, or no localized column present on
 * main — because then the seeding plan and a plain create produce the same table, and the simpler
 * path is the one already covered by its own tests.
 */
async function buildSeedingCreateStatements(
  adapter: CompanionIntrospectAdapter,
  args: {
    slug: string;
    tableName: string;
    dialect: SupportedDialect;
    /** Which builder made the main table — the companion it creates has to match. */
    builtBy: ColumnOrigin;
    status?: boolean;
    sourceLocale?: string;
    requireColumnsOnMain?: boolean;
  },
  newLocalized: CompanionFieldLike[],
  /** Repeaters and groups keeping translations inside: their overlay columns are created empty. */
  overlays: readonly CompanionFieldLike[],
  options: { guardSeed?: boolean } = {}
): Promise<string[] | null> {
  if (!args.sourceLocale) return null;

  const onMain = await localizedColumnsOnMain(
    adapter,
    args.tableName,
    newLocalized
  );
  const present = new Set(onMain.map(c => c.name));

  const { deriveCompanionTableSpec } = await import(
    "../migration/derive-companion-spec"
  );
  // The table with its overlay columns; only the translated fields' columns on main are copied
  // (`columnsOnMain`, read from `newLocalized` alone).
  const spec = deriveCompanionTableSpec({
    slug: args.slug,
    dbName: args.tableName,
    fields: [...newLocalized, ...overlays],
    dialect: args.dialect,
    builtBy: args.builtBy,
    defaultLocale: args.sourceLocale,
    collectionLocalized: true,
    status: args.status === true,
  });
  if (!spec) return null;

  // Each companion column created from a main column takes what that column carries, as the
  // database has it (`carriedDefinition`): a wider type, and a default.
  const { carriedDefinition } = await import("../migration/carried-definition");
  const liveMain = await liveColumnsOf(adapter, args.tableName);
  const carriedSpec = {
    ...spec,
    columns: spec.columns.map(col => {
      const carried = carriedDefinition(
        liveMain.find(main => main.name === col.name),
        col,
        args.dialect
      );
      return carried ? { ...col, carried } : col;
    }),
  };

  // A container whose column is on the main table already holds its text there: copied whole into
  // the default language's overlay with the seed, as `migrate:create` seeds it. Its column on main
  // is its structure, and stays (nothing is dropped here). Left empty, a first save in another
  // language writes the structure without that text, and the default language's text is gone.
  const overlaysOnMain = new Set(
    overlays
      .map(f => toColumn(f.name))
      .filter(column => liveMain.some(main => main.name === column))
  );
  const columnsOnMain = spec.columns
    .map(c => c.name)
    .filter(name => present.has(name) || overlaysOnMain.has(name));
  // Whether the main table has been reshaped for Draft/Published YET, which is a different
  // question from whether the entity has it. This copy runs before the schema push, so one
  // configuration edit turning on both localization and Draft/Published reaches here with
  // `spec.status` true and no `status` column to select from.
  const statusOnMain =
    spec.status === true &&
    (await mainTableHasColumns(adapter, args.tableName, ["status"]));
  // A repair moves values that are on main; with none to move there is nothing to repair. Status
  // alone would otherwise qualify and manufacture a row for every entry lacking one.
  if (args.requireColumnsOnMain && columnsOnMain.length === 0) return null;
  // No columns to copy is not the same as nothing to seed. A Draft/Published entity still needs a
  // default-locale companion row carrying the main row's status, or every published row drops out
  // of locale-aware published reads. `buildLocalizationUpStatements` handles the empty column set
  // for exactly that case, so only bail when there is no readable status either.
  if (columnsOnMain.length === 0 && !statusOnMain) return null;

  const [{ buildLocalizationUpStatements }, { readTableIndexes }] =
    await Promise.all([
      import("../migration/generate-up"),
      import("../../schema/pipeline/live-table-facts"),
    ]);
  // Additive only: this runs unattended from boot and `db:sync`, where a dropped column is not
  // something the next boot can put back. The copies left on main are inert once reads resolve
  // through the companion, and `nextly migrate` removes them under supervision.
  return buildLocalizationUpStatements(
    { ...carriedSpec, columnsOnMain },
    {
      dropSeededColumns: false,
      guardSeed: options.guardSeed,
      // Retained columns that were required must stop being so, or the first create after this
      // transition fails: the value now goes to the companion, so the main insert omits it.
      relaxColumns: onMain.filter(c => !c.nullable).map(c => c.name),
      statusOnMain,
      // SQLite drops a required column it cannot relax, so its indexes are read: one standing on
      // the column alone goes first, and any other is refused before anything runs.
      ...(args.dialect === "sqlite"
        ? {
            mainIndexes: await readTableIndexes(
              adapter.getDrizzle(),
              args.dialect,
              args.tableName
            ),
          }
        : {}),
    }
  );
}

/**
 * Create a translated entity's translation table where it is missing, or
 * finish what an existing one still owes (`createOrCompleteCompanionTable`).
 *
 * Not in `next build`, which creates no table: a translated entity whose
 * translation table is missing is one the deploy has not migrated, and
 * `nextly migrate` makes it. Nothing was created, which is what the answer
 * says.
 */
export function ensureCompanionTable(
  ...args: Parameters<typeof createOrCompleteCompanionTable>
): Promise<boolean> {
  if (isNextBuildPhase()) return Promise.resolve(false);
  return createOrCompleteCompanionTable(...args);
}

// The body `ensureCompanionTable` had before the build gate moved in front of
// it, unchanged; its size is that function's, not new branching.
// fallow-ignore-next-line complexity
async function createOrCompleteCompanionTable(
  adapter: CompanionIntrospectAdapter,
  args: {
    /**
     * Which builder made the main table. This function CREATES or ALTERS the physical companion, so
     * its columns have to match the ones the main table's builder would produce — a translatable
     * field bounded here while the same declaration is unbounded on main refuses in one language
     * what it accepts in another.
     */
    builtBy: ColumnOrigin;
    slug: string;
    tableName: string;
    fields: CompanionFieldLike[];
    dialect: SupportedDialect;
    status?: boolean;
    /**
     * The language the main table's existing content is in.
     *
     * Supplied turns creation into a TRANSITION: the values already on the main table are copied
     * into the companion as this locale's rows, so content written before localization was
     * enabled stays readable. Omitted creates an empty companion, which is only correct for an
     * entity that has never held content outside a companion.
     */
    sourceLocale?: string;
    /**
     * Durably record that this transition is starting. Called once the companion is known to be
     * absent and BEFORE any statement runs.
     *
     * Before, not after, because MySQL commits DDL implicitly: a crash between creating the table
     * and recording it would leave a companion whose next run sees the table, takes the early
     * return, and never records or completes the transition. The same window makes a failed seed
     * unrecoverable — with the record already written, a later pass can read `enabling` and finish
     * the copy.
     *
     * A failure here abandons the creation rather than proceeding without a record. An unrecorded
     * companion is the state this exists to prevent, and not creating the table leaves the next
     * run free to try again from a clean position.
     */
    recordTransition?: () => Promise<string>;
    /**
     * What an existing companion still owes, or null when it owes nothing.
     *
     * Consulted only when the companion already exists, which normally means there is nothing to
     * do. Two recorded states say otherwise. An unfinished transition: `CREATE TABLE` and the copy
     * that follows are separate statements, and MySQL commits DDL implicitly, so a failure between
     * them leaves a real companion holding none of the entity's content, and every later run would
     * take the early return and leave it hidden for good. A companion that outlived a disable: it
     * is real and its default-locale rows are stale, because main was authoritative while
     * localization was off.
     *
     * Answering here makes both recoverable by running `db:sync` again rather than by hand-editing
     * `nextly_meta`.
     */
    seedIncomplete?: () => Promise<CompanionSeedDebt | null>;
    /**
     * Record that the copy finished, so a later pass stops treating it as owed.
     *
     * Without it the marker stays `enabling` forever and every `db:sync` or reload re-runs the
     * copy — harmless for the rows it already made, but it keeps manufacturing default-locale rows
     * for entries that were deliberately created in another locale only.
     */
    settleTransition?: (token: string | undefined) => Promise<boolean>;
  },
  /**
   * Notified when creation fails. Optional so existing callers are unchanged;
   * without it the previous swallow-and-retry-next-boot behaviour is preserved.
   */
  onError?: (error: unknown) => void
): Promise<boolean> {
  const companionTableName = `${args.tableName}_locales`;
  // Tracked because only a failure of the CREATE itself can be explained away by a concurrent
  // winner. The plan may also carry a seed, and a seed that fails leaves a table this call made —
  // treating that as a lost race would suppress the error and leave the content uncopied, with
  // every later run returning early because the table now exists.
  let created = false;
  // Declared out here so the catch can tell whether this run holds the transition. Losing the
  // CREATE race after claiming is not the same as losing it before.
  let claimToken: string | undefined;
  // The fields a row holds, a group with no name's among them, as the companion's spec reads.
  const onRow = fieldsStoredOnRow(args.fields);
  const localizedNames = new Set(resolveLocalizedFieldNames(onRow, true));
  const newLocalized = onRow.filter(f => localizedNames.has(f.name));
  // Created with the companion, never seeded: an overlay column holds translations kept apart
  // from a structure that stays on the main table, so nothing on main is copied into it.
  const overlays = onRow.filter(f => keepsTranslationsInside(f, true));
  try {
    if (await companionTableExists(adapter, companionTableName)) {
      // An existing companion normally means there is nothing to do. It means the opposite when a
      // transition was recorded and never settled: the table is real and its content is not.
      // The RECORDED locale, not the one configured now. A default locale that changed since the
      // interrupted run must not relabel values written under the old one — that is the whole
      // reason the transition is recorded rather than inferred.
      const owed = (await args.seedIncomplete?.()) ?? null;
      if (owed !== null) {
        return await resumeInterruptedSeed(
          adapter,
          {
            ...args,
            sourceLocale: owed.sourceLocale,
            overwriteExisting: owed.overwriteExisting,
            requireColumnsOnMain: owed.requireColumnsOnMain,
            claim: owed.claim,
          },
          newLocalized,
          companionTableName,
          onError
        );
      }
      return false;
    }
    // Lazy import avoids a cycle (reconcile-companion → migration helpers).
    const { buildCompanionReconcileStatements } = await import(
      "../migration/reconcile-companion"
    );
    // A caller that cannot say which language the main table's content is in must not create the
    // companion over that content. Reads resolve through the companion once it exists, so an empty
    // one hides everything already written — and because creation is a race, the first caller to
    // win decides. Boot-time provisioning has no locale to offer, so it defers here and leaves the
    // entity to the path that does. Nothing is at risk in the meantime: a write in a language
    // other than the default is refused while the companion is absent, so the main table's values
    // cannot be overwritten by one.
    // What makes creating here unsafe is CONTENT, not shape. An entity with no rows has nothing to
    // hide, so a locale-less caller may create its companion freely — which is the ordinary case
    // for a new entity, and refusing it would leave every such entity without a companion and its
    // localized writes refused.
    //
    // With rows present, two things are at stake and either is enough to defer: translatable
    // columns on main hold values that an empty companion would mask, and a Draft/Published entity
    // needs a default-locale row carrying each main row's status or its published rows drop out of
    // locale-aware reads. The seeding plan treats both as work, so this guard has to agree.
    if (
      !args.sourceLocale &&
      (await creatingWouldHideContent(adapter, args, newLocalized))
    ) {
      onError?.(
        new Error(
          `Translations table for "${args.slug}" was not created here: this caller cannot say ` +
            `which language the existing content is in, and creating it empty would hide that ` +
            `content. Run \`nextly db:sync\` (or \`nextly migrate\` in production).`
        )
      );
      return false;
    }
    // Planned before anything is recorded: planning only reads the database.
    const statements =
      (await buildSeedingCreateStatements(
        adapter,
        args,
        newLocalized,
        overlays
      )) ??
      buildCompanionReconcileStatements({
        slug: args.slug,
        tableName: args.tableName,
        builtBy: args.builtBy,
        oldLocalized: [],
        newLocalized: [...newLocalized, ...overlays],
        dialect: args.dialect,
        status: args.status === true,
        companionExists: false,
      });
    // An entity with nothing to keep per language (no translatable field, no per-language
    // status) has no translations table to make, so there is no transition to record. A
    // finished one recorded for it would never match a table, and the next run, finding the
    // table still absent, would try to begin it again and be refused.
    if (statements.length === 0) return false;
    // Ordered ahead of every statement below. See `recordTransition`.
    claimToken = await args.recordTransition?.();
    await runStatementsInOrder(adapter, statements, () => {
      created = true;
    });
    // Only once every statement landed. Settling earlier would mark a copy complete that a later
    // statement could still fail, and the record would then say the content is in the companion
    // when it is not.
    // As in the resume path: a settlement that did not land means the transition moved on, and the
    // apply that follows must not treat this copy as the one the record describes.
    if (args.settleTransition && !(await args.settleTransition(claimToken))) {
      onError?.(
        NextlyError.conflict({
          reason: "state",
          message:
            `Localization for "${args.slug}" was taken over by another process while its ` +
            `content was being copied, so this run could not record that the copy finished.`,
          logContext: { slug: args.slug },
        })
      );
      return false;
    }
    return true;
  } catch (error) {
    // Another process may have created it between the probe and the CREATE — `db:sync` and a
    // dev boot/HMR reload provision the same companions, and `CREATE TABLE` is not idempotent
    // here. Losing that race is a success: the table the caller wanted now exists. Confirmed by
    // re-checking rather than by reading the error text, so this cannot swallow a real failure
    // that happens to mention the table.
    if (
      !created &&
      (await companionTableExists(adapter, companionTableName).catch(
        () => false
      ))
    ) {
      // Losing the race AFTER claiming is a different situation, and it cannot be reported as a
      // quiet non-creation. This run now holds the marker for a table another run made, and that
      // run may have died between creating it and seeding it — so the companion can be empty
      // while the transition reads as claimed and in progress. A caller told nothing records no
      // preservation failure, and the schema apply that follows is then free to drop the
      // main-table columns whose values have not reached the companion, after which the debt the
      // marker still describes can never be completed.
      //
      // Reported so the apply is abandoned. The next pass finds the table present and the marker
      // `enabling`, which is exactly the resume path, so this recovers rather than dead-ends.
      if (claimToken !== undefined) {
        onError?.(
          NextlyError.conflict({
            reason: "state",
            message:
              `The translations table for "${args.slug}" was created by another process while ` +
              `this one held its transition, so its content may not have been copied across yet.`,
            logContext: { slug: args.slug },
          })
        );
        return false;
      }
      // Reported as not-created on purpose: whoever won the race owns recording why
      // the companion exists, and a second record of the same transition could name
      // a different source locale.
      return false;
    }
    // Best-effort: the main table may not exist yet on a very first boot, where the
    // companion is created on the next boot (or by `nextly migrate`). That case is
    // expected and self-healing. Anything else is NOT — a persistent failure here
    // leaves the entity marked localized with no place to store translations, and
    // swallowing it silently is how that state went unnoticed. Report it through
    // the optional reporter so a caller (db:sync, boot) can surface it; the
    // function still resolves, because refusing to boot over a companion is worse
    // than booting with non-default-locale writes refused.
    onError?.(error);
    return false;
  }
}
