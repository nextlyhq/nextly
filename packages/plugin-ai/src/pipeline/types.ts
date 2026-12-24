import type { Span } from "@opentelemetry/api";
import type {
  AIModelRole,
  AIProviderRunRequest,
  AIProviderTaskDeclaration,
  AIRunUsage,
  AITaskJsonSchema,
} from "nextly/ai-contract";

import type { ResolvedRole, RoleModelTarget } from "../roles/resolve";

/**
 * A task as the pipeline runs it: the declaration core hands over with the
 * run (instructions, shapes as JSON Schema, fields read, where the result
 * goes), with the task's owner, name and role.
 */
export type PipelineTask = AIProviderTaskDeclaration & {
  readonly owner: string;
  readonly name: string;
  readonly role: AIModelRole;
};

/** One run as every step sees it: what core admitted, the task, and the role's model. */
export interface PipelineRun {
  /** What core handed over once it admitted the run. */
  readonly request: AIProviderRunRequest;
  readonly task: PipelineTask;
  /** The model the task's role is mapped to, and its fallback. */
  readonly role: ResolvedRole;
  /** When the run began (`Date.now()`): the call's deadline counts from here. */
  readonly startedAt: number;
  /**
   * The run's id, made when it began: its ledger row's id once it is
   * recorded, and what a result kept for review (a suggestion) names its run
   * by, before the record is written.
   */
  readonly runId: string;
}

/**
 * The site's content a run may send, gathered before anything is sent: the
 * run's input and the target entry's declared fields, with every field the
 * site never sends already left out.
 */
export interface RunData {
  readonly content: {
    readonly input: unknown;
    readonly entry?: {
      readonly collection: string;
      /** Absent for a Single. */
      readonly id?: string;
      readonly fields: Readonly<Record<string, unknown>>;
    };
  };
  /** Where each left-out field was, by name (`entry.password`); never its value. */
  readonly leftOut: readonly string[];
}

/** What the request is built from: the instruction part's texts and the data. */
export interface Prepared {
  /** The site's own instructions for the task, sent after the task's own. */
  readonly siteInstructions: readonly string[];
  readonly data: RunData;
}

/**
 * The request a model is sent: two parts, never mixed. It has no place for
 * tools, so no task can hand a model one: the model can only answer.
 */
export interface ModelRequest {
  /** The instruction part: the task's fixed text, then the site's. */
  readonly instructions: string;
  /** The data part: the site's content, marked as data and nothing else. */
  readonly data: string;
  /**
   * The answer's shape as JSON Schema, sent as the request's structured
   * output where the task asks for it; otherwise the shape is told in the
   * instruction part alone.
   */
  readonly shape?: AITaskJsonSchema;
  /**
   * The most tokens the answer may use, where a budget holds the run to the
   * size it was priced at; absent, the provider's own limit applies.
   */
  readonly maxOutputTokens?: number;
}

/** The model's answer, before it is checked. */
export interface ModelAnswer {
  /** The answer read as JSON where it is JSON, otherwise its text. */
  readonly answer: unknown;
  /** What it used; the model named is the one that answered. */
  readonly usage: AIRunUsage;
  readonly answeredBy: RoleModelTarget;
}

/**
 * An answer as the cache and the result step are handed it: one core's own
 * check of the task's output shape passed, as the value core made of it.
 * The cache's own lookup answers with one too, which is checked again
 * before it is used.
 */
export interface HandedAnswer {
  readonly answer: unknown;
}

/**
 * Who answered a run, as the result step is told: the provider and model
 * that answered (the role's own for a cached answer, which only the role's
 * model's answers are kept for), and whether the cache did.
 */
export interface AnsweredBy {
  readonly provider: string;
  readonly model: string;
  readonly cached: boolean;
}

/**
 * What the result step kept for a person's review: the suggestion, by its
 * id, or null where it kept none (a result for the caller, or a draft).
 */
export interface ResultKept {
  readonly suggestionId: string | null;
}

/** What a result step that kept nothing for review answers. */
export const NOTHING_KEPT: ResultKept = Object.freeze({ suggestionId: null });

/**
 * What core's check said of the model's answer: it fits the task's output
 * shape (with the value core made of it), it doesn't, or there was no check
 * to call.
 */
