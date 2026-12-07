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

import { withdrawApprovalsUnderEarlierDefinitions } from "./approval-follows-content";
import { followWorkflowDefinitions } from "./definition-sweep";
import type { RegisteredWorkflow } from "./registry";

/** Follow the definitions `workflows` carry, then withdraw approvals given under earlier ones. */
export async function followRegisteredWorkflows(
  adapter: DrizzleAdapter,
  workflows: Iterable<RegisteredWorkflow>
): Promise<void> {
  const registered = [...workflows];
  await followWorkflowDefinitions(adapter, registered);
  await withdrawApprovalsUnderEarlierDefinitions(adapter, registered);
}
