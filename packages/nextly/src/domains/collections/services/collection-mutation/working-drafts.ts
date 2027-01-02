/**
 * A working draft's write: what it is handed, what it answers, and which of its keys a save
 * sets or leaves untouched.
 */

import { isDeepStrictEqual } from "node:util";

import type { FieldDefinition } from "@nextly/schemas/dynamic-collections";

import type { AuthenticatedScope } from "../../../../auth/authenticated-scope";
import type { RequestActor } from "../../../../auth/request-actor";
import type { DeferredRowId } from "../../../../shared/lib/repeater-row-ids";
import type { InstancesPutBack } from "../../../field-groups/field-group-write-access";
import type { ComponentSchemas } from "../../../versions/restore-snapshot";
import type { FieldSources } from "../../../versions/restored-from";
import type { UserContext } from "../collection-types";

import type { FilteredWriteCheck } from "./write-filter";

/**
 * The change waiting over an entry as a save found it before its transaction, and the fields of it
 * its writer may not read: `EVERY_FIELD` where they aren't shown the change.
 */
export interface JudgedWaitingChange {
  readonly document: Record<string, unknown>;
  readonly hidden: ReadonlySet<string>;
}

export interface WorkingDraftWriteContext {
  collection: unknown;
  /**
   * What the field rules kept at the live row's value because the writer may not write it: each
   * path, its live value, and the save as sent before the rules ran. A save held over another
   * writer's pending change keeps that change's value there instead (`keepPendingWhereDenied`),
   * and never says of a field hidden from its writer whether what they sent is that value.
   */
  keptAtStored?: {
    paths: ReadonlySet<string>;
    values: ReadonlyMap<string, unknown>;
    sent: Record<string, unknown>;
    waiting: JudgedWaitingChange | undefined;
    /** See `keepDeniedAtStoredOnUpdate`'s `putBack`. */
    putBack: InstancesPutBack;
  };
  collectionHasStatus: boolean;
  /** The entry's own table, whose version counter a held edit moves. */
  tableName: string;
  componentFieldData: Record<string, unknown>;
  /**
   * The locale this document's working draft is keyed under, from
   * `workingDraftLocale`. `null` is the unlocalized slot, not "unknown": the
   * store, the read overlay, the promote and the discard must all derive it the
   * same way, because a draft written under one key and looked for under
   * another is never found again and the edit disappears without an error.
   */
  draftLocale: string | null;
  fields: FieldDefinition[];
  manyToManyData: Record<string, string[]>;
  params: {
    collectionName: string;
    entryId: string;
    /** The language the write named, which its components were read in. */
    locale?: string;
    user?: UserContext;
    /** Who made the write, for the save's history event. */
    actor?: RequestActor;
    /** The version a restore write restored; recorded on the save's version. */
    sourceVersionNo?: number | null;
    /** The fields this write restored, and their versions; see `restored-from`. */
    restoredFrom?: FieldSources;
    /** The write's trust and key scope, for the held field groups' own rules. */
    overrideAccess?: boolean;
    authenticatedScope?: AuthenticatedScope;
  };
  parentRow: Record<string, unknown>;
  /**
   * The live parent row before this write, at `parentRow`'s shape. A first
   * held save is compared with the live document built from it: `parentRow`
   * already carries this write, so it cannot tell a change from none.
   */
  liveParentRow: Record<string, unknown>;
  snapshotComponents: Record<string, unknown> | undefined;
  snapshotM2M: Record<string, string[]> | undefined;
  splitComponentSchemas: ComponentSchemas | null;
  updatePayload: Record<string, unknown>;
  /**
   * The update filters that judged this write. A held edit may not change a
   * field one of them names: the live row was matched, and the edit, put
   * live later, could leave the entry outside the filter.
   */
  updateFilters?: readonly FilteredWriteCheck[];
  /**
   * The row ids no text keeps that the save's walk kept for this judgement (`deferred`): each the
   * held change it saves onto does not hold is refused once that change is read.
   */
  deferredRowIds?: readonly DeferredRowId[];
  /**
   * The translatable fields this save wrote, which the locale split moved
   * out of `updatePayload`: what makes a save touch its language's draft.
   */
  translatedKeys?: readonly string[];
}

/**
 * The fields `data` holds only as the defaults put in it (`defaults`), as they
 * were put there: nobody who could have changed one did.
 */
export function untouchedIn(
  data: Readonly<Record<string, unknown>>,
  defaults: Readonly<Record<string, unknown>>
): ReadonlySet<string> {
  return new Set(
    Object.keys(defaults).filter(
      name =>
        Object.hasOwn(data, name) &&
        isDeepStrictEqual(data[name], defaults[name])
    )
  );
}

/**
 * The top-level keys a save sets: what a held save laid over the working
 * draft, and what a save in place wrote, which says the parts it changed
 * (`partsWritten`). A translatable value is among them however drafts are
 * kept: the locale split moves it out of `updatePayload` into the
 * translations row, and a save to a draft that already exists builds on that
 * draft, so a key left out here is dropped from the draft while the save
 * reports success.
 */
export function keysSaveSets(
  ctx: Pick<
    WorkingDraftWriteContext,
    "updatePayload" | "componentFieldData" | "manyToManyData" | "translatedKeys"
  >
): Set<string> {
  return new Set<string>([
    ...Object.keys(ctx.updatePayload),
    ...Object.keys(ctx.componentFieldData),
    ...Object.keys(ctx.manyToManyData),
    ...(ctx.translatedKeys ?? []),
  ]);
}

/** What the caller needs back: the draft as a read would shape it, and its predecessor. */
export interface WorkingDraftWriteResult {
  /** The update filter a held edit changes a field of, which holds nothing. */
  refusedBy?: FilteredWriteCheck;
  workingDraftDocument?: Record<string, unknown>;
  /**
   * The draft as it was stored, its component markers included — what a
   * publish promotes, with every field-group value the save's rules kept at
   * what it replaces. The document a held save's provenance is recorded from,
   * so a text the rules denied is recorded at what the draft holds, never at
   * what was sent.
   */
  storedDraftDocument?: Record<string, unknown>;
  /** The draft BEFORE this save, so a hook diffing old against new is like-for-like. */
  priorWorkingDraftDocument?: Record<string, unknown>;
}
