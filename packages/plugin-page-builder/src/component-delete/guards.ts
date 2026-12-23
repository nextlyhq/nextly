/**
 * The two ways a component could still be taken from pages that use it, other
 * than Delete component, refused.
 *
 * ## A component's own delete goes through Delete component, or not at all
 *
 * Delete component fences the component, checks under the fence that
 * nothing uses it, and only then deletes it. Any other delete would skip
 * that check, so a `beforeDelete` hook refuses it unless:
 *
 * - its hook context carries a run id (set by the server-side caller of the
 *   Direct API, never read from a request body), and
 * - that id is the component's open `delete` run, at its `deleting` step.
 *
 * The refusal of a component in use names where it is used, read as the
 * unpublish refusal reads it below, so a delete through the API says what to
 * change; any other points at Delete component.
 *
 * Registered after the Layout guard, so a component a Layout uses is refused
 * with the Layout named first: changing the Layout is what the author must do
 * either way. Inside a caller's transaction (a batch) it refuses without
 * reading, as the Layout guard does: a batch is never the delete's own write.
 *
 * ## Unpublishing a component documents place is refused
 *
 * A reader is served only published components, so unpublishing one takes it
 * off every page that places it as surely as deleting it would. The refusal
 * names the documents the person may read and counts the rest.
 *
 * The usage index answers first, and a use it names refuses. It is a hint,
 * maintained after commit, so its "none" is never taken as the answer: every
 * document is then read as stored, as the delete's own check reads it, within
 * a budget. A use found refuses; a walk that could not finish, or a document
 * it could not read, refuses too, saying the use can't be confirmed. Doubt
 * counts as use.
 *
 * A save placing the component while it is unpublished is not fenced here,
 * and need not be: placing an unpublished component is allowed by design
 * (`component-readiness-hook.ts`: publishing a page before its components is
 * an ordinary order of work, so the save reports and never refuses). Such a
 * save lands where a save made just after the unpublish lands anyway.
 *
 * Neither reaches a write that skips hooks, nor core's all-languages
 * lifecycle, which runs no collection hooks: the known limit of every guard a
 * plugin registers.
 *
 * @module component-delete/guards
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";

import type { HostFinder } from "../fields/blocks-composition";
import { documentKeyOf } from "../host-rewrite/contract";
import type { FenceStore } from "../host-rewrite/fence";
import type { ComponentDeleteRewriteService } from "../host-rewrite/service";
import type { PersonReads } from "../layout-removal/layout-references";
import { unpublishes } from "../unpublish-write";

import { namedDocuments, type NamingDeps } from "./hosts";
import { COMPONENT_DELETE_CONTEXT_KEY } from "./job";
import type { PartPages } from "./judge";
import {
  deleteRefusal,
  DELETE_THROUGH_THE_ACTION,
  NOT_IN_A_BATCH,
  unpublishRefusal,
} from "./words";

/** How many documents the walk before an unpublish reads at most. */
const UNPUBLISH_DOCUMENTS = 2000;

/** How long the walk before an unpublish reads for at most. */
const UNPUBLISH_MS = 10_000;

/**
 * Who places a component, read from every document as stored, within the
 * budget: the delete's own check, as the system, writing nothing. Any host it
 * would convert, and any it could not judge, counts as a use.
 */
export function storedUseCheck(
  service: () => Pick<ComponentDeleteRewriteService, "plan">
): (componentId: string) => Promise<UseCheck> {
  return async componentId => {
    const slice = await service().plan({
      componentId,
      // The walk reads as the system and, as a plan, writes nothing, so it
      // is made for nobody.
      caller: { caller: null, user: null },
      after: null,
      maxDocuments: UNPUBLISH_DOCUMENTS,
      deadline: new Date(Date.now() + UNPUBLISH_MS),
    });
    const keys = [
      ...new Set(
        [...slice.report.rewritten, ...slice.report.left.map(l => l.host)].map(
          host => documentKeyOf(host)
        )
      ),
    ];
    if (keys.length > 0) {
      return { kind: "used", keys, complete: slice.complete };
    }
    return slice.complete ? { kind: "unused" } : { kind: "unsure" };
  };
}

/** The plugin context the guards need, named structurally. */
export interface ComponentGuardContext {
  hooks: {
    on(
      type: string,
      collection: string,
      handler: (context: unknown) => unknown
    ): void;
  };
}

