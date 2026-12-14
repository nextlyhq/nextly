/**
 * Direct API `nextly.trash.*`: deleted entries, from server code.
 *
 * The same trash REST answers at `/trash`: a page of the entries the caller
 * may see, newest first; a restore, which answers the unique values another
 * entry has taken since rather than failing; and removing entries for good.
 * Each goes through the same access checks REST makes, so a caller is refused
 * here exactly where REST would refuse them; trusted server code
 * (`overrideAccess`, the default) runs without them.
 *
 * @experimental
 * @module direct-api/namespaces/trash
 */
import { paginationMetaOf } from "../../api/trash/trash-page";
import type { RestoreEntryResult } from "../../domains/trash/restore-entry";
import type { TrashListItem } from "../../domains/trash/trash-records";
import {
  describeEmptyFor,
  describeRestoreFor,
  emptyTrashFor,
  listTrashFor,
  refuseNewValues,
  restoreMessageOf,
  restoreFor,
  trashItemRefOf,
  type TrashCaller,
} from "../../domains/trash/trash-service";
import type {
  DirectAPIConfig,
  ListResult,
  MutationResult,
} from "../types/shared";

import type { NextlyContext } from "./context";
import {
  accessOptions,
  directApiActor,
  mergeConfig,
  runAsCaller,
  suppliedByCall,
} from "./helpers";

/** What `trash.list` takes. */
export type TrashListArgs = DirectAPIConfig & {
  /** Only this collection's entries. */
  collection?: string;
  /** 1 to 100; 25 when left out. */
  limit?: number;
  /** From 1. Not read where `after` is given. */
  page?: number;
  /** The `next` cursor of the page before: this page starts after it. */
  after?: string;
};

/**
 * A page of the trash: the list's own `{ items, meta }`, and the cursor of
 * the next page, to pass back as `after`, or null on the last page.
 */
export type TrashListResult = ListResult<TrashListItem> & {
  next: string | null;
};

/** What `trash.restore` takes: the entry by its own id, or its trash record's. */
export type TrashRestoreArgs = DirectAPIConfig & {
  /** The trashed entry's own id. */
  id?: string;
  /** Its collection, needed only where two collections trashed the same id. */
  collection?: string;
  /** The trash record's id, as `trash.list` gives it, in place of `id`. */
  trashId?: string;
  /**
   * Answer what the restore would bring back, writing nothing: the record,
   * or the refusal the restore would meet. A value taken since is found only
   * by the restore itself.
   */
  describe?: boolean;
};

/** What `trash.restore` answers: the record it would restore, for `describe`. */
export type TrashRestoreItem<A extends TrashRestoreArgs> = A extends {
  describe: true;
}
  ? TrashListItem
  : RestoreEntryResult;

/** What `trash.empty` takes. */
export type TrashEmptyArgs = DirectAPIConfig & {
  /** Only this collection's entries; every one the caller may empty where left out. */
  collection?: string;
  /** Only these trash records. */
  ids?: string[];
  /**
   * Answer what the emptying would remove, removing nothing: exactly the
   * records it takes, or the refusal it would meet.
   */
  describe?: boolean;
};

/** @experimental */
export interface TrashNamespace {
  /** A page of the deleted entries the caller may see, newest first. */
  list(args?: TrashListArgs): Promise<TrashListResult>;
  /**
   * Bring a deleted entry back as it was, as a draft where it had been
   * published. Where a unique value it held is taken, nothing is written and
   * the item is `{ restored: false, conflicts }`: call again once they are
   * free. With `describe`, the item is the record it would restore.
   */
  restore<A extends TrashRestoreArgs>(
    args: A
  ): Promise<MutationResult<TrashRestoreItem<A>>>;
  /**
   * Remove deleted entries for good; the item names those removed, or with
   * `describe`, those it would remove.
   */
  empty(
    args?: TrashEmptyArgs
  ): Promise<MutationResult<{ removed: TrashListItem[] }>>;
}

/**
 * The caller as the trash takes it: judged as every namespace judges a call
 * (`suppliedByCall` over the instance's defaults), and recorded as whoever
 * acts, an API key as itself rather than its owner (`directApiActor`).
 */
function callerOf(
  defaultConfig: DirectAPIConfig,
  args: DirectAPIConfig
): TrashCaller {
  const access = accessOptions(
    mergeConfig(defaultConfig, suppliedByCall(args))
  );
  const actor = directApiActor(defaultConfig, args);
  return {
    ...(actor === undefined ? {} : { actor }),
    // Trusted only when the merged config says so, as a collection call is.
    overrideAccess: access.overrideAccess === true,
    ...(access.user === undefined ? {} : { user: access.user }),
    ...(access.authenticatedScope === undefined
      ? {}
      : { authenticatedScope: access.authenticatedScope }),
  };
}

export function createTrashNamespace(ctx: NextlyContext): TrashNamespace {
  return {
    // Run as the caller each call names, as every collection operation is.
    list: async (args = {}) =>
      runAsCaller(ctx.defaultConfig, args, async callArgs => {
        const page = await listTrashFor(callerOf(ctx.defaultConfig, callArgs), {
          ...(callArgs.collection === undefined
            ? {}
            : { collection: callArgs.collection }),
          ...(callArgs.limit === undefined ? {} : { limit: callArgs.limit }),
          ...(callArgs.page === undefined ? {} : { page: callArgs.page }),
          ...(callArgs.after === undefined ? {} : { after: callArgs.after }),
        });
        return {
          items: page.items,
          meta: paginationMetaOf(page),
          next: page.next,
        };
      }),
    restore: async <A extends TrashRestoreArgs>(args: A) =>
      runAsCaller(ctx.defaultConfig, args, async callArgs => {
        // A caller written for new values is told they are not taken.
        refuseNewValues((callArgs as { values?: unknown }).values);
        const caller = callerOf(ctx.defaultConfig, callArgs);
        const ref = trashItemRefOf(callArgs);
        // The answer's type follows `describe`, which TypeScript cannot
        // narrow a generic by: each branch answers the type it names.
        if (callArgs.describe === true) {
          const record = await describeRestoreFor(caller, ref);
          return {
            message:
              "Nothing was restored: this is the entry a restore would bring back.",
            item: record as TrashRestoreItem<A>,
          };
        }
        const item = await restoreFor(caller, ref);
        return {
          message: restoreMessageOf(item),
          item: item as TrashRestoreItem<A>,
        };
      }),
    empty: async (args = {}) =>
      runAsCaller(ctx.defaultConfig, args, async callArgs => {
        const caller = callerOf(ctx.defaultConfig, callArgs);
        const query = {
          ...(callArgs.collection === undefined
            ? {}
            : { collection: callArgs.collection }),
          ...(callArgs.ids === undefined ? {} : { ids: callArgs.ids }),
        };
        if (callArgs.describe === true) {
          const removed = await describeEmptyFor(caller, query);
          return {
            message:
              removed.length === 1
                ? "1 entry would be removed for good; nothing was removed."
                : `${removed.length} entries would be removed for good; nothing was removed.`,
            item: { removed },
          };
        }
        const removed = await emptyTrashFor(caller, query);
        return {
          message:
            removed.length === 1
              ? "1 entry removed for good."
              : `${removed.length} entries removed for good.`,
          item: { removed },
        };
      }),
  };
}
