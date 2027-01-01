/**
 * What the adapter reads from an operation, and how it asks for one to run.
 *
 * These types are a strict subset of core's operation definition, written out
 * here because core does not export its definition yet. A list core assembles
 * satisfies them as it is, so moving to core's own exported types later
 * changes the import and nothing else.
 *
 * @module operation
 * @experimental
 */

/** How much harm a run can do, lowest first: core's four risk levels. */
export type RiskLevel = "read" | "draft" | "change" | "critical";

/** Where an operation may run: core's four doors. */
export type Door = "local" | "deploy" | "site" | "chat";

/** What a run does besides its level, each a separate fact. */
export interface OperationEffects {
  /** Removes or overwrites data that exists. */
  readonly destroys: boolean;
  /** Running it twice with the same input changes nothing more. */
  readonly idempotent: boolean;
  /** Reaches outside the site: email, webhooks, outside addresses. */
  readonly outside: boolean;
  /** Spends the site's AI budget. */
  readonly spendsAi: boolean;
}

/**
 * An old tool name an operation still answers to, with the release that
 * renamed it and the earliest release that may stop accepting it.
 */
export interface ToolNameAlias {
  readonly name: string;
  readonly addedIn: string;
  readonly removableFrom: string;
}

/** What a Standard Schema's `validate` answers. */
export type SchemaResult =
  | { readonly value: unknown; readonly issues?: undefined }
  | {
      readonly issues: ReadonlyArray<{
        readonly message: string;
        readonly path?: ReadonlyArray<
          PropertyKey | { readonly key: PropertyKey }
        >;
      }>;
    };

/**
 * A Standard Schema (version 1) that can also describe itself as JSON Schema
 * (`~standard.jsonSchema`, which Zod has carried since 4.2). The adapter
 * needs both: the JSON Schema for the tool's definition, `validate` for each
 * call.
 */
export interface DescribedSchema {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (value: unknown) => SchemaResult | Promise<SchemaResult>;
    readonly jsonSchema?: {
      readonly input: (options: {
        readonly target: string;
      }) => Record<string, unknown>;
      readonly output: (options: {
        readonly target: string;
      }) => Record<string, unknown>;
    };
  };
}

/** One operation, as much of it as the adapter reads. */
export interface AgentOperation {
  /** Stable and never reused: dotted, `<noun>.<verb>`. */
  readonly id: string;
  /** One line; the tool's title. */
  readonly summary: string;
  /** For agents: what it does, what it never does, what to call first. */
  readonly description: string;
  readonly input: DescribedSchema;
  readonly output: DescribedSchema;
  readonly level: RiskLevel;
  /**
   * The cases that raise a run above `level`, by the level each raises it
   * to. The adapter reads only the levels: a tool's hints must hold for every
   * run, so they follow the highest level any run can reach.
   */
  readonly raise?: readonly { readonly level: RiskLevel }[];
  readonly effects: OperationEffects;
  readonly doors: readonly Door[];
  /** Whether chat apps may see it. */
  readonly chatExposed: boolean;
  /** Whether coding tools alone are served it, on every door but the chat apps'. */
  readonly codingTools?: boolean;
  /**
   * Whether it runs in the background with an ID to check or cancel: a run
   * answers at once with its `job`, and its result comes later, through the
   * status operation.
   */
  readonly long?: boolean;
  /**
   * Whether it reads or writes a collection's or Single's content, as core
   * marks it. The adapter tells the agent that such an answer's field values
   * are data other people wrote.
   */
  readonly content?: "read" | "write";
  /** Old tool names it still answers to, unlisted. */
  readonly toolNameAliases?: readonly ToolNameAlias[];
  /**
   * The input fields that carry a secret, such as a provider's key. A chat
   * keeps what was said in it, so the adapter serves no tool for an
   * operation that names any, whatever its chat mark says.
   */
  readonly secretInputs?: readonly { readonly field: string }[];
}

/** How far a background run has got, as its record says. */
export interface OperationJobProgress {
  /** What the run is doing now, in words. */
  readonly stage?: string;
  /** How many of its items are done, and how many there are in all. */
  readonly done?: number;
  readonly total?: number;
}

/**
 * A background run, as the engine reports it: at once, when a long
 * operation starts one, and again whenever the status or cancel operation is
 * asked about it.
 */
export interface OperationJob {
  readonly id: string;
  /**
   * The ID of the long operation that started the run, so a task naming the
   * run under another tool is told apart from the run's own.
   */
  readonly operation: string;
  /**
   * The run's state, as its record names it. `done`, `failed` and
   * `cancelled` end a run; every other state means it is still under way.
   */
  readonly state: string;
  readonly progress?: OperationJobProgress;
  /** When the run was started, and when it last changed, as ISO 8601 times. */
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Once `done`: its result, in the long operation's own output shape. */
  readonly result?: unknown;
  /** Once `failed`: why, in words an agent may be shown. */
  readonly failure?: { readonly code: string; readonly message: string };
}

/**
 * Where a list stands after a page: the operation's own cursor for the next
 * page (`null` on the last), the page size used, and optionally the total
 * and whether a size cap cut the page short.
 */
export interface OperationPage {
  readonly next: string | null;
  readonly limit: number;
  readonly total?: number;
  readonly truncated?: boolean;
}

/**
 * What one run gives back: its result, for a list its page, and for a run
 * of a long operation, or of the status or cancel operation, the background
 * run it is about.
 */
export interface OperationOutcome {
  readonly result: unknown;
  readonly page?: OperationPage;
  readonly job?: OperationJob;
}

/**
 * The operations a door serves, and the one way to run them. `toolNameOf`
 * is the operation list's forward name map; `run` is the operation engine,
 * which checks the caller's permission and records the run.
 */
export interface OperationSource<Caller> {
  readonly operations: readonly AgentOperation[];
  toolNameOf(operation: AgentOperation): string;
  run(
    operation: AgentOperation,
    input: unknown,
    caller: Caller
  ): Promise<OperationOutcome>;
}