/** What the guards are wired with. */
export interface ComponentGuardArgs {
  readonly ctx: ComponentGuardContext;
  /** The RESOLVED collection components are stored in. */
  readonly components: string;
  readonly runs: () => Pick<FenceStore, "runFor">;
  /** The usage index's answer to who places a component; absent, none is asked. */
  readonly hostsOf?: () => HostFinder | undefined;
  /** Every document read as stored, within a budget: who places it. */
  readonly confirmUnused: (componentId: string) => Promise<UseCheck>;
  /**
   * Whether the store has the Draft/Published lifecycle (see
   * {@link storeLifecycle}), told whether the save runs inside a caller's
   * transaction. Without one, `status` is an ordinary field of the host's,
   * and no save unpublishes a component.
   */
  readonly lifecycle: (inATransaction: boolean) => Promise<boolean>;
  /**
   * The pages that chose a component as their own header or footer, which a
   * delete's refusal names too; absent where the host keeps no pages of the
   * Page Builder's. An unpublish is not judged by them: such a page falls
   * back to the site's default while the component is unpublished.
   */
  readonly partPages?: {
    /** The pages collection their ids are in. */
    readonly collection: string;
    readonly choosing: (componentId: string) => Promise<PartPages>;
  };
}

/**
 * Whether the component store has the Draft/Published lifecycle, as its
 * registry record says.
 *
 * A save made on its own runs its `beforeChange` hooks before its
 * transaction opens, so there the record is read afresh, on the pool, with
 * no connection of the write's held, and only that fresh answer can let a
 * save through. A save inside a caller's transaction holds one, and a read
 * on the pool could wait behind it for ever on a pool of one, so there
 * nothing is read and the store counts as having a lifecycle: the check
 * runs. A read that fails counts the same way. The cost is that, inside a
 * caller's transaction, a host store without a lifecycle has an edit of its
 * own `status` field refused as an unpublish where a component it holds is
 * used.
 */
export function storeLifecycle(
  read: () => Promise<boolean>
): (inATransaction: boolean) => Promise<boolean> {
  return async inATransaction => {
    if (inATransaction) return true;
    try {
      return await read();
    } catch {
      return true;
    }
  };
}

/** What reading every document as stored found. */
export type UseCheck =
  | { readonly kind: "unused" }
  /**
   * The documents placing it, or that could not be judged; `complete` false
   * when the walk stopped before the last document, so there may be more.
   */
  | {
      readonly kind: "used";
      readonly keys: readonly string[];
      readonly complete: boolean;
    }
  /** The walk ran out of budget before the last document. */
  | { readonly kind: "unsure" };

/** The parts of a hook context the guards read. */
interface GuardHookContext {
  data?: unknown;
  originalData?: unknown;
  context?: Record<string, unknown>;
  executor?: unknown;
  user?: PersonReads["user"];
  req?: { nextly?: unknown };
}

/** Register both guards on the component store, by its RESOLVED slug. */
export function registerComponentGuards(args: ComponentGuardArgs): void {
  args.ctx.hooks.on("beforeDelete", args.components, async context => {
    await admitDelete(args, context as GuardHookContext);
  });
  // `beforeChange`, not `beforeUpdate`: it runs after every `beforeUpdate`
  // hook, so a status another hook sets is the status judged.
  args.ctx.hooks.on("beforeChange", args.components, async context => {
    if (!unpublishes(context)) return;
    const hook = context as GuardHookContext;
    if (!(await hasLifecycle(args, hook.executor !== undefined))) return;
    await refuseUnpublishWhileUsed(args, hook);
  });
}

/**
 * Whether the store has a lifecycle, asked only of a save that would
 * unpublish. One that can't be read counts as having one, so the check runs.
 */
async function hasLifecycle(
  args: ComponentGuardArgs,
  inATransaction: boolean
): Promise<boolean> {
  try {
    return await args.lifecycle(inATransaction);
  } catch {
    return true;
  }
}

/**
 * Let through only the delete's own write, at its delete step. Any other is
 * refused: naming where the component is used, where it is.
 */
async function admitDelete(
  args: ComponentGuardArgs,
  hook: GuardHookContext
): Promise<void> {
  if (hook.executor !== undefined) throw refusal(NOT_IN_A_BATCH, "batch");
  if (await isTheDeleteStep(args, hook)) return;
  const id = idIn(hook.data) ?? idIn(hook.originalData);
  const found = id === null ? null : await usesOf(args, hook, id);
  if (found?.kind === "used") {
    throw refusal(deleteRefusal(found), "delete-used");
  }
  const chosen = id === null ? null : await partPagesOf(args, hook, id);
  if (chosen !== null) throw refusal(deleteRefusal(chosen), "delete-used");
  throw refusal(DELETE_THROUGH_THE_ACTION, "not-the-delete-action");
}

/**
 * The pages that chose the component as their own header or footer, named
 * for the person; `null` where none did, or where the host keeps no pages.
 * A read that stopped early says "at least".
 */
async function partPagesOf(
  args: ComponentGuardArgs,
  hook: GuardHookContext,
  id: string
): Promise<Uses | null> {
  const parts = args.partPages;
  if (parts === undefined) return null;
  const read = await parts.choosing(id);
  if (read.ids.length === 0) return null;
  const keys = read.ids.map(page =>
    documentKeyOf({ kind: "collection", slug: parts.collection, id: page })
  );
  return { ...(await namesFor(hook, keys)), whole: read.complete };
}

