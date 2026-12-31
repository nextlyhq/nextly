/**
 * Delete component: delete a component nothing uses. The one way a component
 * is deleted (`guards.ts`).
 *
 * A component in use is never deleted, and no document is ever changed to
 * make it unused: the person is told where it is used, and changes those
 * pages themselves. A delete would otherwise leave pages quietly drawing
 * nothing where it was, or, had its copies been turned into plain blocks,
 * pages that no longer follow it.
 *
 * ## The steps, as the run's row records them
 *
 * 1. **Open** (`preflight`). Inserting the run's row is the fence: from now on
 *    no write may add a copy (`host-rewrite/fence.ts`). Opened by a person core's
 *    own delete gate lets delete THIS component (`mayDeleteEntry`), asked
 *    again before every step.
 * 2. **Check** (`preflight`, a slice per step, its cursor on the row;
 *    `judge.ts`). Any use found stops it: the fence comes down and the answer
 *    lists where it is used. A save holding the component meanwhile resets
 *    the cursor, so the check starts over, and each move on is a
 *    compare-and-set on the cursor it read.
 * 3. **Checked** (`done`): once the last slice found no use, moved from
 *    `preflight` by compare-and-set on the cursor, so a save that reset it
 *    makes the move miss. A save landing now, while the run is at `done`,
 *    sends it back to `converting` (`host-rewrite/in-transaction.ts`), which
 *    this module reads as "check again from the start".
 * 4. **Delete** (`deleting`): moved from `done` by compare-and-set, under the
 *    composition graph lock (`FenceStore.advance`), so a save or a Layout
 *    write since sends the run back instead. Which pages chose it as their
 *    own header or footer is read once more, since no fence covers that
 *    choice. The component is deleted as the person, the run's id in the
 *    hook context, which the delete guard requires; the Layout and site
 *    default guards judge that delete as they judge any other.
 * 5. **Deleted** (`deleted`): the row stays for good, as the tombstone that
 *    refuses any save still holding the component, however long it was held.
 *    A run at `deleting` whose component is still there is a delete stopped
 *    part way, reported as checking, and carried on by its starter's next
 *    step.
 *
 * A run an earlier version left converting (`converting`, `final`, or `done`
 * before this version's check) is checked again from the start. Nothing is
 * converted.
 *
 * ## Who it runs as, and when it runs
 *
 * Each call of the delete route by the person who started it carries the
 * delete on by one step, and the dialog calls it until it is finished.
 * Anyone else is refused while it runs. The sweep (`sweep.ts`) only finishes
 * a delete that stopped after its write; it never deletes a component.
 *
 * @module component-delete/job
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import type { Nextly } from "nextly";

import { documentKeyOf } from "../host-rewrite/contract";
import type {
  DeletionRun,
  FenceStore,
  StoredPhase,
} from "../host-rewrite/fence";
import { PREFLIGHT_RESTART } from "../host-rewrite/in-transaction";
import {
  runStarterOf,
  type ComponentDeleteRewriteService,
  type RewriteCaller,
} from "../host-rewrite/service";

import {
  DELETE_BUSY_REASON,
  type ComponentDeleteResult,
  type DocumentList,
  type PageReach,
} from "./contract";
import { namedDocuments } from "./hosts";
import { judge, type JudgeDeps, type Judged } from "./judge";
import { MESSAGES, SOMEONE_ELSE_IS_DELETING } from "./words";

/** The hook-context key the delete's own write carries the run's id under. */
export const COMPONENT_DELETE_CONTEXT_KEY = "pageBuilder.componentDelete";

/** What the delete needs, injected so a test can drive it. */
export interface ComponentDeleteDeps extends JudgeDeps {
  /** The component store: its collection. */
  readonly components: string;
  /** The caller, as the rewrite takes them. */
  readonly caller: RewriteCaller;
  readonly rewrite: ComponentDeleteRewriteService;
  readonly runs: Pick<
    FenceStore,
    "runFor" | "advance" | "advanceFrom" | "closeRun" | "markDeleted"
  >;
  readonly nextly: Pick<Nextly, "find" | "findByID" | "delete">;
  /** Whether core's delete gate lets the caller delete THIS component. */
  readonly mayDeleteIt: () => Promise<boolean>;
}

/** What one call answers: the envelope's message and item. */
export interface ComponentDeleteAnswer {
  readonly message: string;
  readonly item: ComponentDeleteResult;
}

/** The phases an earlier version's converting walk left a run at. */
const WALKED: readonly StoredPhase[] = ["converting", "final", "done"];

