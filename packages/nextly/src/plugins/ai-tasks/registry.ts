/**
 * The AI tasks this process knows: read at each start from the plugins that
 * start, checked, and recorded for the AI contract and the run pipeline.
 *
 * Rebuilt by every start from the plugins that start, so a plugin turned off
 * (`enabled: false`) or removed from the configuration takes its tasks with it
 * at the next start, and a run naming one is refused as an unknown task. In
 * development a configuration reload turns a plugin off without a restart:
 * its tasks are then kept but neither listed nor run (`keepAITasksOf`), as
 * its hooks are suspended.
 * Whether an AI package is configured, or AI is turned off, changes nothing
 * here: the tasks stay registered, and the contract answers for them.
 *
 * @module plugins/ai-tasks/registry
 * @experimental
 */
import { z } from "zod";

import type { AuthenticatedScope } from "../../auth/authenticated-scope";
import {
  AI_MODEL_ROLES,
  type AIProviderTaskDeclaration,
  type AITaskJsonSchema,
  type AITaskRef,
} from "../../domains/ai/ai-contract";
import { recordAITasks } from "../../domains/ai/ai-task-list";
import { detachedSnapshot } from "../../domains/widgets/detached-snapshot";
import { NextlyError } from "../../errors/nextly-error";
import type { PluginDefinition } from "../plugin-context";
import { resolutionError } from "../resolution-error";
import type { PluginCollectionService } from "../service-opts";

import type {
  AITaskContentReader,
  AITaskContext,
  AITaskDeclaration,
  AITaskPerson,
  AITaskResultTarget,
} from "./types";

/** One registered task: its owner, and the declaration as its owner wrote it. */
export interface RegisteredAITask extends AITaskDeclaration {
  /** The declaring plugin's name: with `name`, the task's identity. */
  readonly owner: string;
  /**
   * What the provider is told of the task: described once, when the start
   * checks it, deep-frozen, and handed to every run of it as it is.
   */
  readonly providerDeclaration: AIProviderTaskDeclaration;
}

/**
 * The parts of a registered task a run reads: the shapes core checks the run
 * against, and what the provider is told of the task.
 */
export type AITaskRunDeclaration = Pick<
  RegisteredAITask,
  "input" | "output" | "providerDeclaration"
>;

const globalForAITaskRegistry = globalThis as unknown as {
  __nextly_aiTaskRegistry?: ReadonlyMap<string, RegisteredAITask>;
  /** Owners a configuration reload turned off: their tasks are kept, not run. */
  __nextly_aiTaskSuspendedOwners?: ReadonlySet<string>;
};

/** The recorded tasks whose plugin is still running. */
function runningTasks(): RegisteredAITask[] {
  const suspended =
    globalForAITaskRegistry.__nextly_aiTaskSuspendedOwners ?? new Set();
  return [
    ...(globalForAITaskRegistry.__nextly_aiTaskRegistry?.values() ?? []),
  ].filter(task => !suspended.has(task.owner));
}

/** Tell the AI contract which tasks it may list and run: the running ones. */
function publishRunningTasks(): void {
  recordAITasks(runningTasks().map(refOf));
}

/** The registry's key for an owner-qualified name. */
const qualified = (owner: string, name: string): string =>
  `${owner}\u0000${name}`;

const KNOWN_ROLES: ReadonlySet<string> = new Set(AI_MODEL_ROLES);

/**
 * Every place a task's result may go, keyed so the compiler holds it to the
 * declared union: a target added there and not here fails to compile.
 */
const RESULT_TARGETS = {
  suggestion: true,
  draft: true,
  caller: true,
} satisfies Record<AITaskResultTarget, true>;

/** True for a value that can check a model's answer (a zod schema). */
function isShape(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { safeParse?: unknown }).safeParse === "function"
  );
}

/**
 * Refuse a task a run could never complete: one with no input shape has
 * nothing to check a caller's input against, one with no output shape has
 * nothing to check an answer against, and one with no known role has no
 * model the site could map it to.
 */
function checkedTask(owner: string, task: AITaskDeclaration): void {
  const named = { plugin: owner, task: task.name };
  if (!isShape(task.input)) {
    throw resolutionError(
      "ai-task-no-input",
      `Plugin "${owner}" declares the AI task "${task.name}" with no input shape.`,
      named
    );
  }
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
  checkedForProvider(owner, task);
}

/**
 * The rest of what a provider is told of a task, held to its type: a
 * plain-JavaScript plugin's slip is a start refusal naming the task, not a
 * run that fails later or a model told something malformed.
 */
