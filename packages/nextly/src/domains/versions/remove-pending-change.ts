/**
 * Removing a document's pending change in one language, judged by the
 * version its caller read before anything is removed.
 *
 * @module domains/versions/remove-pending-change
 * @experimental
 */

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { leftOverFields, withoutLeftOver } from "./left-over-text";
import {
  draftSlotParts,
  draftsKeptByPart,
  type PartKeys,
  SHARED_DRAFT_SLOT,
} from "./part-drafts";
import { releaseSharedBase, snapshotRecord } from "./shared-publish-base";
import type { VersionCheck } from "./stale-version";
import { VersionsRepository, type VersionRef } from "./versions-repository";

/**
 * Remove the pending change of `draft.ref` in `draft.locale`, and release the
 * shared base it held, judging the discard first: under the caller's row lock
 * and before anything is removed, so out of date `judge` throws with nothing
 * deleted. Judged only when there is a change to lose, so a discard with
 * nothing to discard answers as before, whatever version it names, and is
 * given `unjudged` as its judgement.
 *
 * `draft.withShared` removes the shared part's draft with the language's: for
 * a document that is not translated, whose one pending change is kept by part
 * (`draftsKeptByPart`), so an edit to a shared field is held in the shared
 * draft and the language's draft holds only its translatable fields. Removing
 * the language's alone would leave the shared edit pending after a discard.
 *
 * @returns How many drafts it removed, and what `judge` answered.
 * @experimental
 */
export async function removePendingChangeJudged<T>(
  tx: TransactionContext,
  draft: { ref: VersionRef; locale: string | null; withShared?: boolean },
  check: VersionCheck,
  judge: () => Promise<T>,
  unjudged: T
): Promise<{ removed: number; judged: T }> {
  const versions = new VersionsRepository(tx);
  const slots =
    draft.withShared === true && draft.locale !== SHARED_DRAFT_SLOT
      ? [draft.locale, SHARED_DRAFT_SLOT]
      : [draft.locale];
  const judged =
    check.kind === "unjudged" || !(await holdsAny(versions, draft.ref, slots))
      ? unjudged
      : await judge();
  let removed = 0;
  for (const slot of slots) {
    removed += await versions.deleteWorkingDraft(draft.ref, slot);
    await releaseSharedBase(tx, draft.ref, slot);
  }
  return { removed, judged };
}

/**
 * Take the text an earlier release left in the shared part (`left-over-text`) out of a document no
 * language waits on any more, after a discard, whether or not that discard found a change of its
 * own: it belongs to no change, so nothing else would ever remove it. Other shared values waiting
 * there stay: they may be somebody else's. So does each text the caller may not change, as a save
 * of the shared part would judge it (`keepDenied`): it holds up no publish.
 */
export async function clearLeftOverText(
  tx: TransactionContext,
  ref: VersionRef,
  judge: {
    keys: () => Promise<PartKeys>;
    /**
     * `cleaned`, the shared part without the text of `fields`, in place, with each value the caller
     * may not change kept as `values`, the shared part as stored, holds it.
     */
    keepDenied: (
      cleaned: Record<string, unknown>,
      values: Record<string, unknown>,
      fields: string[]
    ) => Promise<void>;
  }
): Promise<void> {
  if (!draftsKeptByPart()) return;
  const versions = new VersionsRepository(tx);
  const waiting = await versions.findAllWorkingDrafts(ref);
  const shared = waiting.find(draft => draft.locale === SHARED_DRAFT_SLOT);
  if (!shared || waiting.length > 1) return;
  const values = snapshotRecord(shared.snapshot);
  const { structured } = await judge.keys();
  const fields = leftOverFields(values, structured);
  if (fields.length === 0) return;
  const cleaned = withoutLeftOver(values, structured);
  await judge.keepDenied(cleaned, values, fields);
  // Nothing the caller may change: the part stays as it is stored.
  const unchanged = fields.every(
    name => JSON.stringify(cleaned[name]) === JSON.stringify(values[name])
  );
  if (unchanged) return;
  await versions.upsertWorkingDraft({
    ref,
    locale: SHARED_DRAFT_SLOT,
    snapshot: cleaned,
    createdBy: shared.createdBy,
    parts: draftSlotParts(SHARED_DRAFT_SLOT),
  });
}

/** Whether `ref` holds a working draft in any of `slots`. */
async function holdsAny(
  versions: VersionsRepository,
  ref: VersionRef,
  slots: readonly (string | null)[]
): Promise<boolean> {
  for (const slot of slots) {
    if (await versions.hasWorkingDraft(ref, slot)) return true;
  }
  return false;
}
