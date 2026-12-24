/**
 * Discarding the shared changes in one language's pending work: the one judgement an entry and a
 * Single make, each reading its own document under its row lock first.
 *
 * @module domains/versions/discard-shared-edits
 * @experimental
 */

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../../errors";
import { ruleDocuments } from "../../shared/lib/rule-documents";
import {
  splitSharedStructure,
  type SharedStructureShape,
} from "../i18n/shared-structure";

import { comparedSharedFields, wholeChangeSharedEdits } from "./draft-hold";
import { keepingLeftOver } from "./left-over-text";
import { combinedDraft, type PartKeys, SHARED_DRAFT_SLOT } from "./part-drafts";
import {
  byHandEditsIn,
  type KeptSharedReason,
  resetSharedValuesInto,
  type RuledDocument,
  sameSharedValue,
  type SharedViews,
  structuredShapes,
  writableOnEvery,
} from "./shared-publish-base";
import type { VersionCaptureService } from "./version-capture-service";
import type { VersionRef, VersionRow } from "./versions-repository";

/** One language's documents, as a discard kept by part judges the shared draft in it. */
export interface LanguageDocuments {
  locale: string;
  /** The live document in that language, its translated text included. */
  live: Record<string, unknown>;
  /** That language's own held draft, where it holds one. */
  own: VersionRow | undefined;
}

/** A discard of one language's shared edits, as {@link discardSharedEdits} reads it. */
export interface SharedDiscardInput {
  ref: VersionRef;
  /** The key the language's own draft is kept under. */
  locale: string | null;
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
  /**
   * The live document in the language, its translated text included: what a value put back is
   * built from, so a structure's rows take that language's text where its change holds none.
   */
  languageLive: Record<string, unknown>;
  /** The fields a publish judges the shared edits on, the same set the publish compares. */
  fields: readonly unknown[];
  /** The translations table's fields, each container's shape read with its components. */
  refs: readonly { name: string; sharedStructure?: SharedStructureShape }[];
  /** The collection's or Single's record, which says whether `status` is the lifecycle's. */
  entity: unknown;
  createdBy: string | null;
  maxPerDoc?: number | false;
  /** The caller's field rules for an update, as asked in a language, applied to a document in place. */
  rulesIn: (
    locale: string | null
  ) => (data: Record<string, unknown>) => Promise<void>;
  /**
   * Kept by part: the shared part's draft as stored, the document's part keys, and every
   * language's documents. The shared part shows in every language, so a value put back is judged
   * in each, on that language's whole document. Kept whole, none: the language's own change is
   * the one document.
   */
  byPart?: {
    sharedRow: VersionRow;
    keys: PartKeys;
    languages: readonly LanguageDocuments[];
    /** Removes the shared part's draft, as a discard of it does. */
    removeSharedDraft: () => Promise<void>;
  };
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
  // Kept by part, a value put back is judged in every language that shows the shared part: with
  // none configured there is no document to judge it on, and nothing is put back unjudged.
  if (input.byPart && input.byPart.languages.length === 0) {
    throw NextlyError.conflict({
      reason: "state",
      message:
        "No languages are configured, so the shared changes can't be judged where they show.",
      logContext: { reason: "discard-shared-no-languages" },
    });
  }
  const pending = input.pending;
  const editsIn = (change: Record<string, unknown>) =>
    wholeChangeSharedEdits({
      comparison: { shared, views, live },
      fields: input.fields,
      entity: input.entity,
      refs: input.refs,
      change,
    });
  const byPart = input.byPart;
  const did = await resetSharedValuesInto(tx, capture, {
    ref: input.ref,
    locale: byPart ? SHARED_DRAFT_SLOT : input.locale,
    changed: editsIn(pending),
    live: input.languageLive,
    pending,
    createdBy: input.createdBy,
    maxPerDoc: input.maxPerDoc,
    writable: (fields, proposed) =>
      writableOnEvery(fields, set =>
        ruledDocuments(input, pending, pickOf(proposed, set))
      ),
    structured: structuredShapes(input.refs),
    byHand,
    keepText: !byPart,
    // The shared part's draft goes, as a discard of it does and its shared base with it, only
    // once nothing is left in it: text an earlier release left there for another language is
    // kept first (`keepingLeftOverOf`).
    ...(byPart
      ? {
          keepLeftOver: (snapshot: Record<string, unknown>) =>
            keepingLeftOverOf(snapshot, input),
          removeWhenEmpty: {
            holdsNothing: (snapshot: Record<string, unknown>) =>
              editsIn(snapshot).length === 0 &&
              holdsNothingUncompared(snapshot, input),
            remove: byPart.removeSharedDraft,
          },
        }
      : {}),
  });
  return { ...did, kept: [...did.kept, ...ownByHand], live };
}

