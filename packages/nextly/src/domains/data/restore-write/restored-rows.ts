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
} from "../../i18n/companion-columns";
import { companionContentStamp } from "../../i18n/runtime/companion-io";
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
 * changer as that language's row held them. The counter and changer go
 * through an update, as a person's create writes the changer: the
 * translation table's own model does not declare those columns.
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
      ...companionContentStamp(
        companionData,
        language.companionTableName,
        dialect,
        restored.updatedAt
      ),
    },
    {}
  );
  await tx.update(
    language.companionTableName,
    {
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
 * The given versions whose numbers the document's history holds already, one
 * refusal each. The write deletes no history: a document replaced or deleted
 * before keeps its versions under its id, so a restore under that id whose
 * history reuses a number is refused by name, not left to the table's key.
 */
export async function historyClashes(
  tx: TransactionContext,
  ref: VersionRef,
  versions: readonly RestoredVersion[] | undefined
): Promise<RestoreIssue[]> {
  if (!versions || versions.length === 0) return [];
  const held = await new VersionsRepository(tx).listDurableForPrune(ref);
  const taken = new Set(held.map(version => Number(version.versionNo)));
  // A source a version names must be a version some history holds: retention
  // and the history views read it as one, as a capture refuses a source gone.
  const known = new Set([...taken, ...versions.map(v => v.versionNo)]);
  return versions.flatMap((version, index) => [
    ...(taken.has(version.versionNo)
      ? [
          {
            path: `versions.${index}`,
            code: "DUPLICATE",
            message: `Version ${version.versionNo} is in this document's history already.`,
            locale: version.locale,
          },
        ]
      : []),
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
