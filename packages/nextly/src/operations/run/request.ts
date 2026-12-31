/**
 * What a door hands the run path, and what it gets back: the operation and
 * its raw input, the door, who is asking, and whether it is a dry run or a
 * run bound to a plan; then the outcome, the same for every door, which each
 * door renders its own way.
 *
 * @module operations/run/request
 * @experimental
 */
import type { ApprovalRequests } from "../../domains/agent-access/approvals/approval-requests";
import type { RunCredential } from "../../domains/data/runs/run-credential";
import type {
  Door,
  EntityPermissionAction,
  OperationAccess,
  OperationAICaller,
  OperationApiKeysContext,
  OperationHandOver,
  OperationPlan,
  OperationSite,
  OperationSource,
  RunPerson,
} from "../definition";
import type { OperationJob } from "../long/job";
import type { OperationRunsDependency } from "../long/runs";

import type { OperationRunActivity } from "./activity";
import type { ApprovalDecider, ApprovalRequestRef } from "./approval";

/** What a slug names on a site. */
export type EntityKind = "collection" | "single";

/**
 * Whether a person may take an action on a collection or Single:
 * - `may`: they hold the permission, and the site has it.
 * - `lacks-permission`: they don't. Never says whether the site has it.
 * - `not-found`: they hold the permission, and the site has nothing of that
 *   name (`found: null`), or has one of the other kind.
 *
 * @experimental
 */
export type EntityAnswer =
  | { readonly kind: "may" }
  | { readonly kind: "lacks-permission" }
  | { readonly kind: "not-found"; readonly found: EntityKind | null };

/**
 * Who asks for a run, as the door that took the request names them. The door
 * finds the person; the run path asks about them only through this.
 *
 * @experimental
 */
export type RunCaller =
  | {
      readonly kind: "person";
      readonly person: RunPerson;
      /** The API key the request came on, by its id; absent where none was used. */
      readonly apiKeyId?: string;
      /** Whether they hold `permission`, spelled as stored (`read-posts`). */
      holds(permission: string): Promise<boolean>;
      /** Whether they hold the super-admin role. */
      isSuperAdmin(): Promise<boolean>;
      /**
       * Whether they may take `action` on the collection or Single their
       * input names. A door reached over the network asks for the permission
       * before it looks the name up, so neither its answer nor the time it
       * takes tells someone without it which names exist. A door that leaves
       * this out can't run an operation judged on a collection (`entity`).
       *
       * @experimental
       */
      mayOnEntity?(
        action: EntityPermissionAction,
        entity: { readonly kind: EntityKind; readonly slug: string }
      ): Promise<EntityAnswer>;
    }
  /** A deploy pipeline acting as itself, holding no person's permissions. */
  | { readonly kind: "deployment"; readonly name: string }
  /** No one: a database on this machine that has no administrator yet. */
  | { readonly kind: "none" }
  /**
   * A door that could not settle who asks: refused whatever the operation,
   * never taken for no one.
   */
  | { readonly kind: "unresolved" };

/**
 * A request to run one operation.
 *
 * @experimental
 */
export interface OperationRunRequest {
  /** The operation's ID. */
  readonly operation: string;
  /** The input as it came, before its schema parsed it. */
  readonly input: unknown;
  readonly door: Door;
  readonly caller: RunCaller;
  /** Return the plan and change nothing. */
  readonly dryRun?: boolean;
  /**
   * A plan this run must still match, such as an approved one: when a fresh
   * plan's fingerprint differs, the run changes nothing.
   */
  readonly boundTo?: { readonly planId: string; readonly fingerprint: string };
  /**
   * The approved request this run is the server's run of, and how it runs:
   * while the person's decision on the approval page is answered
   * (`page-decision`), or as a step of a long plan's data run (`data-run`).
   * Only a `page-decision` run may run a page-only operation. Set only by the
   * server's runner of an approved request, never from a caller's input.
   *
   * @experimental
   */
  readonly approvedRun?: {
    readonly requestId: string;
    readonly via: "page-decision" | "data-run";
  };
  /**
   * The configuration file the caller named (`--config`), handed to project
   * work only (`OperationContext.configPath`).
   */
  readonly configPath?: string;
}

/**
 * What the run path needs from outside it.
 *
 * @experimental
 */
export interface OperationRunDependencies {
  /** The approval rules, which decide whether a run goes ahead. */
  readonly approval: ApprovalDecider;
  /**
   * Where each run that is not a read, and not a dry run, is recorded:
   * required, so no door can leave its runs out of the Activity log.
   */
  readonly activity: OperationRunActivity;
  /**
   * How the door reaches the site's data, as the access the run path decided
   * allows. Asked only once that access is decided, and never for project
   * work. Left out by a door that gives an operation's code no data.
   */
  readonly site?: SiteHandles;
  /**
   * The site's background runs, and the door's operations among which each
   * run's long operation: where a long operation's run is recorded, and what
   * the jobs operations read and steer. Left out by a door that keeps no
   * runs, where a long operation can't start and a jobs operation is
   * followed only with `manage-background-jobs`.
   */
  readonly runs?: OperationRunsDependency;
  /**
   * The credential the door resolved the caller from, by its kind and id:
   * what a long operation's background run is held to at every pass. Never
   * from the caller's input. Left out only by the door on the person's own
   * machine, which takes none; any other door that leaves it out can't start
   * a long operation for a person.
   *
   * @experimental
   */
  readonly startedWith?: RunCredential;
  /**
   * The approval requests of the caller's own command-line sign-in, held to
   * it by the door that resolved the caller's credential: what an operation
   * that declares `own-approval-requests` is handed. Left out by every door
   * that knows no such sign-in (an API key's call, this machine), where such
   * an operation is refused.
   *
   * @experimental
   */
  readonly approvals?: OperationApprovalsDependency;
  /**
   * The API keys of the person the door's caller acts for, held to them by
   * the door: what an operation that hands a secret over is handed. Left out
   * by a door that makes no keys.
   *
   * @experimental
   */
  readonly apiKeys?: OperationApiKeysContext;
}

