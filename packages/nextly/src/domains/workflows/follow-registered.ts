/**
 * Bring review state into line with the workflows just registered: one pass, in one order, for
 * every road that registers them (a start, `nextly migrate`, a Schema Builder save).
 *
 * 1. Review state recorded under an earlier configuration follows the definitions: a detached
 *    collection's or Single's is removed, and renamed or mapped stages are followed
 *    (`followWorkflowDefinitions`).
 * 2. Then approvals given under an earlier definition are withdrawn, unless the definition keeps
 *    them (`withdrawApprovalsUnderEarlierDefinitions`), so a part a rename kept is judged under
 *    the definition it now carries, and a change of workflow never leaves an approval that a
 *    change back would make current again.
 *
 * @module domains/workflows/follow-registered
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { NextlyError } from "../../errors";

import { withdrawApprovalsUnderEarlierDefinitions } from "./approval-follows-content";
import { followedMovesOf, followWorkflowDefinitions } from "./definition-sweep";
import type { RegisteredWorkflow, WorkflowJudgement } from "./registry";
import type { FollowTransaction } from "./review-state-repository";

/**
 * Follow the definitions `workflows` carry, then withdraw approvals given under earlier ones.
 *
 * `overtaken`, where given, says whether a newer judgement is in force by now. Each transaction asks
 * it right before it commits. The first one told so is rolled back, and no other is made after it.
 * Asked there, once is enough: while no newer judgement was in force no review state was written
 * under one, so nothing the transaction read or changed was; and a step taken under one that comes
 * in after the question waits for the rows the transaction holds until it has ended.
 *
 * Inside a transaction the flow already holds open, on a database that cannot undo a part of one
 * alone, a rollback would undo all of it. There each is asked before it starts, and none is rolled
 * back.
 *
 * Answers false where it was overtaken, by its end included: what it committed may then have been
 * out of the newer follow's sight, so the caller follows again with the judgement in force.
 */
export async function followRegisteredWorkflows(
  adapter: DrizzleAdapter,
  workflows: Iterable<RegisteredWorkflow>,
  overtaken: () => boolean = () => false
): Promise<boolean> {
  const registered = [...workflows];
  // Whether the error caught below is this follow's own stop, which reaches no caller.
  let stopped = false;
  const stopWhereOvertaken = () => {
    stopped = overtaken();
    if (stopped) {
      throw NextlyError.internal({
        logContext: { reason: "newer-workflow-judgement-in-force" },
      });
    }
  };
  const undoneAlone =
    adapter.getCapabilities().supportsSavepoints ||
    !adapter.transactionOpenInFlow();
  const inTransaction: FollowTransaction = async work => {
    if (!undoneAlone) stopWhereOvertaken();
    return adapter.transaction(async tx => {
      const done = await work(tx);
      if (undoneAlone) stopWhereOvertaken();
      return done;
    });
  };
  try {
    await followWorkflowDefinitions(adapter, registered, inTransaction);
    await withdrawApprovalsUnderEarlierDefinitions(
      adapter,
      registered,
      inTransaction
    );
  } catch (error) {
    if (stopped || overtaken()) return false;
    throw error;
  }
  return !overtaken();
}

/**
 * Whether two registries give the reconciliation above nothing different to do: the same
 * workflows, each by the same definition (its hash) and the same stage renames and moves
 * (`followedMovesOf`, which the hash leaves out), attached to the same collections and Singles.
 */
export function registriesAlike(
  a: ReadonlyMap<string, RegisteredWorkflow>,
  b: ReadonlyMap<string, RegisteredWorkflow>
): boolean {
  if (a.size !== b.size) return false;
  const sameSet = (x: readonly string[], y: readonly string[]) =>
    x.length === y.length && x.every(each => y.includes(each));
  return [...a].every(([slug, entry]) => {
    const other = b.get(slug);
    return (
      other !== undefined &&
      other.definitionHash === entry.definitionHash &&
      followedMovesOf(other) === followedMovesOf(entry) &&
      sameSet(entry.collections, other.collections) &&
      sameSet(entry.singles, other.singles)
    );
  });
}

/**
 * Each collection and Single `next` attaches to a workflow it was not attached to in `previous`, or
 * to one whose definition changed: those whose step permissions may not be there yet.
 */
export function reattachedEntities(
  previous: Pick<WorkflowJudgement, "registered">,
  next: Pick<WorkflowJudgement, "registered">
): Array<{ kind: "collection" | "single"; slug: string }> {
  const attached = ({ registered }: Pick<WorkflowJudgement, "registered">) =>
    [...registered.values()].flatMap(entry => [
      ...entry.collections.map(slug => ({
        kind: "collection" as const,
        slug,
        hash: entry.definitionHash,
      })),
      ...entry.singles.map(slug => ({
        kind: "single" as const,
        slug,
        hash: entry.definitionHash,
      })),
    ]);
  const before = new Map(
    attached(previous).map(each => [`${each.kind}:${each.slug}`, each.hash])
  );
  return attached(next)
    .filter(each => before.get(`${each.kind}:${each.slug}`) !== each.hash)
    .map(({ kind, slug }) => ({ kind, slug }));
}