/**
 * A dry run: where it is used, over one slice of the documents, changing
 * nothing, and the delete already open, if any.
 */
export async function planComponentDelete(
  deps: ComponentDeleteDeps,
  after: string | null
): Promise<ComponentDeleteAnswer> {
  await requireReadable(deps);
  const [mayDelete, run] = await Promise.all([
    deps.mayDeleteIt(),
    deps.runs.runFor(deps.componentId, "delete"),
  ]);
  const judged = await judge(deps, after);
  return answer(deps, statusOf(judged), {
    mayDelete,
    run: runInfo(deps, run),
    ...found(judged),
  });
}

/**
 * What a slice comes to: a use first, since that is what the person acts on,
 * then anything else that stops it, then whether there is more to read.
 */
function statusOf(judged: Judged): ComponentDeleteResult["status"] {
  const { using } = judged.plan;
  if (using.named.length + using.unreadable + using.more > 0) return "used";
  if (judged.blocked) return "refused";
  return judged.plan.complete ? "none" : "counting";
}

/** What the check found, as an answer carries it. */
function found(
  judged: Judged
): Pick<
  ComponentDeleteResult,
  "plan" | "pages" | "layouts" | "left" | "leftMore"
> {
  return {
    plan: judged.plan,
    ...(judged.pages === undefined ? {} : { pages: judged.pages }),
    ...(judged.layouts === undefined ? {} : { layouts: judged.layouts }),
    ...(judged.left.length === 0 ? {} : { left: judged.left }),
    ...(judged.leftMore === 0 ? {} : { leftMore: judged.leftMore }),
  };
}

/** Start the delete, or carry the caller's own on by one step. */
export async function stepComponentDelete(
  deps: ComponentDeleteDeps
): Promise<ComponentDeleteAnswer> {
  const held = await deps.runs.runFor(deps.componentId, "delete");
  // Once the component is being deleted, its run answers for it, and its
  // starter carries it on.
  if (held !== null && isMine(deps, held) && afterTheDelete(held)) {
    return carryOn(deps, held);
  }
  try {
    await requireReadable(deps);
  } catch (error) {
    // A second request of the same person may have deleted it since the run
    // was read: the run as it stands now answers.
    const now = await deps.runs.runFor(deps.componentId, "delete");
    if (now !== null && isMine(deps, now) && afterTheDelete(now)) {
      return carryOn(deps, now);
    }
    throw error;
  }
  if (held !== null && !isMine(deps, held)) throw someoneElse(deps);
  // A precondition of every step, judged for THIS component by core's own
  // gate: a rule that lets the caller delete some components does not let
  // them delete one it refuses. A delete they had open stops.
  if (!(await deps.mayDeleteIt())) return refuseNotGranted(deps, held);
  const run =
    held ??
    (
      await deps.rewrite.open(
        deps.componentId,
        deps.caller,
        "delete",
        "preflight"
      )
    ).run;
  if (!isMine(deps, run)) throw someoneElse(deps);
  return carryOn(deps, run);
}

/**
 * Refuse a caller core's gate no longer lets delete the component, closing a
 * run of theirs that has not reached the delete. Moved on since it was read
 * (deleted by a second request of theirs), the tombstone answers, and is never
 * closed.
 */
async function refuseNotGranted(
  deps: ComponentDeleteDeps,
  held: DeletionRun | null
): Promise<ComponentDeleteAnswer> {
  if (
    held !== null &&
    !(await deps.runs.closeRun(held.id, ["preflight", ...WALKED]))
  ) {
    const now = await deps.runs.runFor(deps.componentId, "delete");
    if (now !== null && isMine(deps, now) && now.phase === "deleted") {
      return carryOn(deps, now);
    }
  }
  throw NextlyError.forbidden({
    logContext: {
      reason: "component-delete-not-granted",
      componentId: deps.componentId,
    },
  });
}

/** The open delete's state, changing nothing. */
export async function componentDeleteProgress(
  deps: ComponentDeleteDeps
): Promise<ComponentDeleteAnswer> {
  const run = await deps.runs.runFor(deps.componentId, "delete");
  // Done only once the delete committed: a tombstone, or a run at its delete
  // whose component is gone.
  if (run !== null && isMine(deps, run) && (await isDone(deps, run))) {
    return answer(deps, "done", { mayDelete: true, run: runInfo(deps, run) });
  }
  await requireReadable(deps);
  const mayDelete = await deps.mayDeleteIt();
  if (run === null) return answer(deps, "idle", { mayDelete, run: null });
  return answer(deps, "preflight", { mayDelete, run: runInfo(deps, run) });
}

