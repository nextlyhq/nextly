import type { PluginContext, PluginTransaction } from "@nextlyhq/plugin-sdk";
import {
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  not,
  or,
} from "@nextlyhq/plugin-sdk/db";
import type { InferRow } from "@nextlyhq/plugin-sdk/schema";

import { newRunId } from "../ledger/run-id";
import { allOf } from "../ledger/totals";
import { versionOrigins } from "../schema/tables";

import {
  attributionOf,
  type AIAttribution,
  type AttributionColumns,
} from "./attribution";
import type { SuggestionSite } from "./started";

/** A version's AI origin, as read. */
type OriginRow = InferRow<typeof versionOrigins>;

/** How AI's result reached a version: a run's own draft, or a person's accept. */
export type AIOriginVia = "draft" | "accepted";

/**
 * @experimental What AI made one version of an entry with: its attribution,
 * how it got there, and, for an accepted suggestion, who accepted it and
 * which suggestion it was.
 */
export interface AIVersionOrigin extends AIAttribution {
  readonly via: AIOriginVia;
  readonly reviewerId: string | null;
  readonly suggestionId: string | null;
  readonly at: Date;
}

/** What a written version's origin records. */
export interface NewVersionOrigin {
  readonly collection: string;
  readonly entryId: string;
  readonly language: string | null;
  readonly via: AIOriginVia;
  readonly attribution: AttributionColumns;
  /**
   * The durable versions the save recorded, as the save answered them: the
   * origin is recorded against exactly these, never the newest version by
   * the time it is written. None: recorded with no version number.
   */
  readonly versions: readonly { versionNo: number; locale: string | null }[];
  readonly suggestionId?: string;
  readonly reviewerId?: string;
}

/**
 * Records what AI made the versions a save just wrote with, one row against
 * each version it recorded (a row with no number where it recorded none),
 * on `db`: the transaction the save is made in, where the record must stand
 * or fall with it. Throws what the insert meets.
 */
export async function insertVersionOrigin(
  db: PluginContext["db"] | PluginTransaction,
  origin: NewVersionOrigin
): Promise<void> {
  const { attribution: a } = origin;
  const versions =
    origin.versions.length > 0
      ? origin.versions
      : [{ versionNo: null, locale: origin.language }];
  await db.insert(
    versionOrigins,
    versions.map(version => ({
      id: newRunId(),
      collection: origin.collection,
      entryId: origin.entryId,
      // The version's own language: none for one of a value every
      // language shares, whatever language the result named.
      language: version.locale,
      versionNo: version.versionNo,
      via: origin.via,
      suggestionId: origin.suggestionId ?? null,
      reviewerId: origin.reviewerId ?? null,
      taskOwner: a.taskOwner,
      taskName: a.taskName,
      taskVersion: a.taskVersion,
      provider: a.provider ?? "unknown",
      model: a.model ?? "unknown",
      personId: a.personId,
      agentId: a.agentId,
      agentName: a.agentName,
      startedBy: a.startedBy ?? "api",
      madeByKeyId: a.madeByKeyId,
      runId: a.runId,
      at: new Date(),
    }))
  );
}

/**
 * Records what AI made the versions a save just wrote with
 * ({@link insertVersionOrigin}), where the save has already committed on
 * its own. Best effort: the save stands whatever this meets, so a failure is
 * logged, never thrown.
 */
export async function recordVersionOrigin(
  site: SuggestionSite,
  origin: NewVersionOrigin
): Promise<void> {
  try {
    await insertVersionOrigin(site.db, origin);
  } catch (error) {
    site.logger.error("An AI version's origin could not be recorded", {
      kind: "ai-version-origin-not-recorded",
      collection: origin.collection,
      error: error instanceof Error ? error.name : typeof error,
    });
  }
}

/** A stored origin, as read. */
function originOf(row: OriginRow): AIVersionOrigin {
  return {
    ...attributionOf(row),
    via: row.via === "accepted" ? "accepted" : "draft",
    reviewerId: row.reviewerId,
    suggestionId: row.suggestionId,
    at: row.at,
  };
}

/** One page of a list: which page, from 1, and how many a page holds. */
interface ListPage {
  readonly page: number;
  readonly limit: number;
}

/**
 * The languages an entry's origins are recorded in, null for a version of
 * no one language: each found by a query for one not yet found, so a long
 * history costs as many queries as it has languages, and no row is read
 * into the process beyond one per language.
 */
export async function originLanguagesOf(
  db: PluginContext["db"],
  collection: string,
  entryId: string
): Promise<(string | null)[]> {
  const table = db.table(versionOrigins);
  const ofEntry = allOf(
    eq(table.collection, collection),
    eq(table.entryId, entryId)
  );
  const withNone = await db
    .select(versionOrigins)
    .where(allOf(ofEntry, isNull(table.language)))
    .first();
  const named: string[] = [];
  for (;;) {
    const next = await db
      .select(versionOrigins)
      .where(
        named.length === 0
          ? allOf(ofEntry, isNotNull(table.language))
          : allOf(
              ofEntry,
              isNotNull(table.language),
              not(inArray(table.language, named))
            )
      )
      .first();
    if (next === null || next.language === null) break;
    named.push(next.language);
  }
  return [...(withNone === null ? [] : [null]), ...named];
}

/**
 * @experimental What AI made an entry's versions with, newest first, one
 * page of them, each with the version's number and language, beside how
 * many there are in all: paged and counted in the database, so a long
 * history is read a page at a time and every origin is on some page. Only
 * origins in `languages` (null for those of no one language) are read and
 * counted: the languages the caller may read the entry in.
 */
export async function aiOriginsOfEntry(
  db: PluginContext["db"],
  collection: string,
  entryId: string,
  { page, limit }: ListPage,
  languages: readonly (string | null)[]
): Promise<{
  readonly items: (AIVersionOrigin & {
    readonly versionNo: number | null;
    readonly language: string | null;
  })[];
  readonly total: number;
}> {
  const table = db.table(versionOrigins);
  const named = languages.filter(
    (language): language is string => language !== null
  );
  const inLanguages = [
    ...(named.length === 0 ? [] : [inArray(table.language, named)]),
    ...(languages.includes(null) ? [isNull(table.language)] : []),
  ];
  const [firstLanguage] = inLanguages;
  // None the caller may read: nothing to read or count.
  if (firstLanguage === undefined) return { items: [], total: 0 };
  const ofEntry = allOf(
    eq(table.collection, collection),
    eq(table.entryId, entryId),
    or(...inLanguages) ?? firstLanguage
  );
  const total = await db.select(versionOrigins).where(ofEntry).count();
  const rows = await db
    .select(versionOrigins)
    .where(ofEntry)
    .orderBy(desc(table.at), desc(table.id))
    .limit(limit)
    .offset((page - 1) * limit)
    .all();
  const items = rows.map(row => ({
    ...originOf(row),
    versionNo: row.versionNo,
    language: row.language,
  }));
  return { items, total };
}