/**
 * Kept by part: `snapshot`, the shared part as the discard leaves it, with the text an earlier
 * release left in it for a language still waiting without its own, on the instance it belongs to
 * where that instance stays (`keepingLeftOver`), as a save in the discarding language keeps it.
 * The discard settles its own language's, not another's. Kept whole, `snapshot` as it is.
 */
export function keepingLeftOverOf(
  snapshot: Record<string, unknown>,
  input: Pick<SharedDiscardInput, "locale" | "refs" | "byPart">
): Record<string, unknown> {
  const byPart = input.byPart;
  if (byPart === undefined || input.locale === null) return snapshot;
  return keepingLeftOver(
    snapshot,
    {
      locale: input.locale,
      parts: [
        byPart.sharedRow,
        ...byPart.languages.flatMap(language =>
          language.own ? [language.own] : []
        ),
      ],
    },
    structuredShapes(input.refs)
  );
}

/** `values`' entries of the keys in `keys`. */
function pickOf(
  values: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> {
  return Object.fromEntries(keys.map(key => [key, values[key]]));
}

/**
 * The documents the caller's field rules judge putting `change` back on: kept whole, the
 * language's own change with it laid over; kept by part, each language's whole document, its live
 * one with its own draft and the shared draft holding `change` laid over it (`combinedDraft`), as
 * that language shows it, with the rules asked in that language.
 */
function ruledDocuments(
  input: SharedDiscardInput,
  pending: Record<string, unknown>,
  change: Record<string, unknown>
): RuledDocument[] {
  if (input.byPart === undefined) {
    const { after } = ruleDocuments({ stored: pending, change });
    return [{ data: after, applyWriteRules: input.rulesIn(input.locale) }];
  }
  const { sharedRow, keys, languages } = input.byPart;
  const shared = { ...sharedRow, snapshot: { ...pending, ...change } };
  const judged = Object.keys(change);
  return languages.map(language => {
    const held = combinedDraft(
      {},
      { shared, language: language.own },
      { keys, live: language.live }
    );
    const { after } = ruleDocuments({
      stored: language.live,
      settled: Object.fromEntries(
        Object.entries(held).filter(([name]) => !judged.includes(name))
      ),
      change: pickOf(held, judged),
    });
    return { data: after, applyWriteRules: input.rulesIn(language.locale) };
  });
}

/**
 * Whether the shared part's draft holds nothing outside what a publish compares: no text left in
 * a structure it holds, and no other value (a password, which a publish never compares) that
 * differs from live.
 */
export function holdsNothingUncompared(
  snapshot: Record<string, unknown>,
  input: Pick<SharedDiscardInput, "fields" | "refs" | "entity"> & {
    comparison: Pick<SharedDiscardInput["comparison"], "shared" | "live">;
  }
): boolean {
  const structured = structuredShapes(input.refs);
  const compared = new Set(
    comparedSharedFields(input.comparison.shared, input.fields, input.entity)
  );
  return Object.entries(snapshot).every(([name, value]) => {
    const shape = structured.get(name);
    if (shape !== undefined) {
      return !holdsText(splitSharedStructure(value, shape).overlay);
    }
    return (
      compared.has(name) || sameSharedValue(value, input.comparison.live[name])
    );
  });
}

/** Whether a structure's text holds any: a value at some depth that is neither null nor absent. */
function holdsText(level: unknown): boolean {
  if (Array.isArray(level)) return level.some(holdsText);
  if (typeof level === "object" && level !== null) {
    return Object.values(level).some(holdsText);
  }
  return level !== undefined && level !== null;
}