/** Where a component is used, as a refusal names it. */
interface Uses {
  readonly titles: string[];
  readonly others: number;
  /** Whether the documents found are all there are. */
  readonly whole: boolean;
}

/**
 * The documents using a component, named for the person the hook runs as:
 * the usage index first, a hint, then, where it names none, every document
 * read as stored, within a budget.
 */
async function usesOf(
  args: ComponentGuardArgs,
  hook: GuardHookContext,
  id: string
): Promise<
  ({ readonly kind: "used" } & Uses) | { readonly kind: "unused" | "unsure" }
> {
  const indexed = await indexedHosts(args.hostsOf?.(), id);
  if (indexed.keys.length > 0) {
    return {
      kind: "used",
      ...(await namesFor(hook, indexed.keys)),
      whole: indexed.whole,
    };
  }
  const confirmed = await args.confirmUnused(id);
  if (confirmed.kind !== "used") return confirmed;
  // "At least N" where the walk stopped early.
  return {
    kind: "used",
    ...(await namesFor(hook, confirmed.keys)),
    whole: confirmed.complete,
  };
}

/**
 * Whether this delete is the delete action's own: its hook context carries the
 * id of the component's open `delete` run, and that run is at `deleting`.
 */
async function isTheDeleteStep(
  args: ComponentGuardArgs,
  hook: GuardHookContext
): Promise<boolean> {
  const id = idIn(hook.data) ?? idIn(hook.originalData);
  const token = tokenIn(hook.context);
  if (id === null || token === null) return false;
  const run = await args.runs().runFor(id, "delete");
  return run !== null && run.id === token && run.phase === "deleting";
}

/** The run id a hook context carries for the delete action, or null. */
function tokenIn(context: Record<string, unknown> | undefined): string | null {
  const token = context?.[COMPONENT_DELETE_CONTEXT_KEY];
  return typeof token === "string" && token !== "" ? token : null;
}

/** Refuse unpublishing a component any document places, or may place. */
async function refuseUnpublishWhileUsed(
  args: ComponentGuardArgs,
  hook: GuardHookContext
): Promise<void> {
  if (hook.executor !== undefined) {
    throw refusal(
      "Components can't be unpublished as part of a batch, because whether a page uses one can't be checked safely there. Unpublish each one on its own.",
      "unpublish-batch"
    );
  }
  const id = idIn(hook.originalData) ?? idIn(hook.data);
  if (id === null) return;
  const found = await usesOf(args, hook, id);
  if (found.kind === "unused") return;
  if (found.kind === "used") {
    throw refusal(unpublishRefusal(found), "unpublish-used");
  }
  throw refusal(
    unpublishRefusal({ titles: [], others: 0, whole: false }),
    "unpublish-unconfirmed"
  );
}

/** The documents the usage index says place the component, and if it is whole. */
async function indexedHosts(
  hosts: HostFinder | undefined,
  id: string
): Promise<{ keys: string[]; whole: boolean }> {
  if (hosts === undefined) return { keys: [], whole: false };
  const [whole, found] = await Promise.all([
    hosts.whole(),
    hosts.placing([id]),
  ]);
  const keys = [
    ...new Set(
      found.hosts.map(host =>
        documentKeyOf(
          host.single === true
            ? { kind: "single", slug: host.slug }
            : { kind: "collection", slug: host.slug, id: host.id }
        )
      )
    ),
  ];
  return { keys, whole: whole && found.complete };
}

/**
 * The documents named to the person the hook runs as, through the Direct API
 * the request carries; every one counted where there is neither.
 */
async function namesFor(
  hook: GuardHookContext,
  keys: readonly string[]
): Promise<{ titles: string[]; others: number }> {
  const nextly = hook.req?.nextly as NamingDeps["nextly"] | undefined;
  if (nextly === undefined || hook.user === undefined) {
    return { titles: [], others: keys.length };
  }
  const list = await namedDocuments(
    { nextly, asPerson: { overrideAccess: false, user: hook.user } },
    keys
  );
  return {
    titles: list.named.map(document => document.title),
    others: list.unreadable + list.more,
  };
}

/** A refusal an author sees: a typed conflict carrying the words. */
function refusal(message: string, reason: string): NextlyError {
  return NextlyError.conflict({
    reason: "state",
    message,
    logContext: { reason: `component-guard-${reason}` },
  });
}

/**
 * A row's id as the run table keys it, or null: a string as it is, a number
 * as its string, as the other host-address helpers read one, so a store with
 * numeric ids is guarded like any other.
 */
function idIn(row: unknown): string | null {
  if (typeof row !== "object" || row === null) return null;
  const id = (row as { id?: unknown }).id;
  if (typeof id === "string" && id !== "") return id;
  return typeof id === "number" && Number.isFinite(id) ? String(id) : null;
}
