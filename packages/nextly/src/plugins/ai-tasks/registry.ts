/**
 * The AI tasks this process knows: read at each start from the plugins that
 * start, checked, and recorded for the AI contract and the run pipeline.
 *
 * Rebuilt by every start from the plugins that start, so a plugin turned off
 * (`enabled: false`) or removed from the configuration takes its tasks with it
 * at the next start, and a run naming one is refused as an unknown task.
 * Whether an AI package is configured, or AI is turned off, changes nothing
 * here: the tasks stay registered, and the contract answers for them.
 *
 * @module plugins/ai-tasks/registry
 * @experimental
 */
import { AI_MODEL_ROLES, type AITaskRef } from "../../domains/ai/ai-contract";
import { recordAITasks } from "../../domains/ai/ai-task-list";
import type { PluginDefinition } from "../plugin-context";
import { resolutionError } from "../resolution-error";

import type { AITaskContext, AITaskDeclaration } from "./types";

/** One registered task: its owner, and the declaration as its owner wrote it. */
export interface RegisteredAITask extends AITaskDeclaration {
  /** The declaring plugin's name: with `name`, the task's identity. */
  readonly owner: string;
}

const globalForAITaskRegistry = globalThis as unknown as {
  __nextly_aiTaskRegistry?: ReadonlyMap<string, RegisteredAITask>;
};

/** The registry's key for an owner-qualified name. */
const qualified = (owner: string, name: string): string =>
  `${owner}\u0000${name}`;

const KNOWN_ROLES: ReadonlySet<string> = new Set(AI_MODEL_ROLES);

/** True for a value that can check a model's answer (a zod schema). */
function isShape(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { safeParse?: unknown }).safeParse === "function"
  );
}

/**
 * Refuse a task a run could never complete: one with no output shape has
 * nothing to check an answer against, and one with no known role has no
 * model the site could map it to.
 */
function checkedTask(owner: string, task: AITaskDeclaration): void {
  const named = { plugin: owner, task: task.name };
  if (!isShape(task.output)) {
    throw resolutionError(
      "ai-task-no-output",
      `Plugin "${owner}" declares the AI task "${task.name}" with no output shape.`,
      named
    );
  }
  if (typeof task.role !== "string" || !KNOWN_ROLES.has(task.role)) {
    throw resolutionError(
      "ai-task-no-role",
      `Plugin "${owner}" declares the AI task "${task.name}" with no model role (one of ${AI_MODEL_ROLES.join(", ")}).`,
      named
    );
  }
}

/**
 * Every AI task the started plugins declare, in plugin order, each with its
 * owner. A turned-off plugin's tasks are not read.
 *
 * @throws NextlyError (`PLUGIN_RESOLUTION_ERROR`) for one owner's two tasks of
 *   the same name, a task with no output shape, or one with no known role,
 *   naming the task and its owner.
 */
export function collectAITasks(
  plugins: readonly PluginDefinition[]
): RegisteredAITask[] {
  const found: RegisteredAITask[] = [];
  const taken = new Set<string>();
  for (const plugin of plugins) {
    if (plugin.enabled === false) continue;
    for (const task of plugin.contributes?.aiTasks ?? []) {
      const key = qualified(plugin.name, task.name);
      if (taken.has(key)) {
        throw resolutionError(
          "ai-task-name-taken",
          `Plugin "${plugin.name}" declares the AI task "${task.name}" twice.`,
          { plugin: plugin.name, task: task.name }
        );
      }
      checkedTask(plugin.name, task);
      taken.add(key);
      found.push({ ...task, owner: plugin.name });
    }
  }
  return found;
}

/** What the AI contract knows of a task, derived from its declaration. */
function refOf(task: RegisteredAITask): AITaskRef {
  return {
    owner: task.owner,
    name: task.name,
    role: task.role,
    // A suggestion or a draft is about the target, so running the task needs
    // the right to edit it; a result for the caller only changes nothing.
    writesToTarget: task.resultGoesTo !== "caller",
  };
}

/**
 * Record this start's tasks, replacing the last start's: the registry the run
 * pipeline looks tasks up in, and the list the AI contract reports, derived
 * from it.
 *
 * @throws NextlyError as {@link collectAITasks} does; nothing is recorded then.
 */
export function recordStartedAITasks(
  started: readonly PluginDefinition[]
): void {
  const tasks = collectAITasks(started);
  globalForAITaskRegistry.__nextly_aiTaskRegistry = new Map(
    tasks.map(task => [qualified(task.owner, task.name), task])
  );
  recordAITasks(tasks.map(refOf));
}

/** The task `owner` registered as `name` at this start, or undefined. */
export function registeredAITask(
  owner: string,
  name: string
): RegisteredAITask | undefined {
  return globalForAITaskRegistry.__nextly_aiTaskRegistry?.get(
    qualified(owner, name)
  );
}

/** Forget the recorded tasks, for a process whose start has been undone. */
export function forgetAITaskRegistry(): void {
  globalForAITaskRegistry.__nextly_aiTaskRegistry = undefined;
  recordAITasks([]);
}

/**
 * The context a task's `toResult` is handed: the content API it is given,
 * frozen, and nothing else, so a task cannot reach a model, a key or the
 * network through it, nor add to it.
 */
export function createAITaskContext(sources: {
  content: AITaskContext["content"];
}): AITaskContext {
  return Object.freeze({ content: sources.content });
}
