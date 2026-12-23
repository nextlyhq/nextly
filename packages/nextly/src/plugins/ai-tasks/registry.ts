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

import { runWithAccessMemo } from "../../auth/access/request-memo";
import type { AuthenticatedScope } from "../../auth/authenticated-scope";
import { runDetachedFromRequest } from "../../auth/caller-scope";
import { createErrorFromSingleResult } from "../../direct-api/namespaces/helpers";
import {
  AI_MODEL_ROLES,
  type AIProviderTaskDeclaration,
  type AITaskJsonSchema,
  type AITaskRef,
} from "../../domains/ai/ai-contract";
import { recordAITasks } from "../../domains/ai/ai-task-list";
import { withCurrentLanguages } from "../../domains/i18n/configured-locales";
import type { SingleEntryService } from "../../domains/singles/services/single-entry-service";
import type { SingleDocument } from "../../domains/singles/types";
import { detachedSnapshot } from "../../domains/widgets/detached-snapshot";
import { NextlyError } from "../../errors/nextly-error";
import type { PluginDefinition } from "../plugin-context";
import { resolutionError } from "../resolution-error";
import {
  runAsCalled,
  type PluginCollectionService,
  type ServiceOpts,
} from "../service-opts";

import type {
  AITaskClaims,
  AITaskContentReader,
  AITaskContext,
  AITaskReadOptions,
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
    // Named as declared, so the owner sees which target was refused: an AI
    // result is only ever a suggestion, a draft or an answer to its caller,
    // never a publish, unpublish, delete, email or settings change.
    const declared = declaredTarget(task.resultGoesTo);
    throw resolutionError(
      "ai-task-bad-result-target",
      `Plugin "${owner}" declares the AI task "${task.name}" with a result that goes to ${declared}, which no task's may: one of ${Object.keys(RESULT_TARGETS).join(", ")}.`,
      { ...named, resultGoesTo: declared }
    );
  }
}

/** The longest declared result target a refusal quotes whole. */
const DECLARED_TARGET_MAX = 64;

/**
 * A declared result target as a refusal names it: a string quoted (cut to
 * {@link DECLARED_TARGET_MAX} characters, so a plugin's slip can't fill the
 * log), anything else by its type, since a plain-JavaScript plugin can pass
 * any value.
 */