export type AnswerCheck =
  | { readonly verdict: "passed"; readonly output: unknown }
  | { readonly verdict: "refused" }
  | { readonly verdict: "unavailable" };

/**
 * How a run ended, as the pipeline saw it: `answered` when it handed an
 * answer back (core then checks its shape, and fails the run if it doesn't
 * match), `cached` when the cache answered, `failed` or `refused` when it
 * handed nothing back.
 */
export type RunEnd = "answered" | "cached" | "failed" | "refused";

/**
 * A run's record when it ends, however it ends. It holds no prompt, content
 * or output: only what ran, what it cost, how it ended and how many fields
 * the site's rules left out.
 */
export interface RunRecord {
  readonly task: {
    readonly owner: string;
    readonly name: string;
    readonly version: number;
  };
  readonly role: string;
  /** The provider and model that answered, or the role's own when none did. */
  readonly provider: string;
  readonly model: string;
  readonly usage: AIRunUsage;
  readonly result: RunEnd;
  /** The code a failed or refused run ended with. */
  readonly code: string | null;
  /** How many fields were left out of the request; never which values. */
  readonly leftOutFields: number;
  readonly personId: string | null;
  readonly agentId: string | null;
  /** The run's id, made when it began; the ledger row is written under it. */
  readonly runId: string;
  /**
   * Whether the run left its result waiting for a person's review (a
   * suggestion), so its row says it waits until they accept or dismiss it.
   */
  readonly awaitsReview: boolean;
  /**
   * The suggestion the run kept, by its id, where it kept one: recorded so
   * the row can say what has become of it by the time it is written.
   */
  readonly suggestionId: string | null;
}

/**
 * What recording a run made of it: its ledger row's id, which is the run's
 * id from then on, and the cost the row was given, estimated from the
 * model's price. Both null where nothing was written (a refused run, or a
 * site with no ledger), and the cost null where the model has no price.
 */
export interface RecordedRun {
  readonly runId: string | null;
  readonly estimatedCostMicroUsd: number | null;
}

/**
 * The steps of a run, in the order {@link runPipeline} takes them. Each is
 * one function so a step can be filled in, or stood in for by a test,
 * without the order changing.
 */
export interface PipelineSteps {
  /** May the run go ahead at all: refuses before anything is read or sent. */
  permissions(run: PipelineRun): Promise<void>;
  /** May the run spend: refuses before anything is read or sent. */
  budget(run: PipelineRun): Promise<void>;
  /** The content to send: declared fields only, never-send ones left out. */
  data(run: PipelineRun): Promise<RunData>;
  /**
   * The site's own instructions for the task, for the content `data` holds:
   * which protected terms they list, and which fields' instructions, depend
   * on what is sent.
   */
  instructions(run: PipelineRun, data: RunData): Promise<readonly string[]>;
  /** An earlier answer for the same run, when the task may be cached. */
  cacheLook(
    run: PipelineRun,
    prepared: Prepared
  ): Promise<HandedAnswer | undefined>;
  request(run: PipelineRun, prepared: Prepared): ModelRequest;
  /**
   * May the run spend what `request` would: refuses before anything is
   * sent; answers the request to send, its output capped where a budget
   * applies.
   */
  spend(run: PipelineRun, request: ModelRequest): Promise<ModelRequest>;
  /** Asks the model; `span` is the run's, which each try's span sits inside. */
  call(
    run: PipelineRun,
    request: ModelRequest,
    span: Span
  ): Promise<ModelAnswer>;
  /** Core's check of the answer against the task's output shape. */
  check(run: PipelineRun, answer: unknown): Promise<AnswerCheck>;
  /** Keeps an answer that passed core's check, for a later run of the same input. */
  cacheKeep(
    run: PipelineRun,
    prepared: Prepared,
    handed: HandedAnswer,
    answer: ModelAnswer
  ): Promise<void>;
  /**
   * Hands the result where the task says, told who answered; answers what it
   * kept for a person's review.
   */
  result(
    run: PipelineRun,
    handed: HandedAnswer,
    answeredBy: AnsweredBy
  ): Promise<ResultKept>;
  /** Records the run, however it ended; answers what the record made of it. */
  usage(record: RunRecord): Promise<RecordedRun>;
}