function checkedForProvider(owner: string, task: AITaskDeclaration): void {
  const named = { plugin: owner, task: task.name };
  if (!Number.isInteger(task.version) || task.version < 1) {
    throw resolutionError(
      "ai-task-bad-version",
      `Plugin "${owner}" declares the AI task "${task.name}" with a version that isn't a whole number of 1 or more.`,
      named
    );
  }
  if (
    typeof task.instructions !== "string" ||
    task.instructions.trim() === ""
  ) {
    throw resolutionError(
      "ai-task-no-instructions",
      `Plugin "${owner}" declares the AI task "${task.name}" with no instructions.`,
      named
    );
  }
  const reads: unknown = task.reads;
  if (
    reads !== undefined &&
    !(Array.isArray(reads) && reads.every(field => typeof field === "string"))
  ) {
    throw resolutionError(
      "ai-task-bad-reads",
      `Plugin "${owner}" declares the AI task "${task.name}" with reads that aren't a list of field names.`,
      named
    );
  }
  if (!Object.hasOwn(RESULT_TARGETS, task.resultGoesTo)) {
    throw resolutionError(
      "ai-task-bad-result-target",
      `Plugin "${owner}" declares the AI task "${task.name}" with a result that goes nowhere a task's may (one of ${Object.keys(RESULT_TARGETS).join(", ")}).`,
      named
    );
  }
}

/**
 * What the provider is told of a checked task, described once at the start:
 * a deep-frozen copy, so a provider that writes to it is refused and nothing
 * in it is the plugin's own object.
 *
 * The shapes go as JSON Schema rather than as the zod schemas themselves. A
 * zod schema defines its own methods on first use, so freezing one breaks
 * its parsing, and an unfrozen one handed over would let a provider change
 * the shape core checks every later run with. The input is described as it
 * is after parsing, which is what the provider is handed; the output as the
 * model must write it, before the shape's own transforms. A part JSON Schema
 * cannot express (a date, a transform's result) is left open, since core
 * still parses with the real shape. Describing runs plugin code and can
 * fail (a lazy part that rebuilds itself, two parts sharing an id, a schema
 * from another zod), so it happens here, where a failure stops the start
 * naming the task, rather than on every run.
 *
 * @throws NextlyError (`PLUGIN_RESOLUTION_ERROR`) for a shape that cannot be
 *   described, naming the plugin, the task and the shape.
 */
function describedTask(
  owner: string,
  task: AITaskDeclaration
): AIProviderTaskDeclaration {
  const undescribable = (shape: "input" | "output", cause: unknown): never => {
    throw resolutionError(
      "ai-task-shape-undescribable",
      `Plugin "${owner}" declares the AI task "${task.name}" with an ${shape} shape that can't be described as JSON Schema: ${cause instanceof Error ? cause.message : String(cause)}`,
      { plugin: owner, task: task.name, shape }
    );
  };
  const describe = (
    shape: "input" | "output",
    io: "input" | "output"
  ): AITaskJsonSchema => {
    try {
      return z.toJSONSchema(task[shape], { io, unrepresentable: "any" });
    } catch (error) {
      return undescribable(shape, error);
    }
  };
  const input = describe("input", "output");
  const output = describe("output", "input");
  return detachedSnapshot<AIProviderTaskDeclaration>(
    {
      version: task.version,
      instructions: task.instructions,
      input,
      output,
      reads: [...(task.reads ?? [])],
      resultGoesTo: task.resultGoesTo,
      cacheable: task.cacheable === true,
      abilities: {
        structuredOutput: task.abilities?.structuredOutput === true,
        imageInput: task.abilities?.imageInput === true,
      },
    },
    // A JSON Schema is plain data, so this copy cannot fail; were it to, the
    // task is refused the same way.
    () => undescribable("input", "the description could not be copied")
  );
}

/**
 * Every AI task the started plugins declare, in plugin order, each with its
 * owner. A turned-off plugin's tasks are not read.
 *
 * @throws NextlyError (`PLUGIN_RESOLUTION_ERROR`) for a task with no name,
 *   one owner's two tasks of the same name, a task with no input or output
 *   shape, one with no known role, a version, instructions, reads or result
 *   target that isn't what its type says, or a shape that can't be described
 *   to a provider, naming the task and its owner.
 */
export function collectAITasks(
  plugins: readonly PluginDefinition[]
): RegisteredAITask[] {
  const found: RegisteredAITask[] = [];
  const taken = new Set<string>();
  for (const plugin of plugins) {
    if (plugin.enabled === false) continue;
    for (const task of plugin.contributes?.aiTasks ?? []) {
      // A task is known by its name, so one with none (a plain-JavaScript
      // plugin, past the type) is refused before a key is made from it.
      if (typeof task.name !== "string" || task.name.trim() === "") {
        throw resolutionError(
          "ai-task-no-name",
          `Plugin "${plugin.name}" declares an AI task with no name.`,
          { plugin: plugin.name }
        );
      }
      const key = qualified(plugin.name, task.name);
      if (taken.has(key)) {
        throw resolutionError(
          "ai-task-name-taken",
          `Plugin "${plugin.name}" declares the AI task "${task.name}" twice.`,
          { plugin: plugin.name, task: task.name }
        );
      }
      checkedTask(plugin.name, task);
      const providerDeclaration = describedTask(plugin.name, task);
      taken.add(key);
      found.push({ ...task, owner: plugin.name, providerDeclaration });
    }
  }
  return found;
}