/** Whether the run's delete has committed. */
async function isDone(
  deps: ComponentDeleteDeps,
  run: DeletionRun
): Promise<boolean> {
  if (run.phase === "deleted") return true;
  return run.phase === "deleting" && !(await componentExists(deps));
}

/** One step of the caller's own run, by the phase it is at. */
async function carryOn(
  deps: ComponentDeleteDeps,
  run: DeletionRun
): Promise<ComponentDeleteAnswer> {
  switch (run.phase) {
    case "preflight":
      return check(deps, run);
    case "deleting":
      return deleteIt(deps, run);
    case "deleted":
      return answer(deps, "done", { mayDelete: true, run: runInfo(deps, run) });
    default:
      return checkAgain(deps, run);
  }
}

/**
 * A run sent back to `converting` by a save after the check, or left at a
 * converting walk by an earlier version: its check starts again from the
 * first document. Lost to a second request that moved it, the run as it
 * stands answers.
 */
async function checkAgain(
  deps: ComponentDeleteDeps,
  run: DeletionRun
): Promise<ComponentDeleteAnswer> {
  if (await deps.runs.advance(run.id, run.phase, "preflight", null)) {
    return check(deps, { ...run, phase: "preflight", cursor: null });
  }
  return checking(deps);
}

/** Where a check's slice starts: the first document after a restart. */
function checkStart(cursor: string | null): string | null {
  return cursor === null || cursor.startsWith(PREFLIGHT_RESTART)
    ? null
    : cursor;
}

/**
 * Step 2, one slice: stop with nothing changed, go on to the next slice, or,
 * once the last is judged with no use found, go on to the delete. Each move
 * on is from the cursor the slice started at, so a save that reset it
 * meanwhile (the check starts over) makes the move miss, and the next step
 * judges from the first document again.
 */
async function check(
  deps: ComponentDeleteDeps,
  run: DeletionRun
): Promise<ComponentDeleteAnswer> {
  const judged = await judge(deps, checkStart(run.cursor));
  const at = { phase: "preflight" as const, cursor: run.cursor };
  if (judged.blocked) {
    if (!(await deps.runs.closeRun(run.id, ["preflight"]))) {
      // Moved on since it was read, by a second request of the same person.
      return checking(deps);
    }
    return answer(deps, statusOf(judged), {
      mayDelete: true,
      run: null,
      ...found(judged),
      ...(await pagesWhereMissing(deps, judged.pages)),
    });
  }
  if (!judged.plan.complete) {
    await deps.runs.advanceFrom(run.id, at, {
      phase: "preflight",
      cursor: judged.plan.next,
    });
    return checking(deps);
  }
  if (
    !(await deps.runs.advanceFrom(run.id, at, { phase: "done", cursor: null }))
  ) {
    // A save reset the check while this slice read: it starts again.
    return checking(deps);
  }
  if (!(await deps.runs.advance(run.id, "done", "deleting", null))) {
    // A save since the check sent the run back: check again.
    return checking(deps);
  }
  return deleteIt(deps, { ...run, phase: "deleting", cursor: null });
}

/** The answer of a delete still checking, from the run as it stands. */
async function checking(
  deps: ComponentDeleteDeps
): Promise<ComponentDeleteAnswer> {
  const now = await deps.runs.runFor(deps.componentId, "delete");
  if (now !== null && isMine(deps, now) && afterTheDelete(now)) {
    return carryOn(deps, now);
  }
  return answer(deps, "preflight", {
    mayDelete: true,
    run: now === null ? null : runInfo(deps, now),
  });
}

/**
 * Step 4: read once more which pages chose it for a part, delete the
 * component as the person, then leave the tombstone. A delete stopped by a
 * page's choice, or refused, leaves the component and takes the fence down,
 * unless it committed before failing, which a read tells.
 */
async function deleteIt(
  deps: ComponentDeleteDeps,
  run: DeletionRun
): Promise<ComponentDeleteAnswer> {
  if (await componentExists(deps)) {
    const chosen = await pagesChoosingIt(deps);
    if (chosen !== null) {
      await stepBack(deps, run);
      return answer(deps, "used", {
        mayDelete: true,
        run: null,
        plan: { complete: true, next: null, using: chosen },
        ...(await pagesWhereMissing(deps, undefined)),
      });
    }
    try {
      await deps.nextly.delete({
        collection: deps.components,
        id: deps.componentId,
        ...deps.asPerson,
        context: { [COMPONENT_DELETE_CONTEXT_KEY]: run.id },
      });
    } catch (error) {
      if (await componentExists(deps)) {
        await stepBack(deps, run);
        throw error;
      }
    }
  }
  // The tombstone, its progress dropped in the same transaction.
  await deps.runs.markDeleted(run.id, deps.now().toISOString());
  return answer(deps, "done", {
    mayDelete: true,
    run: { yours: true, step: "deleted" },
  });
}

