/**
 * The hand-off to the approval rules. The run path states a run's level, its
 * effects and what it sets off, and the rules answer: run it, hold it for a
 * person's approval, or refuse it. The run path never decides that itself.
 *
 * The rules are injected, so each door passes the ones that hold for it. The
 * ones here are for the person's own machine, which asks the one approval
 * policy (`domains/agent-access/policy`) as the command line there: every run
 * goes ahead (still within the person's permissions, which the run path
 * checked first). In a deploy the deployment runs its short list of schema
 * operations, which the policy takes no part in yet. Anything else is refused
 * rather than let through: a chat app's runs, reads included. A site's
 * command door passes rules of its own, which ask the same policy as the
 * caller its credential names (`api/command-door/run`).
 *
 * @module operations/run/approval
 * @experimental
 */
import { approvalsNotAvailable } from "../../cli/errors/areas/operations";
import type { CliError } from "../../cli/errors/cli-error";
import { approvalAnswerOf } from "../../domains/agent-access/policy/approval-answer";
import {
  decide,
  type PolicyDatabaseStamp,
  type PolicyPlan,
} from "../../domains/agent-access/policy/policy";
import type {
  Door,
  OperationEffects,
  OperationPlanSummary,
  OperationTrigger,
  RiskLevel,
} from "../definition";
import { DEPLOY_DOOR_OPERATIONS } from "../start-up-checks";

/**
 * What the rules are asked about one run.
 *
 * @experimental
 */
export interface ApprovalQuestion {
  readonly operation: {
    readonly id: string;
    readonly command: readonly string[];
    /** Whether it is an act kept for a person (`OperationDefinition.personOnly`). */
    readonly personOnly: boolean;
    /**
     * Whether it runs only once approved on the approval page, on every site
     * (`OperationDefinition.pageOnly`).
     */
    readonly pageOnly: boolean;
    /** Whether its run hands a secret over (`OperationDefinition.handsOver`). */
    readonly handsOver: boolean;
  };
  readonly door: Door;
  /** Who asked: a person, the deployment, or no one. */
  readonly caller: "person" | "deployment" | "none";
  /**
   * Whether the run is a clean-up (its access is `cleanup`): a retention pass that may run
   * wherever its database settings reach, guarded by its own dry run and data-loss consent rather
   * than by the database's production stamp. Left out, it is not one.
   *
   * @experimental
   */
  readonly cleanup?: boolean;
  /** This run's level: the declared one, raised by its input and target. */
  readonly level: RiskLevel;
  readonly effects: OperationEffects;
  readonly triggers: readonly OperationTrigger[];
  /** The plan's ID, or null for a read that has no plan. */
  readonly planId: string | null;
  /**
   * What the plan says the run would change, as the approval policy weighs
   * it (how many items its summary counts, and whether it removes data for
   * good, where it says), or null for a read that has no plan.
   */
  readonly plan: PolicyPlan | null;
  /**
   * What a run held for a person's approval keeps of its plan, so the
   * approval request can hold exactly what was asked and run it bound to
   * that plan: its fingerprint, its steps and its summary. Null for a read
   * that has no plan.
   */
  readonly heldPlan: {
    /** The plan's id, read with its fingerprint so the two never come apart. */
    readonly id: string;
    readonly fingerprint: string;
    readonly steps: readonly string[];
    readonly summary: OperationPlanSummary | null;
  } | null;
  /**
   * Whether only the plan is asked for, not the run: a dry run, or a bound
   * run whose plan changed. The rules answer as for the run itself, and must
   * not start an approval request for it.
   */
  readonly dryRun: boolean;
}

/**
 * An approval request a held run waits on, as the approval page shows it.
 *
 * @experimental
 */
export interface ApprovalRequestRef {
  readonly id: string;
  /** The approval page for this request. */
  readonly link: string;
  /** When the request ends unanswered, as an ISO 8601 time. */
  readonly expiresAt: string;
  readonly state: "waiting";
  /**
   * What it asks, in one line ("Publish 3 posts, delete 1 post"), for the
   * command line to print beside the link. Absent from a request whose rules
   * gave none.
   */
  readonly summary?: string;
}

/**
 * What the rules answer.
 *
 * @experimental
 */
export type ApprovalAnswer =
  | { readonly kind: "run" }
  | { readonly kind: "hold"; readonly approval: ApprovalRequestRef }
  | { readonly kind: "refuse"; readonly error: CliError };

/**
 * The approval rules, as the run path calls them.
 *
 * @experimental
 */
export interface ApprovalDecider {
  decide(question: ApprovalQuestion): Promise<ApprovalAnswer>;
}

/**
 * What the command line on the person's machine knows of the database a run
 * reaches, for the approval policy: the environment the database itself is
 * stamped with (null where it carries none, `unreadable` where it couldn't
 * be read), and whether this one run was
 * given leave to run on a database stamped production
 * (`--production-database`).
 *
 * @experimental
 */
export interface ThisMachineDatabase {
  readonly stamp: PolicyDatabaseStamp;
  readonly productionDatabase: boolean;
}

/**
 * The rules for the `local` and `deploy` doors, for a run whose database is
 * `database`:
 *
 * - on the person's machine, the approval policy answers as for the command
 *   line there, which runs every run without asking, at every level, data
 *   loss included, but for a database stamped production, where a critical
 *   run or one that removes data for good needs this run's leave;
 * - in a deploy, the deployment runs only its short list of schema
 *   operations, without asking;
 * - every other run is refused, naming that its approvals are not available
 *   yet: through the `site` and `chat` doors that is every run, a read
 *   included, since what runs there depends on the site's AI access setting.
 *
 * @experimental
 */
export function localAndDeployApprovals(
  database: ThisMachineDatabase
): ApprovalDecider {
  return Object.freeze({
    decide(question: ApprovalQuestion): Promise<ApprovalAnswer> {
      return Promise.resolve(answerFor(question, database));
    },
  });
}

/**
 * The same rules for a run that reaches no stamped database: project work,
 * which opens none, and a database that carries no stamp.
 *
 * @experimental
 */
export const LOCAL_AND_DEPLOY_APPROVALS: ApprovalDecider =
  localAndDeployApprovals({ stamp: null, productionDatabase: false });

function answerFor(
  question: ApprovalQuestion,
  database: ThisMachineDatabase
): ApprovalAnswer {
  if (question.door === "local") {
    // The command line reaches this door only for a database on this
    // machine, or for a clean-up wherever its settings reach: it refuses any
    // other run on a database elsewhere before anything is read
    // (`operations/run/cli`). The AI access setting doesn't reach the
    // command line there.
    return approvalAnswerOf(
      decide({
        operation: {
          id: question.operation.id,
          level: question.level,
          effects: question.effects,
        },
        plan: question.plan,
        caller: "local-cli",
        door: "local",
        environment: "local",
        aiAccess: "off",
        locked: false,
        // The stamp is read from the database itself, so it follows the
        // data however it is reached; the address is never trusted for it.
        databaseStamp: database.stamp,
        productionDatabase: database.productionDatabase,
        cleanup: question.cleanup === true,
      }),
      {
        command: question.operation.command,
        level: question.level,
        setting: "off",
      }
    );
  }
  if (
    question.door === "deploy" &&
    question.caller === "deployment" &&
    DEPLOY_DOOR_OPERATIONS.includes(question.operation.id)
  ) {
    return { kind: "run" };
  }
  return {
    kind: "refuse",
    error: approvalsNotAvailable(
      question.operation.command,
      question.level,
      question.door
    ),
  };
}