function declaredTarget(value: unknown): string {
  if (typeof value !== "string") return `a ${typeof value}`;
  return JSON.stringify(value.slice(0, DECLARED_TARGET_MAX));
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
 * The most characters an AI task's name may have. The AI usage ledger keeps
 * each run's task name in a column of 100 characters, which MySQL enforces:
 * a longer name couldn't be written, and its runs would go uncounted.
 * Counted in code points, as MySQL and PostgreSQL count a column's
 * characters, so a name of 100 emoji fits though JavaScript's `length`
 * reads 200.
 */
const AI_TASK_NAME_MAX = 100;

/**
 * Refuses a task whose name can't be its identity: none (a plain-JavaScript
 * plugin, past the type), before a key is made from it, or one longer than
 * {@link AI_TASK_NAME_MAX}. A name past the limit is refused, never
 * shortened: shortened, two tasks could become one, and the plugin would run
 * under a name it never declared.
 */
function checkedName(owner: string, task: AITaskDeclaration): void {
  if (typeof task.name !== "string" || task.name.trim() === "") {
    throw resolutionError(
      "ai-task-no-name",
      `Plugin "${owner}" declares an AI task with no name.`,
      { plugin: owner }
    );
  }
  const length = [...task.name].length;
  if (length > AI_TASK_NAME_MAX) {
    throw resolutionError(
      "ai-task-name-too-long",
      `Plugin "${owner}" declares the AI task "${task.name}" with a name of ${length} characters; an AI task's name may have at most ${AI_TASK_NAME_MAX}.`,
      { plugin: owner, task: task.name, limit: AI_TASK_NAME_MAX }
    );
  }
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
      checkedName(plugin.name, task);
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
 * Where a run's reads of a Single go: the Singles service, resolved on the
 * first Single read, as the plugin services resolve it.
 */
export type AITaskSinglesSource = () => Pick<SingleEntryService, "get">;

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
 * `claims` are the verified claims the caller's token carried, and `null`
 * for a caller whose token carried none. Required for the same reason: a
 * rule may decide on a claim (`user.plan !== "suspended"`), and a context
 * built without the caller's would be judged as a caller with none, which
 * such a rule admits. They travel on the person, as the plugin services
 * read them (`callerFor`), with the person's identity winning over a claim
 * of the same name, as `buildUserContext` orders them for a REST read.
 *
 * `singles` is where a Single read goes. Optional, so a context that reads
 * no Single needs none; without it a Single read is refused.
 *
 * `recheckCaller` asks again whether the caller the person, scope and claims
 * were captured from still stands (their key not revoked, expired or changed,
 * their account active), and rejects when they don't. Asked before every
 * read, after the read's options are copied and before anything is read, so
 * a caller who stopped standing mid-run reads nothing more with what was
 * captured. Required: a context that can't ask would read on authority that
 * may already be gone.
 *
 * `locale`, where given, is the language every read is made in: the run's
 * target's, which core has already checked the site configures. Absent, each
 * read is made in the site's default language.
 *
 * @throws NextlyError (`AUTH_REQUIRED`) with no person: a read with no person
 *   would run as the system.
 * @throws NextlyError (`INTERNAL_ERROR`) when the scope, the claims or the
 *   recheck aren't stated.
 */
export function createAITaskContext(sources: {
  content: PluginCollectionService;
  singles?: AITaskSinglesSource;
  person: AITaskPerson;
  scope: AuthenticatedScope | null;
  claims: AITaskClaims;
  recheckCaller: () => Promise<void>;
  locale?: string;
}): AITaskContext {
  const { content, singles, person, scope, claims, recheckCaller } = sources;
  if (person?.id === undefined || person.id === null || person.id === "") {
    throw NextlyError.authRequired({
      logContext: { reason: "ai-task-context-without-person" },
    });
  }
  // Fail closed for a caller (plain JavaScript, past the type) that leaves
  // the recheck out: reading without it would carry the captured authority
  // past a revocation or a deactivation.
  if (typeof recheckCaller !== "function") {
    throw NextlyError.internal({
      logContext: { reason: "ai-task-context-without-recheck" },
    });
  }
  // Fail closed for a caller (plain JavaScript, past the type) that leaves
  // the scope out: guessing a session would widen a key to its owner.
  if (scope === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "ai-task-context-without-scope" },
    });
  }
  // The same for the claims: guessing none would let a rule that admits a
  // caller without a claim admit one whose token carried it.
  if (claims === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "ai-task-context-without-claims" },
    });
  }
  const asPerson = aiCallerOpts(
    aiCallerUser(person, claims),
    scope,
    sources.locale
  );
  // Each read on its own, outside the request it may be made inside: the
  // plugin services fall back to a key scope the request pinned when a call
  // names none, so a session's read would be judged by that key's grants.
  // The key's own scope, where the caller has one, is named on the read.
  // Only the read: the code that follows it runs in the request as it was.
  // The task's options are copied first, while still in the request, so no
  // getter or proxy of the task's runs in the read's frame.
  // The caller is asked again before each read, after the options are
  // copied: a refusal reads nothing.
  const reader: AITaskContentReader = Object.freeze({
    listEntries: async (collection: string, options?: AITaskListOptions) => {
      const copied = copiedOptions(options);
      await recheckCaller();
      return runDetachedFromRequest(() =>
        content.listEntries(collection, copied, asPerson)
      );
    },
    findEntryById: async (
      collection: string,
      id: string,
      options?: { withWorkingDraft?: boolean }
    ) => {
      // The editor's view only where asked, and nothing else of the options.
      const editorView = options?.withWorkingDraft === true;
      await recheckCaller();
      return runDetachedFromRequest(() =>
        content.findEntryById(
          collection,
          id,
          editorView ? { ...asPerson, withWorkingDraft: true } : asPerson
        )
      );
    },
    count: async (collection: string, options?: AITaskCountOptions) => {
      const copied = copiedOptions(options);
      await recheckCaller();
      return runDetachedFromRequest(() =>
        content.count(collection, copied, asPerson)
      );
    },
    findSingle: async (slug: string, options?: AITaskReadOptions) => {
      const depth = depthOf(options);
      await recheckCaller();
      return runDetachedFromRequest(() =>
        readSingleAs(singles, slug, depth, asPerson)
      );
    },
  });
  return Object.freeze({ content: reader });
}

