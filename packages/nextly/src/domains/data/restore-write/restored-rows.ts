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
import { NO_PART } from "../../versions/changed-parts";
import {
  CHANGED_AT_COLUMN,
  DOCUMENT_REVISION_COLUMN,
  readLanguageRevisions,
  revisionOf,
} from "../../versions/document-revision";
import { BEFORE_RESTORE_LABEL } from "../../versions/draft-save";
import {
  draftsKeptByPart,
  heldDraftAsText,
  partKeysOf,
} from "../../versions/part-drafts";
import {
  releaseAllSharedBases,
  snapshotRecord,
} from "../../versions/shared-publish-base";
import type { VersionCaptureService } from "../../versions/version-capture-service";
import {
  VersionsRepository,
  type VersionRef,
} from "../../versions/versions-repository";

import { restoredChangerColumns } from "./restored-columns";
import type {
  RestoredLanguage,
  RestoredVersion,
  RestoredWorkingDraft,
  RestoreIssue,
} from "./types";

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

/**
 * The counters a document the target holds carries before a restore writes
 * over it: its own row's, and each language row's by language. Each counter
 * the restore writes over is moved past the held one (`restoredRevision`).
 */
export interface HeldRevisions {
  main: number;
  languages: ReadonlyMap<string, number>;
}

/**
 * The counter a restore writes on a row: as given, on a row the target did
 * not hold; past both the held counter and the given one, on a row it writes
 * over. The counter exists to stop a save made from a stale read, so it never
 * returns to a value a form opened before the restore may hold, nor to the
 * backup's own, which a form may hold too.
 */
export function restoredRevision(
  given: number,
  held: number | undefined
): number {
  return held === undefined ? given : Math.max(held, given) + 1;
}

/**
 * The counters of a document the target holds (`row`, its own row as read),
 * read on the transaction before the restore writes over it: its row's, and
 * each of its language rows' where it has a translation table.
 */
export async function heldRevisionsOf(
  tx: TransactionContext,
  dialect: SupportedDialect,
  row: Record<string, unknown>,
  companionTableName: string | null,
  parentId: string
): Promise<HeldRevisions> {
  // Read through the counters' own model (`readLanguageRevisions`): the
  // translation table's runtime model does not declare them.
  const languages =
    companionTableName === null
      ? new Map<string, number>()
      : ((
          await readLanguageRevisions(
            tx.getDrizzle<Parameters<typeof readLanguageRevisions>[0]>(),
            // As they stand now, under the restore's lock: what a save
            // committed after the transaction began is what a form holds.
            {
              dialect,
              table: companionTableName,
              ids: [parentId],
              forUpdate: true,
            }
          )
        ).get(parentId) ?? new Map<string, number>());
  return { main: revisionOf(row[DOCUMENT_REVISION_COLUMN]), languages };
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
  restored: RestoredLanguage,
  /** The counters of the document the restore writes over, where it holds one. */
  held?: HeldRevisions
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
      [DOCUMENT_REVISION_COLUMN]: restoredRevision(
        restored.revision,
        held?.languages.get(language.writeLocale)
      ),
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
  // A locking read, as the history stands now: on MySQL a plain read answers
  // from the transaction's first snapshot, which a save committed since is
  // not in, and its version would then be taken for one the history lacks.
  const held = await new VersionsRepository(tx).listDurableForPrune(ref, {
    latest: true,
  });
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

/**
 * The document as it stood before a restore wrote over it, in any language it was read in: the
 * structure a held language's text is laid on is every language's. Empty where none was read.
 */
export function documentBeforeRestore(
  previous: ReadonlyMap<string | null, Record<string, unknown>> | null
): Record<string, unknown> {
  return previous?.values().next().value ?? {};
}

/**
 * Set aside the working drafts a document the target holds has, as a restore
 * writes over it: each, the shared one and each language's, is kept in the
 * document's history as a version named as a restore's undo point
 * (`BEFORE_RESTORE_LABEL`), naming the run and authored by whoever wrote the
 * draft, and is then cleared. The editor then shows the restored content,
 * and the pending change is in the history to bring back. What such a version
 * tells apart in a block (`heldOverlayWhole`) is read there and copied by hand:
 * restoring the version leaves it out.
 */
export async function setAsideWorkingDrafts(
  tx: TransactionContext,
  capture: VersionCaptureService,
  ref: VersionRef,
  runId: string,
  /**
   * The document's fields, and the document as it stood before the restore wrote over it. Where
   * its drafts are kept by part, each language's held text of a field group instance is put back
   * by field name in the version (`heldDraftAsText`): laid on the shared draft's structure, else
   * on the one it stood with.
   */
  document: {
    fields: Parameters<typeof partKeysOf>[0];
    live: Record<string, unknown>;
  }
): Promise<void> {
  const repository = new VersionsRepository(tx);
  // As they stand now: the delete below removes the rows as they stand.
  const drafts = await repository.findAllWorkingDrafts(ref, {
    forUpdate: true,
  });
  if (drafts.length === 0) return;
  // Read on the restore's own transaction, which may have changed the registry it reads.
  const keys = draftsKeptByPart()
    ? await partKeysOf(document.fields, { executor: tx.getDrizzle() })
    : undefined;
  const shared = drafts.find(draft => draft.locale === null);
  const structures = snapshotRecord(shared?.snapshot);
  for (const draft of drafts) {
    const snapshot = snapshotRecord(draft.snapshot);
    await capture.capture(tx, {
      ref,
      status: "draft",
      snapshot:
        keys !== undefined && draft.locale !== null
          ? heldDraftAsText(snapshot, keys, structures, document.live)
          : snapshot,
      createdBy: draft.createdBy,
      importRunId: runId,
      locale: draft.locale,
      sourceVersionNo: null,
      fieldSources: null,
      // It keeps what the restore replaced and writes nowhere, as every
      // restore's undo point.
      changedParts: NO_PART,
      label: BEFORE_RESTORE_LABEL,
      // A working draft exists only under the Draft and Published lifecycle.
      lifecycle: true,
    });
  }
  await repository.deleteAllWorkingDrafts(ref);
  // Their bases go with them: a working draft the backup brings takes the
  // live document it sits over as its own.
  await releaseAllSharedBases(tx, ref);
}

/** The entry's given working drafts, each stored as it was recorded. */
export async function storeRestoredWorkingDrafts(
  tx: TransactionContext,
  ref: VersionRef,
  drafts: readonly RestoredWorkingDraft[] | undefined
): Promise<void> {
  const repository = new VersionsRepository(tx);
  for (const draft of drafts ?? []) {
    await repository.insertRestoredWorkingDraft({
      ref,
      locale: draft.locale,
      snapshot: draft.snapshot,
      createdBy: draft.createdBy,
      createdAt: draft.createdAt,
      updatedAt: draft.updatedAt,
      parts: draft.changedParts ?? null,
    });
  }
}