/**
 * The pages that chose it as their own header or footer now, named for the
 * person; `null` when there are none. A read that could not finish counts as
 * a choice, named by nothing.
 */
async function pagesChoosingIt(
  deps: ComponentDeleteDeps
): Promise<DocumentList | null> {
  const pages = deps.pagesCollection;
  if (deps.partPages === undefined || pages === undefined) return null;
  const read = await deps.partPages();
  if (read.ids.length === 0 && read.complete) return null;
  const list = await namedDocuments(
    deps,
    read.ids.map(id => documentKeyOf({ kind: "collection", slug: pages, id }))
  );
  return read.complete ? list : { ...list, unreadable: list.unreadable + 1 };
}

/**
 * The page count a refusal says, where the slice that stopped it was not the
 * first (which counts them) and the host counts them.
 */
async function pagesWhereMissing(
  deps: ComponentDeleteDeps,
  pages: PageReach | undefined
): Promise<{ pages?: PageReach }> {
  if (pages !== undefined) return { pages };
  if (deps.pageReach === undefined) return {};
  const reach = await deps.pageReach();
  return { pages: { count: reach.documents, complete: reach.complete } };
}

/**
 * Take a run at `deleting` back and close it: to `done` by compare-and-set,
 * and closed from there, so no request ever closes a run at `deleting` or
 * `deleted`. Lost to a second request that moved it, it is left.
 */
async function stepBack(
  deps: ComponentDeleteDeps,
  run: DeletionRun
): Promise<void> {
  if (await deps.runs.advance(run.id, "deleting", "done", null)) {
    await deps.runs.closeRun(run.id, ["done"]);
  }
}

/** Whether the run is at or past its delete. */
function afterTheDelete(run: DeletionRun): boolean {
  return run.phase === "deleting" || run.phase === "deleted";
}

/** Whether the caller started this run. */
function isMine(deps: ComponentDeleteDeps, run: DeletionRun): boolean {
  return run.startedBy === runStarterOf(deps.caller);
}

/** The run as an answer reports it. */
function runInfo(
  deps: ComponentDeleteDeps,
  run: DeletionRun | null
): ComponentDeleteResult["run"] {
  return run === null ? null : { yours: isMine(deps, run), step: run.phase };
}

/**
 * The refusal for a second person: a conflict whose one issue carries
 * {@link DELETE_BUSY_REASON} as its code, so a client can tell it from any
 * other conflict without reading the words.
 */
function someoneElse(deps: ComponentDeleteDeps): NextlyError {
  return new NextlyError({
    code: "CONFLICT",
    publicMessage: SOMEONE_ELSE_IS_DELETING,
    publicData: {
      errors: [
        {
          path: "component",
          code: DELETE_BUSY_REASON,
          message: SOMEONE_ELSE_IS_DELETING,
        },
      ],
    },
    logMessage: "Refused a component delete another person is running",
    logContext: {
      reason: "component-delete-busy",
      componentId: deps.componentId,
    },
  });
}

/** An answer of `status`, with its message. */
function answer(
  deps: ComponentDeleteDeps,
  status: ComponentDeleteResult["status"],
  rest: Omit<ComponentDeleteResult, "componentId" | "status">
): ComponentDeleteAnswer {
  return {
    message: MESSAGES[status],
    item: { componentId: deps.componentId, status, ...rest },
  };
}

/**
 * Refuse a component the caller may not read, or that does not exist: read
 * as them, so a hidden one answers as missing before anything is read past
 * their access.
 */
async function requireReadable(deps: ComponentDeleteDeps): Promise<void> {
  const found = await deps.nextly.find({
    collection: deps.components,
    where: { id: { equals: deps.componentId } },
    status: "all",
    limit: 1,
    depth: 0,
    ...deps.asPerson,
  });
  if (found.items.length === 0) throw NextlyError.notFound();
}

/** Whether the component still exists, read as the system. */
async function componentExists(deps: ComponentDeleteDeps): Promise<boolean> {
  const found = await deps.nextly.find({
    collection: deps.components,
    where: { id: { equals: deps.componentId } },
    status: "all",
    limit: 1,
    depth: 0,
    overrideAccess: true,
  });
  return found.items.length > 0;
}
