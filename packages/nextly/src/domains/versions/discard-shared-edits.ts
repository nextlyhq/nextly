/**
 * Discarding the shared changes in one language's pending work: the one judgement an entry and a
 * Single make, each reading its own document under its row lock first.
 *
 * @module domains/versions/discard-shared-edits
 * @experimental
 */

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { SharedStructureShape } from "../i18n/shared-structure";

import { wholeChangeSharedEdits } from "./draft-hold";
import { SHARED_DRAFT_SLOT } from "./part-drafts";
import {
  byHandEditsIn,
  type KeptSharedReason,
  resetSharedValuesInto,
  type SharedViews,
  structuredShapes,
} from "./shared-publish-base";
import type { VersionCaptureService } from "./version-capture-service";
import type { VersionRef } from "./versions-repository";

/** A discard of one language's shared edits, as {@link discardSharedEdits} reads it. */
export interface SharedDiscardInput {
  ref: VersionRef;
  /** The key the language's own draft is kept under. */
  locale: string | null;
  /** Kept by part, the shared edits wait in the shared part's draft; kept whole, in the language's. */
  byPart: boolean;
  /** The pending work the shared edits wait in, as stored; none where it holds none. */
  pending: Record<string, unknown> | undefined;
  /** Kept by part, the language's own draft, where a field group kept per language waits. */
  own: Record<string, unknown> | undefined;
  /** The live document, its shared fields, the view each is compared through, and those copied by hand. */
  comparison: {
    live: Record<string, unknown>;
    shared: readonly string[];
    views: SharedViews;
    byHand: ReadonlySet<string>;
  };
  /** The fields a publish judges the shared edits on, the same set the publish compares. */
  fields: readonly unknown[];
  /** The translations table's fields, each container's shape read with its components. */
  refs: readonly { name: string; sharedStructure?: SharedStructureShape }[];
  createdBy: string | null;
  maxPerDoc?: number | false;
  /** The caller's field rules for an update, applied to a document in place. */
  applyWriteRules: (data: Record<string, unknown>) => Promise<void>;
  /** Removes the shared part's draft, as a discard of it does. */
  removeSharedDraft: () => Promise<void>;
}

/** What {@link discardSharedEdits} did. */
export interface SharedDiscardDone {
  discarded: string[];
  kept: { field: string; reason: KeptSharedReason }[];
  live: Record<string, unknown>;
  /** The version the save of the pending work recorded, where it saved one. */
  versionNo: number | null;
  /** Whether the shared part's draft was removed, nothing being left in it. */
  removed: boolean;
}

/**
 * Put back the live value of each shared field the pending work edits that the caller may write,
 * judged on the same fields a publish compares, and name each field left with its reason. Live,
 * the other languages' drafts and the language's own values are untouched. A field group kept
 * per language that the language's own draft edits is named as kept, to copy by hand.
 */
export async function discardSharedEdits(
  tx: TransactionContext,
  capture: VersionCaptureService,
  input: SharedDiscardInput
): Promise<SharedDiscardDone> {
  const { live, shared, views, byHand } = input.comparison;
  // Named as kept: a field group kept per language can't be reset safely.
  const ownByHand = byHandEditsIn(input.own, byHand, live, views).map(
    field => ({ field, reason: "copy-by-hand" as const })
  );
  if (input.pending === undefined) {
    return {
      discarded: [],
      kept: ownByHand,
      live,
      versionNo: null,
      removed: false,
    };
  }
  const did = await resetSharedValuesInto(tx, capture, {
    ref: input.ref,
    locale: input.byPart ? SHARED_DRAFT_SLOT : input.locale,
    changed: wholeChangeSharedEdits({
      comparison: { shared, views, live },
      fields: input.fields,
      refs: input.refs,
      change: input.pending,
    }),
    live,
    pending: input.pending,
    createdBy: input.createdBy,
    maxPerDoc: input.maxPerDoc,
    applyWriteRules: input.applyWriteRules,
    structured: structuredShapes(input.refs),
    byHand,
    keepText: !input.byPart,
    // The shared part's draft holds the shared edits alone: with every one put back, nothing is
    // left in it, and it goes as a discard of it does, its shared base released with it.
    ...(input.byPart ? { removeWhenEmpty: input.removeSharedDraft } : {}),
  });
  return { ...did, kept: [...did.kept, ...ownByHand], live };
}
