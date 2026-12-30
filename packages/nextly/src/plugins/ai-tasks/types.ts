/**
 * What an AI task declares: what it needs from a model, what its answer must
 * look like, and where the answer goes.
 *
 * A task is a declaration, not code that calls a model. The AI package's run
 * pipeline does the calling, with the task's instructions, the fields it
 * reads and its output shape, then checks the answer against that shape and
 * hands the checked output to the task's `toResult`. So a task never holds a
 * provider, a key or a network client: its one function receives the checked
 * output and reads of content made as the person the run acts as, and
 * nothing else: no write, which the pipeline makes itself.
 *
 * @module plugins/ai-tasks/types
 * @experimental The shape settles as the first AI feature uses it.
 */
import type { z } from "zod";

import type { AIModelRole } from "../../domains/ai/ai-contract";
import type { SingleDocument } from "../../domains/singles/types";
import type { PluginCollectionService, ServiceOpts } from "../service-opts";

/**
 * @experimental What a task's input and output shapes are: zod schemas, so
 * the run pipeline checks a model's answer against the output before the
 * task sees it. Named here so the plugin SDK types `defineAITask` without a
 * zod dependency of its own.
 */
export type AITaskShape = z.ZodType;

/**
 * @experimental Where a task's result goes: a suggestion a person accepts or
 * dismisses, a draft written as the person, or back to the caller only.
 * Nothing else: a task never publishes, deletes, emails or changes settings.
 */
export type AITaskResultTarget = "suggestion" | "draft" | "caller";

/** @experimental What a task needs of a model beyond its role. */
export interface AITaskAbilities {
  /** The answer must follow the output shape exactly. */
  structuredOutput?: boolean;
  /** The input carries an image the model must see. */
  imageInput?: boolean;
}

/**
 * @experimental A task's own estimate of one item's size, so a budget can be
 * checked before a run or a bulk job starts. A hint, not a limit.
 */
export interface AITaskCostHint {
  /** Tokens sent for one item. */
  inputTokens: number;
  /** Tokens expected back for one item. */
  outputTokens: number;
}

/**
 * @experimental The content a task's `toResult` may read: four reads, each
 * made as the person the run acts as, with their API key's scope and their
 * token's claims, so the access rules judge it as their own REST read. No
 * method takes the service's options, so a task cannot ask to read as the
 * system, and none writes: the run pipeline writes a task's result itself,
 * as a suggestion or as the person's draft, through the one write path every
 * run shares. Each read first asks again whether the caller still stands
 * (their key not revoked, expired or changed; their account active), and
 * reads nothing once they don't.
 */
export interface AITaskContentReader {
  /**
   * The Single `slug` as the person may read it. A Single nobody has written
   * yet answers its default document, which the read builds and does not
   * store, so a read never creates anything. `depth` is how deep its
   * relationships are expanded, as a REST read's `?depth=` says: 0 answers
   * them as ids. Nothing else is read from the options.
   */
  findSingle(
    slug: string,
    options?: AITaskReadOptions
  ): Promise<SingleDocument>;
  /** Entries of `collection` the person may read. */
  listEntries(
    collection: string,
    options?: Parameters<PluginCollectionService["listEntries"]>[1]
  ): ReturnType<PluginCollectionService["listEntries"]>;
  /** One entry the person may read. */
  findEntryById(
    collection: string,
    id: string
  ): ReturnType<PluginCollectionService["findEntryById"]>;
  /** How many entries of `collection` the person may read match. */
  count(
    collection: string,
    options?: Parameters<PluginCollectionService["count"]>[1]
  ): ReturnType<PluginCollectionService["count"]>;
}

/** @experimental What a read of one Single may ask besides its slug. */
export interface AITaskReadOptions {
  /** How deep relationships are expanded; 0 answers them as ids. */
  depth?: number;
}

/** @experimental The person a task's context reads as. */
export type AITaskPerson = NonNullable<ServiceOpts["user"]>;

/**
 * @experimental The verified claims the run's caller's token carried (a
 * tenant, a plan), which a rule may decide on; `null` for a caller whose
 * token carried none, such as an API key. Never looked up anywhere else, so
 * a rule that needs a claim the caller lacks refuses.
 */
export type AITaskClaims = Readonly<Record<string, unknown>> | null;

/**
 * @experimental What a task's `toResult` is handed besides its checked
 * output: reads of content as the person the run acts as. Nothing in it
 * writes, and nothing reaches a model, a key or the network.
 */
export interface AITaskContext {
  readonly content: AITaskContentReader;
}

/**
 * @experimental One AI task, as a plugin (or the AI package) declares it in
 * `contributes.aiTasks`. Known everywhere by its owner-qualified name: the
 * declaring plugin's name and `name`, so two plugins may each declare
 * `alt-text`.
 */
export interface AITaskDeclaration<
  Input extends AITaskShape = AITaskShape,
  Output extends AITaskShape = AITaskShape,
> {
  /** Unique within its owner, for example `alt-text`. */
  name: string;
  /** Raised when the task's instructions or shapes change. */
  version: number;
  /** In plain words, for people choosing a task. */
  title: string;
  /** In plain words: what the task does and what it reads. */
  description: string;
  /** The shape of what a run is given. */
  input: Input;
  /** The shape the model's answer must have; checked before `toResult`. */
  output: Output;
  /** The kind of model the task needs; the site maps each role to a model. */
  role: AIModelRole;
  abilities?: AITaskAbilities;
  /** The task's fixed instructions to the model. */
  instructions: string;
  /** The content fields the task reads, by name; nothing else is sent. */
  reads?: readonly string[];
  resultGoesTo: AITaskResultTarget;
  /** Whether a run's answer may be reused for the same input. */
  cacheable?: boolean;
  /** Whether the task may run over many entries in one job. */
  bulk?: boolean;
  costHint?: AITaskCostHint;
  /**
   * Turns the checked output into the task's result. Left out, the checked
   * output is the result. A method, so a task typed by its own output shape
   * still fits the general declaration list `contributes.aiTasks` holds.
   */
  toResult?(output: z.infer<Output>, ctx: AITaskContext): unknown;
}

/**
 * @experimental An AI task with the plugin that declares it, as the package
 * that provides AI is handed every running plugin's to make their operations
 * from (`contributes.aiTaskOperations`). The declaration as its owner wrote it,
 * read before any start, so nothing of it is checked yet.
 */
export interface AITaskOfPlugin extends AITaskDeclaration {
  /** The declaring plugin's name: with `name`, the task's identity. */
  readonly owner: string;
}
