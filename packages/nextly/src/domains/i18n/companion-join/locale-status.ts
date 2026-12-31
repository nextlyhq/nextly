/**
 * Which languages a row has a companion row in.
 */

import { and, eq, inArray } from "drizzle-orm";

import type { CompanionReadiness } from "../runtime/companion-readiness";

import type { CompanionTable, SelectableDb } from "./refs";

/** A Drizzle-select surface that also supports `.limit()` for a single-row read. */
interface LimitableDb {
  // An optional column projection narrows the SELECT; a bare call selects every
  // column of the table object.
  select: (projection?: Record<string, unknown>) => {
    from: (table: unknown) => {
      where: (cond: unknown) => {
        limit: (n: number) => Promise<Record<string, unknown>[]>;
      };
    };
  };
}

/**
 * Read one companion row's per-locale `_status` for `(parentId, locale)`.
 *
 * Goes through the Drizzle companion table object rather than raw SQL, so the
 * read uses the same typed query builder the populate helpers do. Returns the
 * `_status` string, or `null` when no companion row exists for the pair (or the
 * stored value is not a string). An entity whose companion migration has not run yet is not
 * queried at all and reads as having no per-locale status — see `readiness` on
 * {@link PopulateCompanionArgs}. Everything else propagates: this value drives the
 * publish/unpublish transition, so reading a real failure as "no per-locale status" would emit a
 * spurious event.
 */
export async function readCompanionLocaleStatus(
  db: LimitableDb,
  companionTable: unknown,
  parentId: string | number,
  locale: string,
  readiness: CompanionReadiness | undefined
): Promise<string | null> {
  if (readiness !== "ready") return null;
  const table = companionTable as CompanionTable;
  // A companion built without per-language status has no `_status` column, so
  // there is no status of the language's own to read.
  if (table._status === undefined) return null;
  // Projects only `_status`: a bare select names every column of the table
  // object, and one whose migration has not run yet would fail the read, and
  // inside a write's transaction on PostgreSQL abort the write with it.
  const rows = await db
    .select({ _status: table._status })
    .from(companionTable)
    .where(
      and(
        eq(table._parent as never, parentId),
        eq(table._locale as never, locale)
      )
    )
    .limit(1);
  const status = rows[0]?._status;
  return typeof status === "string" ? status : null;
}

/**
 * Whether a companion `_locales` row exists for `(parentId, locale)`.
 *
 * Distinct from {@link readCompanionLocaleStatus}: a row can exist while every
 * translatable value is blank/null, which a value read cannot tell apart from a
 * missing row. Callers deciding whether a snapshot is locale-specific need the
 * row's existence, not its contents. Projects only `_parent` so unrelated
 * companion drift cannot fail the probe. A companion that is not there is not queried and reports
 * no row — see `readiness` on {@link PopulateCompanionArgs}.
 */
export async function companionRowExists(
  db: LimitableDb,
  companionTable: unknown,
  parentId: string | number,
  locale: string,
  readiness: CompanionReadiness | undefined
): Promise<boolean> {
  if (readiness !== "ready") return false;
  const table = companionTable as CompanionTable;
  const rows = await db
    .select({ parent: table._parent })
    .from(companionTable)
    .where(
      and(
        eq(table._parent as never, parentId),
        eq(table._locale as never, locale)
      )
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Read every locale's per-locale `_status` for one entry, keyed by locale.
 *
 * The all-locales companion of {@link readCompanionLocaleStatus}: one query over
 * the Drizzle companion table returns every stored translation's status, so a
 * publish-all can tell which locales actually transition from the single flip.
 * Only locales that have a companion row appear. Goes through the typed query
 * builder rather than raw SQL, and is not run at all against a companion that is not there — see
 * `readiness` on {@link PopulateCompanionArgs}.
 */
export async function readCompanionLocaleStatusAll(
  db: SelectableDb,
  companionTable: unknown,
  parentId: string | number,
  readiness: CompanionReadiness | undefined
): Promise<Map<string, string | null>> {
  const byParent = await readCompanionLocaleStatusAllOf(
    db,
    companionTable,
    [parentId],
    readiness
  );
  return byParent.get(String(parentId)) ?? new Map();
}

/**
 * {@link readCompanionLocaleStatusAll} for many parents in one query, keyed by
 * the parent's id as a string. A parent with no companion row is absent.
 */
export async function readCompanionLocaleStatusAllOf(
  db: SelectableDb,
  companionTable: unknown,
  parentIds: readonly (string | number)[],
  readiness: CompanionReadiness | undefined
): Promise<Map<string, Map<string, string | null>>> {
  const table = companionTable as CompanionTable;
  const byParent = new Map<string, Map<string, string | null>>();
  if (readiness !== "ready" || parentIds.length === 0) return byParent;
  // A companion built without per-language status has no `_status` column, as an untranslated
  // entity's under `experimental.perLanguageStorage`, which publishes as a document: no state of
  // its own per language to read, as `readCompanionLocaleStatus` answers too.
  if (table._status === undefined) return byParent;
  // Project ONLY the columns this scan needs. A bare `.select()` requests
  // every column of the configured Drizzle table object, which throws a
  // missing-column error when the companion table is behind its metadata (a
  // localized field added but its column migration not yet applied) — blocking
  // an otherwise valid publish. `_parent`/`_locale`/`_status` always exist.
  const rows = await db
    .select({
      parent: table._parent,
      locale: table._locale,
      status: table._status,
    })
    .from(companionTable)
    .where(inArray(table._parent as never, [...new Set(parentIds)]));
  for (const row of rows) {
    const locale = row.locale;
    if (typeof locale !== "string") continue;
    const parent = String(row.parent);
    const byLocale = byParent.get(parent) ?? new Map<string, string | null>();
    byLocale.set(locale, typeof row.status === "string" ? row.status : null);
    byParent.set(parent, byLocale);
  }
  return byParent;
}
