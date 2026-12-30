/**
 * Running an AI task from a plugin's code, as somebody.
 *
 * A plugin whose work is made of AI runs (a job over many entries, a button's
 * route) starts each run as the person or the API key it is for: a route's
 * caller, or the starter a run kind's step is handed (`runAs`). Core judges
 * them as it judges any caller of `nextly.ai.run`, with the same functions:
 * their permissions, the target's rules, and whether they still stand, asked
 * again before each read and each model call.
 *
 * Nothing here runs as trusted code. A call names its caller, and one that
 * names nobody is refused, so a plugin that forgets who a run is for sends
 * nothing to a model.
 *
 * @module plugins/ai-tasks/run-as
 */
import { scopeKeyId } from "../../auth/authenticated-scope";
import {
  createAINamespace,
  type AICallerArgs,
} from "../../direct-api/namespaces/ai";
import type {
  AIAgent,
  AIModelRole,
  AIProviderTaskDeclaration,
  AIRunTarget,
  AITaskStatus,
} from "../../domains/ai/ai-contract";
import type { AIRunOutput, AITaskName } from "../../domains/ai/ai-service";
import type { PluginRouteIdentity } from "../routes/route-types";

import { registeredAITask } from "./registry";

/** @experimental A registered AI task, as a plugin that runs it is told of it. */
export interface AITaskDescribed {
  /** The plugin that registered the task; with `name`, its identity. */
  readonly owner: string;
  readonly name: string;
  /** The task's title, as a person reads it. */
  readonly title: string;
  /** The model role it asks for. */
  readonly role: AIModelRole;
  /** What the package that provides AI is told of it, deep-frozen. */
  readonly declaration: AIProviderTaskDeclaration;
}

/** @experimental What a plugin asks of one AI run. */
export interface AITaskRunAsked {
  readonly task: AITaskName;
  readonly input: unknown;
  readonly target?: AIRunTarget;
  /**
   * The bulk job the run is part of, by its id: 1 to 64 letters, digits,
   * underscores or hyphens. Recorded with the run, and no authority.
   */
  readonly jobId?: string;
  /** That it was asked for on the command line: attribution alone, kept as a run's `startedBy` is. */
  readonly startedBy?: "cli";
  /** The agent acting for the caller, recorded with the run; the checks stay the caller's. */
  readonly agent?: AIAgent | null;
  /** Ask only whether a saved answer exists: calls no model and records nothing. */
  readonly probe?: boolean;
  /** The most the run may take, in milliseconds. */
  readonly deadlineMs?: number;
}

/** The Direct API's own AI calls, over no instance's defaults: a call here is who it names. */
const calls = () => createAINamespace({ defaultConfig: {} });

/** `caller` as an AI call names who it is made as, with the key their scope was made from. */
function asCaller({
  user,
  authenticatedScope,
}: PluginRouteIdentity): AICallerArgs {
  if (authenticatedScope === undefined) return { user };
  const apiKeyId = scopeKeyId(authenticatedScope);
  return {
    user,
    actor: authenticatedScope,
    ...(apiKeyId === undefined ? {} : { apiKeyId }),
  };
}

/**
 * @experimental The AI task `name` names, or undefined where this start
 * registered none by it. It says what the task is, not who may run it.
 */
export function describeAITask(name: AITaskName): AITaskDescribed | undefined {
  const task = registeredAITask(name.owner, name.name);
  if (task === undefined) return undefined;
  return {
    owner: task.owner,
    name: task.name,
    title: task.title,
    role: task.role,
    declaration: task.providerDeclaration,
  };
}

/**
 * @experimental Whether `caller` may run the task `name` on `target`, and what
 * they lack where they may not: a permission of theirs on the collection, or a
 * model for the task's role. Undefined where there is no task by that name.
 * It says nothing of one entry, which its own run is judged on.
 */
export async function aiTaskStatusAs(
  caller: PluginRouteIdentity,
  name: AITaskName,
  target: Pick<AIRunTarget, "collection">
): Promise<AITaskStatus | undefined> {
  const tasks = await calls().tasks({ ...asCaller(caller), target });
  return tasks.find(
    task => task.owner === name.owner && task.name === name.name
  );
}

/**
 * @experimental Run an AI task as `caller`: a route's
 * `await ctx.caller.identity()`, or the `runAs` a run kind's step is handed.
 * Refused as `nextly.ai.run` refuses them, and for an API key's scope that was
 * built, narrowed or copied by hand, which names no key to ask about again.
 */
export function runAITaskAs(
  caller: PluginRouteIdentity,
  asked: AITaskRunAsked
): Promise<AIRunOutput> {
  const { task, input, target, jobId, startedBy, agent } = asked;
  const { probe, deadlineMs } = asked;
  // Each part by its name, never the object as given: whatever else it holds,
  // an `overrideAccess` among it, asks for nothing.
  return calls().run({
    ...asCaller(caller),
    task,
    input,
    ...(target === undefined ? {} : { target }),
    ...(probe === undefined ? {} : { probe }),
    ...(deadlineMs === undefined ? {} : { deadlineMs }),
    ...(agent === undefined ? {} : { agent }),
    ...(jobId === undefined
      ? { startedBy }
      : { startedBy: "bulk" as const, jobId }),
  });
}

/**
 * @experimental Refuse `caller` unless they may start, cancel and resume bulk
 * AI jobs: "Use AI" and "Run bulk AI jobs", both their own, and for an API key
 * both the key's.
 */
export function checkBulkAIJobAs(caller: PluginRouteIdentity): Promise<void> {
  return calls().checkBulkJob(asCaller(caller));
}
