/**
 * Whether one write holds its edit as a working draft, and under which key.
 *
 * Pure and exported so the rule can be tested directly. It composes the two
 * questions that were already separate — is this document eligible for the
 * split, and which locale keys its draft — into the single answer every write
 * path needs, so no caller can arrive at "hold" without also arriving at a key.
 *
 * Holding without a key is the failure this shape makes unrepresentable. A
 * draft written under a slot no later read looks in is lost in the worst
 * possible way: the author is told the save succeeded.
 *
 * @module domains/versions/draft-hold
 */

import type { FieldConfig } from "../../collections/fields/types";
import { NextlyError } from "../../errors/nextly-error";

import { isDraftSplitEligible } from "./draft-split-eligibility";
import type { ComponentSchemas } from "./restore-snapshot";
import { workingDraftLocale } from "./working-draft-locale";

export interface DraftHoldInput {
  collectionHasStatus: boolean;
  draftsVersioningEnabled: boolean;
  documentLocalized: boolean;
  fields: FieldConfig[];
  componentSchemas: ComponentSchemas | null;
  /** The entity's kind, for the eligibility rule only a Single applies. */
  entityKind?: "collection" | "single";
  /** The status this write names, if any. A write that names one is not held. */
  namedStatus: unknown;
  /** The committed status of the row being written. */
  liveStatus: unknown;
  /**
   * Whether this write changes a shared value while some language of the document is live: every
   * live language shows that value, so the write holds it, named status or not, unless it publishes
   * (a publish of a language carrying a shared change is judged as one of the shared part too).
   */
  changesLiveShared?: boolean;
  /**
   * The locale this write is for. A surface with no locale concept passes
   * nothing, which is what makes it decline a localized document rather than
   * key one under the wrong slot.
   */
  requestLocale?: string | null;
  /**
   * The app's default locale, for a request that named none.
   *
   * A write that names no locale still lands somewhere — the default language —
   * so its pending change has to key there too. Without this, a localized
   * document edited without an explicit locale is refused a hold and its edit
   * goes live, which is the opposite of what the caller asked for.
   */
  defaultLocale?: string | null;
}

export interface DraftHoldDecision {
  hold: boolean;
  draftLocale: string | null;
  /**
   * Whether the document may have a working draft at all. A publish promotes a
   * stored draft only while this holds: one left from before the schema made
   * the document ineligible is hidden from every read, so promoting it would
   * write values the publisher never saw.
   */
  eligible: boolean;
}

/**
 * What a write that changes a shared value does while the document is live in some language:
 * nothing, where no language is live to show it (`"none"`); hold it until a publish that includes
 * the shared part (`"hold"`, `DraftHoldInput.changesLiveShared`); or refuse it (`"refuse"`), where
 * the write takes its own language down while another language stays live.
 */
export type SharedEditWhileLive = "none" | "hold" | "refuse";

/**
 * The refusal of a write that takes its own language down and changes a shared value another live
 * language shows: held whole, the language would stay live, and written in place, the shared value
 * would go live in every other language. Taken down on its own first, the language's next save
 * holds the shared change as any other does.
 */
export function sharedEditTakingLanguageDownRefusal(
  logContext: Record<string, unknown>
): NextlyError {
  return NextlyError.conflict({
    reason: "state",
    message:
      "This save unpublishes its language and also changes a shared field, which the other live languages show. Save it in two steps: unpublish the language on its own first, then save the shared change, which waits for a publish that includes the shared part.",
    logContext: { reason: "shared-edit-taking-language-down", ...logContext },
  });
}

/** Decide whether this write holds its edit, and under which locale key. */
export function resolveDraftHold(input: DraftHoldInput): DraftHoldDecision {
  const draftLocale = workingDraftLocale({
    documentLocalized: input.documentLocalized,
    requestLocale: input.requestLocale,
    defaultLocale: input.defaultLocale,
  });
  const eligible = isDraftSplitEligible({
    collectionHasStatus: input.collectionHasStatus,
    draftsVersioningEnabled: input.draftsVersioningEnabled,
    fields: input.fields,
    componentSchemas: input.componentSchemas,
    entityKind: input.entityKind,
    documentLocalized: input.documentLocalized,
  });
  const holdsEdit =
    input.namedStatus === undefined && input.liveStatus === "published";
  const holdsShared =
    input.changesLiveShared === true && input.namedStatus !== "published";
  const hold =
    eligible &&
    (holdsEdit || holdsShared) &&
    // A localized document whose locale this write cannot name is not held.
    !(input.documentLocalized && draftLocale === null);
  return { hold, draftLocale, eligible };
}