/**
 * What a door hands the run path for the caller's own approval requests: the
 * site's requests, the sign-in family the door's credential belongs to, and
 * the site's own origin, which a request's approval page link is made on.
 * The family comes from the credential the door resolved, never from input.
 *
 * @experimental
 */
export interface OperationApprovalsDependency {
  readonly requests: Pick<
    ApprovalRequests,
    "listForFamily" | "getForFamily" | "peekForFamily" | "withdraw"
  >;
  readonly familyId: string;
  readonly origin: string;
}

/**
 * A door's way to the site's data, for one access at a time.
 *
 * @experimental
 */
export interface SiteHandles {
  forAccess(
    access: Exclude<OperationAccess, { kind: "project" }>
  ): OperationSite;
  /**
   * Who `person`'s run acts as, for an operation that comes from `source`:
   * only for the plugin that provides AI (`OperationContext.aiCaller`), and
   * undefined for any other. Left out by a door that hands none.
   */
  aiCallerFor?(
    source: OperationSource,
    person: RunPerson
  ): Pick<OperationAICaller, "identity" | "agent"> | undefined;
}

/**
 * How a run ended:
 * - `done`: it ran.
 * - `started`: a long operation's background run was recorded, and its
 *   `job` comes back at once; its result comes later, through `jobs get`.
 * - `planned`: a dry run, which returns the plan.
 * - `invalid`: what was asked for could not be run as asked (bad input).
 * - `refused`: refused until something named is fixed or allowed (the
 *   door, the person's permission, the approval rules, a changed plan).
 * - `held`: waiting for a person's approval.
 * - `failed`: it went wrong while planning or running.
 *
 * @experimental
 */
export type OperationRunStatus =
  | "done"
  | "started"
  | "planned"
  | "invalid"
  | "refused"
  | "held"
  | "failed";

/**
 * The exit code each way of ending has, from the codes every command shares.
 * A refusal is 2, so a script or an agent can tell "fix the named thing" from
 * "this could not run" (1).
 */
export const RUN_EXIT_CODES: Readonly<Record<OperationRunStatus, number>> =
  Object.freeze({
    done: 0,
    started: 0,
    planned: 0,
    invalid: 1,
    failed: 1,
    refused: 2,
    held: 5,
  });

/**
 * The codes of an AI run refused before anything was sent to a model: a
 * monthly budget has no room for it, or applies to a model with no price. A run
 * that ends with one was refused, not broken: it ends with 2, on this machine
 * and on a site, so a script can tell a used-up budget from a failure.
 */
export const AI_SPEND_REFUSALS: readonly string[] = Object.freeze([
  "AI_BUDGET_USED_UP",
  "AI_MODEL_NOT_PRICED",
]);

/**
 * A run's outcome, the same whichever door asked.
 *
 * @experimental
 */
export interface OperationRunOutcome {
  readonly status: OperationRunStatus;
  /** `RUN_EXIT_CODES[status]`. */
  readonly exitCode: number;
  /** The operation's result, for a run that is done. */
  readonly result: unknown;
  /**
   * The plan: a dry run's, the one a run went ahead on or is held on, or the
   * fresh one a changed plan's refusal returns. Absent where none was made.
   */
  readonly plan?: OperationPlan;
  /** The approval request a held run waits on. */
  readonly approval?: ApprovalRequestRef;
  /** Why it did not run: a refusal names what to fix. */
  readonly error?: unknown;
  /**
   * The background run this outcome is about: the one a long operation
   * started (`started`), or the one `jobs get`, `jobs cancel` or `jobs resume`
   * read or steered.
   */
  readonly job?: OperationJob;
  /** For a list: where its page ended, from the `meta` of its `{ items, meta }` result. */
  readonly page?: OperationRunPage;
  /**
   * The secret a done run of an operation that hands one over handed over
   * (`OperationRunContext.handOver`): never part of `result`, so only a
   * caller that reads this field on purpose (the approval page's decision)
   * passes it on. Absent from every other outcome, a failed one included.
   *
   * @experimental
   */
  readonly handOver?: OperationHandOver;
}

/**
 * Where a list's page ended: the most it holds, the cursor for the next page
 * (null on the last), the whole list's size where it was counted, and whether
 * a byte cap cut the page short.
 *
 * @experimental
 */
export interface OperationRunPage {
  readonly limit: number;
  readonly next: string | null;
  readonly total: number | null;
  readonly truncated: boolean;
}