/** What the AI contract knows of a task, derived from its declaration. */
function refOf(task: RegisteredAITask): AITaskRef {
  // Frozen: the ref is handed on (to a provider, to a status reader), and a
  // change made there must not reach the list later runs are judged by.
  return Object.freeze({
    owner: task.owner,
    name: task.name,
    role: task.role,
    // A suggestion or a draft is about the target, so running the task needs
    // the right to edit it; a result for the caller only changes nothing.
    writesToTarget: task.resultGoesTo !== "caller",
  });
}

/**
 * Record this start's tasks, replacing the last start's: the registry the run
 * pipeline looks tasks up in, and the list the AI contract reports, derived
 * from it.
 *
 * `checked` is what {@link collectAITasks} returned before any database work,
 * and only the tasks of the plugins in `started` are recorded. The plugins'
 * declarations are not read again: a plugin's `init` runs in between, and a
 * task it broke or added there would otherwise stop a start whose database
 * work was done, or be recorded without having been checked.
 */
export function recordStartedAITasks(
  checked: readonly RegisteredAITask[],
  started: readonly string[]
): void {
  const ran = new Set(started);
  const tasks = checked.filter(task => ran.has(task.owner));
  globalForAITaskRegistry.__nextly_aiTaskRegistry = new Map(
    tasks.map(task => [qualified(task.owner, task.name), task])
  );
  globalForAITaskRegistry.__nextly_aiTaskSuspendedOwners = new Set();
  publishRunningTasks();
}

/**
 * Keep running only the tasks of the plugins in `running`, for a
 * configuration reload in development, which turns a plugin off (or back on)
 * without a restart. A turned-off plugin's tasks are kept but not listed or
 * run, so turning it on again in the same session brings them back, as its
 * hooks come back. Nothing is added: a plugin that did not start declares no
 * task here, since `init` does not re-run on a reload.
 */
export function keepAITasksOf(running: ReadonlySet<string>): void {
  const owners = new Set(
    [...(globalForAITaskRegistry.__nextly_aiTaskRegistry?.values() ?? [])].map(
      task => task.owner
    )
  );
  globalForAITaskRegistry.__nextly_aiTaskSuspendedOwners = new Set(
    [...owners].filter(owner => !running.has(owner))
  );
  publishRunningTasks();
}

/** The task `owner` registered as `name` at this start, or undefined. */
export function registeredAITask(
  owner: string,
  name: string
): RegisteredAITask | undefined {
  if (globalForAITaskRegistry.__nextly_aiTaskSuspendedOwners?.has(owner)) {
    return undefined;
  }
  return globalForAITaskRegistry.__nextly_aiTaskRegistry?.get(
    qualified(owner, name)
  );
}

/** Forget the recorded tasks, for a process whose start has been undone. */
export function forgetAITaskRegistry(): void {
  globalForAITaskRegistry.__nextly_aiTaskRegistry = undefined;
  globalForAITaskRegistry.__nextly_aiTaskSuspendedOwners = undefined;
  recordAITasks([]);
}

/**
 * The context a task's `toResult` is handed: reads of content made as
 * `person`, and nothing else, frozen so a task can neither add to it nor
 * reach the service behind it. Every read passes the person and asks to be
 * judged as them; whatever else a task passes is not read.
 *
 * `scope` is the run's caller's own scope when it arrived on an API key, and
 * `null` for a session. Required, not optional: `person` names a key's OWNER,
 * so a read without the key's scope would be judged on the owner's roles
 * wherever no request carries the scope (a Direct API run, a job), and a key
 * narrower than its owner would read what it may not.
 *
 * @throws NextlyError (`AUTH_REQUIRED`) with no person: a read with no person
 *   would run as the system.
 * @throws NextlyError (`INTERNAL_ERROR`) when the scope isn't stated.
 */
export function createAITaskContext(sources: {
  content: PluginCollectionService;
  person: AITaskPerson;
  scope: AuthenticatedScope | null;
}): AITaskContext {
  const { content, person, scope } = sources;
  if (person?.id === undefined || person.id === null || person.id === "") {
    throw NextlyError.authRequired({
      logContext: { reason: "ai-task-context-without-person" },
    });
  }
  // Fail closed for a caller (plain JavaScript, past the type) that leaves
  // the scope out: guessing a session would widen a key to its owner.
  if (scope === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "ai-task-context-without-scope" },
    });
  }
  const asPerson =
    scope === null
      ? ({ as: "user", user: person } as const)
      : ({ as: "user", user: person, authenticatedScope: scope } as const);
  const reader: AITaskContentReader = Object.freeze({
    listEntries: (collection: string, options?: AITaskListOptions) =>
      content.listEntries(collection, options, asPerson),
    findEntryById: (collection: string, id: string) =>
      content.findEntryById(collection, id, asPerson),
    count: (collection: string, options?: AITaskCountOptions) =>
      content.count(collection, options, asPerson),
  });
  return Object.freeze({ content: reader });
}

type AITaskListOptions = Parameters<AITaskContentReader["listEntries"]>[1];
type AITaskCountOptions = Parameters<AITaskContentReader["count"]>[1];
