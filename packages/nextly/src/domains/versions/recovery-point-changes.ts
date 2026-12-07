/**
 * What changed in a document since a recovery point began.
 *
 * The editor stores the version its copy started from (`_rev`) in the point's
 * snapshot. Reading the point back compares it with the document as it now
 * is, in the parts the point covers (the document's own row and the point's
 * language), and describes a change exactly as a refused save describes one
 * (`changesSinceVersion`): the current version always, who and when only to
 * a caller who may read the document. A point stored without a version, saved
 * before versions existed, has an unknown starting version.
 *
 * @module domains/versions/recovery-point-changes
 * @experimental
 */
import { getService } from "../../di";
import type { StaleVersionPublicData } from "../../errors/public-data";
import { hasTranslationsTable } from "../i18n/migration/derive-companion-spec";
import type { CompanionIntrospectAdapter } from "../i18n/runtime/companion-io";
import { isCompanionReady } from "../i18n/runtime/companion-readiness";

import { DOCUMENT_VERSION_KEY } from "./document-revision";
import {
  changesSinceVersion,
  languagesJudged,
  poolRevisionReader,
  storedVersionOf,
  type ChangeSinceArgs,
  type DecodedVersion,
  type RevisionReader,
} from "./stale-version";

/** What a recovery point's read adds about the version its edits began from. */
export type RecoveryPointChanges =
  | { changedSince: StaleVersionPublicData }
  | { startingVersionUnknown: true };

/**
 * The document's own table and whether its translatable values live in its
 * translations table (`hasTranslationsTable`), from the registry; null when the
 * collection or Single is gone.
 *
 * Where the values live, not whether the entity is marked translated: every
 * installation keeps them per language, so a save of an untranslated
 * collection's text field moves its default language's row alone, and a
 * judge reading the own row only would miss it.
 */
export async function documentShape(
  scopeKind: "collection" | "single",
  slug: string
): Promise<{ table: string; perLanguage: boolean } | null> {
  const record: unknown =
    scopeKind === "single"
      ? await getService("singleRegistryService").getSingleBySlug(slug)
      : await getService("collectionRegistryService").getCollectionBySlug(slug);
  const shape = record as {
    tableName?: unknown;
    localized?: unknown;
    fields?: readonly unknown[] | null;
  } | null;
  if (!shape || typeof shape.tableName !== "string") return null;
  // Per language only where the entity has a translations table (`hasTranslationsTable`): one
  // with no field kept per language never has such a table, and asking whether it exists, a
  // probe a missing table never stops, would cost every read of it one statement.
  return { table: shape.tableName, perLanguage: hasTranslationsTable(shape) };
}

/**
 * The language a copy was read in: the one language its version names. An
 * editor's copy is read in one language, so its version names that one
 * (`7.es:3`) or none (`7`, a document without translations); a version naming
 * several came from a read of every language, and only the document's own row
 * is judged.
 *
 * @experimental
 */
export function soleLanguageOf(version: DecodedVersion): string | null {
  const named = Object.keys(version.languages);
  return named.length === 1 ? named[0] : null;
}

/**
 * What changed in a document since `given`, the version an editor's copy
 * started from, in the parts that version covers: the document's own row,
 * and `locale`'s translation when `given` names it, as a save from that
 * version would be judged (a version read with no language says nothing
 * about one). Described exactly as a refused save describes it; undefined
 * when nothing those parts cover moved, or the document is gone.
 *
 * One answer for every reader of "has it changed since this copy began":
 * a recovery point's read, and an editor's lock heartbeat alike.
 *
 * @experimental
 */
export async function changesSinceStartedFrom(
  /** The pool: a revision reader that can also tell whether a table is there. */
  adapter: RevisionReader & CompanionIntrospectAdapter,
  args: {
    scopeKind: "collection" | "single";
    slug: string;
    entryId: string;
    /** The version the copy started from, decoded (`storedVersionOf`). */
    given: DecodedVersion;
    /** The copy's language; null for a document that keeps none. */
    locale: string | null;
    reader: ChangeSinceArgs["reader"];
  }
): Promise<StaleVersionPublicData | undefined> {
  const shape = await documentShape(args.scopeKind, args.slug);
  if (!shape) return undefined;
  const languagesTable = `${shape.table}_locales`;
  const locale =
    shape.perLanguage &&
    args.locale !== null &&
    Object.hasOwn(args.given.languages, args.locale) &&
    (await isCompanionReady(adapter, languagesTable))
      ? args.locale
      : null;
  const changes = await changesSinceVersion(poolRevisionReader(adapter), {
    dialect: adapter.dialect,
    scopeKind: args.scopeKind,
    slug: args.slug,
    id: args.entryId,
    given: args.given,
    at: {
      table: shape.table,
      languages: languagesJudged(
        locale === null ? null : languagesTable,
        locale === null ? undefined : [locale]
      ),
    },
    reader: args.reader,
  });
  return changes === null || changes === "gone" ? undefined : changes;
}

/**
 * What changed since a recovery point began, for its read: the change, when
 * the parts the point covers moved since its starting version
 * (`changesSinceStartedFrom`); "unknown" when it stored none; undefined when
 * nothing it covers moved, or the document is gone.
 */
export async function changesSinceRecoveryPoint(
  /** The pool: a revision reader that can also tell whether a table is there. */
  adapter: RevisionReader & CompanionIntrospectAdapter,
  args: {
    scopeKind: "collection" | "single";
    slug: string;
    entryId: string;
    snapshot: unknown;
    /** The point's language; null for a document that keeps none. */
    locale: string | null;
    reader: ChangeSinceArgs["reader"];
  }
): Promise<RecoveryPointChanges | undefined> {
  const raw =
    typeof args.snapshot === "object" && args.snapshot !== null
      ? (args.snapshot as Record<string, unknown>)[DOCUMENT_VERSION_KEY]
      : undefined;
  const given = storedVersionOf(raw);
  if (!given) return { startingVersionUnknown: true };
  const changedSince = await changesSinceStartedFrom(adapter, {
    scopeKind: args.scopeKind,
    slug: args.slug,
    entryId: args.entryId,
    given,
    // A point saved in no language is one of a document not marked
    // translated; its text is still kept per language, in the language its
    // starting version names, so that row is judged as a save would judge it.
    locale: args.locale ?? soleLanguageOf(given),
    reader: args.reader,
  });
  return changedSince ? { changedSince } : undefined;
}
