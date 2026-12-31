/**
 * The shared in-transaction capture seam.
 *
 * A single point that assembles the just-written document and records one
 * durable version row, using the caller's transaction handle so the version
 * commits atomically with the content write. The write services call this once
 * per create/update after building their in-memory parts (parent row, component
 * subtrees, m2m id arrays), so the 3,500-line mutation service gains capture
 * without a second bespoke edit per path.
 *
 * History-only at this stage: the content status maps to a VersionStatus,
 * defaulting to "published" when absent or not a recognized status (the
 * draft/publish split is a later stage). The assembled snapshot is the same
 * shape the read path returns, so a restored version equals a normal read.
 *
 * @module domains/versions/capture-in-tx
 */

import { getService } from "../../di";

import {
  assembleDocument,
  type AssembleDocumentParts,
} from "./assemble-document";
import type { ChangedParts } from "./changed-parts";
import type { VersionsDbApi } from "./db-api";
import { holdsSameContent } from "./draft-save";
import { recordedStatus } from "./recorded-status";
import { sourcesHeld, type FieldSources } from "./restored-from";
import type { VersionCaptureService } from "./version-capture-service";
import { VersionsRepository, type VersionRef } from "./versions-repository";

/** Arguments for a single in-transaction version capture. */
export interface CaptureInTxArgs {
  /** Which document this version belongs to (scope kind/slug + entry id). */
  ref: VersionRef;
  /**
   * The content document's own status value (e.g. `entry.status`). Recorded
   * as it is; absent records "published" (see `recorded-status`).
   */
  contentStatus?: unknown;
  /** The in-memory pieces of the just-written document (assembled once here). */
  parts: AssembleDocumentParts;
  /** The acting user's id, or null for system/seed writes. */
  createdBy?: string | null;
  /**
   * The run a restore or import recorded this version for: on the version an
   * entry brought in with no history of its own records, and on the one an
   * entry the run wrote over records. Absent on every other capture.
   */
  importRunId?: string | null;
  /** When the content was written, where that was before now. */
  createdAt?: Date;
  /** Retention cap for this document, from the resolved versions config. */
  maxPerDoc?: number | false;
  /**
   * Whether the document's collection or Single has the Draft/Published
   * lifecycle. Without it every version was served, whatever its own
   * `status` field says, and retention keeps each language's latest.
   */
  lifecycle: boolean;
  /**
   * The locale this snapshot holds.
   *
   * A localized document's snapshot records exactly one locale's values, not
   * all of them, so a version that does not say which locale it belongs to
   * cannot be restored without guessing which language to write into. Null for
   * an unlocalized document, where there is only one set of values.
   */
  locale?: string | null;
  /**
   * The version this write restored, when it was a restore.
   *
   * Lineage is recorded rather than inferred: a restore is an ordinary write
   * that happens to reproduce an earlier state, and nothing about the resulting
   * document distinguishes it from someone retyping the same content.
   */
  sourceVersionNo?: number | null;
  /**
   * The fields this write names as restored, and the version each came from
   * (a save's `_restoredFrom`, or a restore's own fields). Recorded on the
   * version only for the fields it holds with the value that version holds.
   */
  restoredFrom?: FieldSources;
  /**
   * The parts of the document this write changed: on a publish, those it put
   * live; on a save, those it wrote (see `changed-parts`). Required, so every
   * write path decides it rather than leaving it unknown.
   */
  changedParts: ChangedParts;
  /**
   * A human-readable marker for this version, when one is meaningful — e.g. the
   * pre-restore snapshot a restore takes of the content it is about to replace,
   * so history reads it as that state rather than an ordinary save.
   */
  label?: string | null;
  /**
   * Record nothing when the save leaves this part of the document as its
   * newest version holds it. For an UPDATE only: a create always records the
   * version that says the document began, even where an earlier document
   * under the same id left versions behind.
   */
  onlyIfChanged?: boolean;
}

/**
 * Whether this save leaves its part of the document as its newest version
 * already holds it: the same status, and the same content by the comparison a
 * held save uses (`holdsSameContent`, framework keys such as timestamps aside).
 * Such a save records no version, so history is not filled with entries that
 * changed nothing and the retention cap is not spent on them.
 *
 * Both sides are assembled snapshots: the newest version was captured through
 * this same assembly. A restore, and a named version, always record: the
 * first names what it came from, and the second is asked for by name.
 */
async function changesNothing(
  tx: VersionsDbApi,
  args: CaptureInTxArgs,
  status: string,
  snapshot: Record<string, unknown>
): Promise<boolean> {
  if (alwaysRecords(args)) return false;
  // Only the document's newest version can say nothing changed since, and only
  // when it is this save's part. An older version of the same language can
  // predate another language's change to the shared fields, which this
  // snapshot carries too.
  const newest = await new VersionsRepository(tx).findNewest(args.ref);
  if (!newest || newest.status !== status) return false;
  if ((newest.locale ?? null) !== (args.locale ?? null)) return false;
  return holdsTheSame(tx, args.ref, newest.snapshot, snapshot);
}

/** A save that records whatever it holds: a create, a restore, a named version. */
function alwaysRecords(args: CaptureInTxArgs): boolean {
  return (
    !args.onlyIfChanged ||
    typeof args.sourceVersionNo === "number" ||
    Boolean(args.label)
  );
}

/** Whether a stored version's snapshot holds what this save would record. */
async function holdsTheSame(
  tx: VersionsDbApi,
  ref: CaptureInTxArgs["ref"],
  previous: unknown,
  snapshot: Record<string, unknown>
): Promise<boolean> {
  if (previous === null || typeof previous !== "object") return false;
  const before = previous as Record<string, unknown>;
  // The stored `status` itself, beside the version status it normalizes to.
  // Under the draft/published lifecycle the two say the same thing; without
  // it `status` is an authored field, and two values that both normalize to
  // "published" are still a change.
  if (
    JSON.stringify(snapshot.status ?? null) !==
    JSON.stringify(before.status ?? null)
  ) {
    return false;
  }
  return holdsSameContent(tx, ref, snapshot, before);
}

/**
 * Assemble the document snapshot and capture one durable version inside `tx`.
 * Returns the allocated version number, or null when the save changed nothing
 * and so recorded no version.
 */
export async function captureInTx(
  tx: VersionsDbApi,
  capture: VersionCaptureService,
  args: CaptureInTxArgs
): Promise<{ versionNo: number | null }> {
  const status = recordedStatus(args.contentStatus, args.ref, detail =>
    // Once per collection or Single per process: the whole value stays in the
    // snapshot, and the log says why the recorded status was shortened.
    getService("logger").error(
      "A document's status is longer than a version can record; the version records it shortened, and its snapshot keeps it whole.",
      detail
    )
  );
  const snapshot = assembleDocument(args.parts);
  if (await changesNothing(tx, args, status, snapshot)) {
    return { versionNo: null };
  }
  const fieldSources = args.restoredFrom
    ? await sourcesHeld(tx, args.ref, args.restoredFrom, snapshot)
    : undefined;
  return capture.capture(tx, {
    ref: args.ref,
    status,
    snapshot,
    createdBy: args.createdBy ?? null,
    importRunId: args.importRunId ?? null,
    ...(args.createdAt ? { createdAt: args.createdAt } : {}),
    locale: args.locale ?? null,
    sourceVersionNo: args.sourceVersionNo ?? null,
    fieldSources: fieldSources ?? null,
    changedParts: args.changedParts,
    label: args.label ?? null,
    maxPerDoc: args.maxPerDoc,
    lifecycle: args.lifecycle,
  });
}
