/**
 * The rows a restore writes the same way whether the entry is a collection's
 * or a Single's: its row in one language, and its given version history.
 * Both seams call these, so an entry and a Single are put back alike.
 *
 * @module domains/data/restore-write/restored-rows
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import {
  COMPANION_DEFAULT_STATUS,
  COMPANION_LOCALE_COLUMN,
  COMPANION_PARENT_COLUMN,
  COMPANION_STATUS_COLUMN,
  COMPANION_UPDATED_AT_COLUMN,
} from "../../i18n/companion-columns";
import { encodeStamp } from "../../i18n/runtime/companion-stamp-column";
import {
  systemColumnDriverValue,
  type SupportedDialect,
} from "../../schema/services/runtime-schema-generator";
import { CHANGED_AT_COLUMN } from "../../versions/document-revision";
import {
  VersionsRepository,
  type VersionRef,
} from "../../versions/versions-repository";

import { restoredChangerColumns } from "./restored-columns";
import type { RestoredLanguage, RestoredVersion, RestoreIssue } from "./types";

/**
 * A version a restore recorded naming its run, in one language (null for a
 * document with no languages): its number, or null where none was recorded,
 * and the status that language was restored with.
 */
export interface RunVersion {
  locale: string | null;
  versionNo: number | null;
  status: string | null;
}

/** One language's row as the write splits it from the entry's values. */
export interface RestoredLanguageRow {
  companionTableName: string;
  writeLocale: string;
  /** The language's translated values, by column. */
  companionData: Record<string, unknown>;
  /** Whether the translation table keeps a status per language. */
  hasStatus: boolean;
}

/**
 * The entry's row in one language, with its status, change time, counter and
 * changer as that language's row held them. The counter, changer and change
 * time go through an update, as a person's create writes the changer: the
 * translation table's own model does not declare those columns. The change
 * time is written whether or not the language has translated values: the row
 * is new, and a person's write keeps it back only so as not to move a
 * translation's time on a change of status alone.
 */
export async function insertRestoredLanguageRow(
  tx: TransactionContext,
  dialect: SupportedDialect,
  language: RestoredLanguageRow,
  parentId: string,
  restored: RestoredLanguage
): Promise<void> {
  const companionData = { ...language.companionData };
  if (language.hasStatus) {
    companionData[COMPANION_STATUS_COLUMN] =
      restored.status ?? COMPANION_DEFAULT_STATUS;
  }
  await tx.insert(
    language.companionTableName,
    {
      [COMPANION_PARENT_COLUMN]: parentId,
      [COMPANION_LOCALE_COLUMN]: language.writeLocale,
      ...companionData,
    },
    {}
  );
  await tx.update(
    language.companionTableName,
    {
      [COMPANION_UPDATED_AT_COLUMN]: encodeStamp(
        restored.updatedAt,
        language.companionTableName,
        dialect
      ),
      _revision: restored.revision,
      ...restoredChangerColumns(restored.changedBy),
      [CHANGED_AT_COLUMN]:
        restored.changedAt === null
          ? null
          : systemColumnDriverValue(
              dialect,
              CHANGED_AT_COLUMN,
              restored.changedAt
            ),
    },
    {
      and: [
        { column: COMPANION_PARENT_COLUMN, op: "=", value: parentId },
        {
          column: COMPANION_LOCALE_COLUMN,
          op: "=",
          value: language.writeLocale,
        },
      ],
    }
  );
}

/**
 * The given versions the document's history lacks, and the refusals of the
 * given history as a whole.
 *
 * A restore only adds to a history: a version whose number the document's
 * history holds already is the target's own, kept as it is, and the given
 * one is left out. That covers an entry the target still has, whose newer
 * versions a restore must not lose, and a document under an id an earlier
 * document left its history behind under. Refused by name: a version naming
 * a source (the version it restored, or one a field came from) that neither
 * the history nor the given versions hold, since retention and the history
 * views read a source as a version that exists.
 */
export async function restoredHistory(
  tx: TransactionContext,
  ref: VersionRef,
  versions: readonly RestoredVersion[] | undefined
): Promise<{ missing: RestoredVersion[]; issues: RestoreIssue[] }> {
  if (!versions || versions.length === 0) return { missing: [], issues: [] };
  const held = await new VersionsRepository(tx).listDurableForPrune(ref);
  const taken = new Set(held.map(version => Number(version.versionNo)));
  const known = new Set([...taken, ...versions.map(v => v.versionNo)]);
  const issues = versions.flatMap((version, index) => [
    ...Object.entries(version.fieldSources ?? {})
      .filter(([, from]) => !known.has(from))
      .map(([field, from]) => ({
        path: `versions.${index}.fieldSources.${field}`,
        code: "NOT_FOUND",
        message: `Version ${from}, which this version took ${field} from, is in no history of this document.`,
        locale: version.locale,
      })),
    ...(version.sourceVersionNo !== null && !known.has(version.sourceVersionNo)
      ? [
          {
            path: `versions.${index}.sourceVersionNo`,
            code: "NOT_FOUND",
            message: `Version ${version.sourceVersionNo}, which this version was restored from, is in no history of this document.`,
            locale: version.locale,
          },
        ]
      : []),
  ]);
  return {
    missing: versions.filter(version => !taken.has(version.versionNo)),
    issues,
  };
}

/** The entry's version history, each version stored as it was recorded. */
export async function storeRestoredHistory(
  tx: TransactionContext,
  ref: VersionRef,
  versions: readonly RestoredVersion[]
): Promise<void> {
  const repository = new VersionsRepository(tx);
  for (const version of versions) {
    await repository.insertRestoredVersion({
      ref,
      versionNo: version.versionNo,
      status: version.status,
      snapshot: version.snapshot,
      label: version.label,
      locale: version.locale,
      sourceVersionNo: version.sourceVersionNo,
      fieldSources: version.fieldSources ?? null,
      changedParts: version.changedParts ?? null,
      createdBy: version.createdBy,
      createdAt: version.createdAt,
      updatedAt: version.updatedAt,
    });
  }
}
