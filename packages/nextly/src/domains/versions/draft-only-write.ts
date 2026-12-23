/**
 * A write held to a draft: one that must never publish, whatever its hooks
 * do to it.
 *
 * Checking the body a caller sends is not enough: a `beforeChange` hook can
 * set `status` to `published` (or to `draft` on a published entry, which the
 * update then writes on its live row), its transition authorized as any
 * other. So a writer that may only ever hold a draft (an AI
 * run's draft writer) runs its save inside {@link withDraftOnlyWrite}, and the
 * update refuses, before anything is written, a save of that entry that would
 * change what is live ({@link draftOnlyWriteRefused}): publish it, or, not
 * being held, write its published live row, or change a shared value of a
 * translated document whose shared part is live in any language.
 *
 * Bound to one entry: a write the save's hooks make to another document is
 * not held by it.
 *
 * @module domains/versions/draft-only-write
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { sameShare } from "../i18n/shared-structure";

import { partsWritten, type PartKeys } from "./part-drafts";
import { sameSharedValue } from "./shared-publish-base";

/** The entry a draft-only write is for. */
interface DraftOnlyTarget {
  readonly collection: string;
  readonly entryId: string;
}

const held = new AsyncLocalStorage<DraftOnlyTarget>();

/** Runs `work` with every update of `target` inside it held to a draft. */
export function withDraftOnlyWrite<T>(
  target: DraftOnlyTarget,
  work: () => T
): T {
  return held.run(Object.freeze({ ...target }), work);
}

/** Whether an update of `collection`'s entry `entryId` runs held to a draft. */
export function isDraftOnlyWrite(collection: string, entryId: string): boolean {
  const target = held.getStore();
  return (
    target !== undefined &&
    target.collection === collection &&
    target.entryId === String(entryId)
  );
}

/**
 * The fields of a translated document's shared part a write in `locale`
 * changes, judged as draft storage judges a held save: of the declared
 * fields it sets after its hooks and before they're shaped for their columns
 * (`written`, many-to-many and field-group values still in it), those whose
 * value differs from the stored document's (`previous`), and that
 * {@link partsWritten} places in the shared part: a shared field, or a
 * structure whose rows or shared values moved (text alone inside it is the
 * language's). A structure differs as a held share is judged changed
 * ({@link sameShare}); any other value as a publish judges a shared value
 * changed ({@link sameSharedValue}: text verbatim, JSON by what it holds).
 */
export function sharedPartChanges(
  keys: PartKeys,
  written: Readonly<Record<string, unknown>>,
  previous: Readonly<Record<string, unknown>>,
  locale: string | null
): string[] {
  const values = { before: { ...previous }, after: { ...written } };
  return Object.keys(written).filter(
    key =>
      (keys.shared.has(key) ||
        keys.structured.has(key) ||
        keys.language.has(key)) &&
      !(keys.structured.has(key) ? sameShare : sameSharedValue)(
        written[key],
        previous[key]
      ) &&
      partsWritten({ locale, touched: new Set([key]), keys, values }).shared
  );
}

/**
 * Whether an update of `collection`'s entry `entryId` must be refused, judged
 * on the update's own hold decision (`resolveDraftHold`) and its data after
 * every hook: it is held to a draft, and it would publish (`intendedStatus`);
 * or it isn't held, and the entry's live row is published, so the write would
 * change it (an edit, or a move out of published), or it changes a shared
 * value while the shared part is live in some language (`sharedChangeLive`).
 */
export function draftOnlyWriteRefused(
  collection: string,
  entryId: string,
  write: {
    readonly held: boolean;
    readonly liveStatus: unknown;
    readonly intendedStatus: unknown;
    /** The shared fields it changes while the shared part is live somewhere. */
    readonly sharedChangeLive?: boolean;
  }
): boolean {
  if (!isDraftOnlyWrite(collection, entryId)) return false;
  return (
    write.intendedStatus === "published" ||
    (!write.held &&
      (write.liveStatus === "published" || write.sharedChangeLive === true))
  );
}