/**
 * The person a run's reads and writes are judged as: their claims first and
 * their identity over them, so a claim named `id` or `email` can't change who
 * a call is judged as, as `buildUserContext` orders them for a REST read.
 */
export function aiCallerUser(
  person: AITaskPerson,
  claims: AITaskClaims
): AITaskPerson {
  return claims === null ? person : { ...claims, ...person };
}

/**
 * How a run's caller is named on a plugin service call: as the person, with
 * their API key's own scope where they came on one (never widened to the
 * key's owner), in the run's language where it names one. The one spelling
 * the run's reads and its draft writes are made with.
 */
export function aiCallerOpts(
  user: AITaskPerson,
  scope: AuthenticatedScope | null,
  locale: string | undefined
): ServiceOpts {
  return {
    as: "user",
    user,
    ...(scope === null ? {} : { authenticatedScope: scope }),
    ...(locale === undefined ? {} : { locale }),
  };
}

/**
 * A plain copy of a read's options, made where it is called: whatever a
 * getter or a proxy in them does runs now, and the read is handed data.
 *
 * @throws NextlyError (`INVALID_INPUT`) for options that aren't plain data.
 */
function copiedOptions<T>(options: T): T {
  if (options === undefined) return options;
  try {
    return structuredClone(options);
  } catch {
    throw NextlyError.invalidInput({
      message: "A read's options must be plain data.",
      logContext: { reason: "ai-task-read-options-not-data" },
    });
  }
}

/**
 * The depth a read's options name, and nothing else of them: a task's options
 * are not the service's, so whatever else it passes is not read.
 */
function depthOf(options: AITaskReadOptions | undefined): number | undefined {
  const depth = (options as { depth?: unknown } | undefined)?.depth;
  return typeof depth === "number" ? depth : undefined;
}

/**
 * The Single `slug`, read as `asPerson` would be judged by the plugin
 * services: the caller resolved by the one rule they all use (its roles, its
 * key scope, its claims), and that scope pinned for the read, so the field
 * rules underneath judge it as the read itself is judged. Checked, never
 * trusted, and it writes nothing: a Single with no stored document answers
 * the default one a first read would create, built and not stored.
 */
async function readSingleAs(
  singles: AITaskSinglesSource | undefined,
  slug: string,
  depth: number | undefined,
  asPerson: ServiceOpts
): Promise<SingleDocument> {
  if (singles === undefined) {
    // Kept as a guard over values in hand: the run's reader always has one,
    // and a context built without it must not read some other way.
    throw NextlyError.internal({
      logContext: { reason: "ai-task-context-without-singles", single: slug },
    });
  }
  return runWithAccessMemo(() =>
    withCurrentLanguages(() =>
      runAsCalled(asPerson, async resolved => {
        const result = await singles().get(slug, {
          user: resolved.user,
          overrideAccess: resolved.overrideAccess,
          authenticatedScope: resolved.authenticatedScope,
          // The run's language, as the collection reads are made in it.
          ...(asPerson.locale === undefined ? {} : { locale: asPerson.locale }),
          createIfMissing: false,
          whenAbsent: "default",
          // Named only when the task named it, so the read's own default
          // holds otherwise, as a REST read with no `?depth=` gets it.
          ...(depth === undefined ? {} : { depth }),
        });
        if (!result.success) throw createErrorFromSingleResult(result);
        if (result.data === undefined) {
          // A read asked for the default document answers one when none is
          // stored, so a success with no document is a broken promise from
          // the read below, not a Single that is missing.
          throw NextlyError.internal({
            logContext: { reason: "ai-task-single-no-document", single: slug },
          });
        }
        return result.data;
      })
    )
  );
}

type AITaskListOptions = Parameters<AITaskContentReader["listEntries"]>[1];
type AITaskCountOptions = Parameters<AITaskContentReader["count"]>[1];
