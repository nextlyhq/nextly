/**
 * The one JSON document a run writes under `--json`.
 *
 * Every command's document has the same envelope: the result's shape and its version, the command
 * and Nextly's version, the operation, whether the run succeeded and its exit code, where it ran
 * and as whom, the environment of the site it worked on and whether that site is held, its result, its plan, approval, background job and page where it has them, whether
 * the person declined it at the terminal, and its errors and warnings in the CLI's error shape. Every key is always present, an absent fact null,
 * so a reader never has to tell a missing key from a renamed one. A field is never removed or
 * given a new meaning without a new version of the result's shape.
 *
 * @module cli/render/json-document
 * @experimental
 */
import type { SiteEnvironment } from "../../domains/environments/environments";
import type {
  Door,
  OperationDefinition,
  RiskLevel,
} from "../../operations/definition";
import { getCoreVersion } from "../../plugins/core-version";
import type { DatabasePlace } from "../../shared/lib/database-place";
import { databaseText, type DatabaseTarget } from "../database-target";
import { problemsIn, type ContentProblem } from "../errors/areas/content";
import { toCliError } from "../errors/from-thrown";
import { cliErrorDocsUrl } from "../errors/registry";
import { recordRunErrorCode } from "../usage-data/run-error";

import { documentSchemaOf } from "./document-schema";

/** An error or a warning, in the CLI's error shape. */
export interface DocumentProblem {
  code: string;
  /** What happened, in one plain sentence. */
  message: string;
  cause: string | null;
  next: string | null;
  docs: string | null;
  /** What is wrong with the values given for a content save, by place; only on such an error. */
  problems?: readonly ContentProblem[];
}

/**
 * Where a run happened: the door it came through, then the database it used, as the run's target
 * line names it (never a user name, a password or a query parameter) and whether that database is
 * on this machine, or the saved site it reached and that site's role.
 */
export interface DocumentTarget {
  door: Door;
  /** The database as the target line names it: `<target> · <dialect>`. */
  database?: string;
  place?: DatabasePlace;
  site?: { name: string; role: string };
}

/** Who a run acted as: the person, and the agent acting for them where one did. */
export interface DocumentActor {
  person: string | null;
  agent?: string;
}

/**
 * The document's `target` for a run through `door` on `database` (the run's own, from
 * `runDatabaseTarget`): the database in the words its line prints, never a credential, and whether
 * it is on this machine. A run with no database named, or none known, gives the door alone.
 */
export function documentTargetOf(
  door: Door,
  database: Readonly<DatabaseTarget> | undefined
): DocumentTarget {
  if (database === undefined || database.kind === "none") return { door };
  return { door, database: databaseText(database), place: database.place };
}

/** A run's plan, for a dry run or a plan refused because its target changed. */
export interface DocumentPlan {
  id: string;
  /** A digest of the target the plan was made against, re-read before it runs. */
  fingerprint: string;
  level: RiskLevel;
  /** What it would do, one line each. */
  steps: readonly string[];
}

/** Where an approval request stands, as the approval page shows it. */
export type ApprovalState =
  | "waiting"
  | "approved"
  | "refused"
  | "withdrawn"
  | "expired"
  | "out of date"
  | "ran"
  | "failed";

/** A run waiting for a person's approval (exit 5): the request and where to give it. */
export interface DocumentApproval {
  id: string;
  /** The approval page for this request. */
  link: string;
  /** When the request ends unanswered, as an ISO 8601 time. */
  expiresAt: string;
  state: ApprovalState;
  /** What it asks, in one line, where the site sent it. */
  summary?: string;
}

/** A long operation's background run. */
export interface DocumentJob {
  id: string;
  /**
   * The run's state, as its record names it: `done`, `failed` and `cancelled` end a run, and the
   * others (`queued`, `running`, `paused`, `waiting_for_approval`) mean it is not over.
   */
  state:
    | "running"
    | "done"
    | "failed"
    | "queued"
    | "paused"
    | "waiting_for_approval"
    | "cancelled";
  /** How far along it is, from 0 to 1, where the run can tell. */
  progress: number | null;
}

/** A list's page, as the JSON document's `page` carries it: for lists only, null otherwise. */
export interface ListPage {
  /** How many items the whole list holds, where the reader may know; null where it is not counted. */
  total: number | null;
  /** The most a page holds. */
  limit: number;
  /** The cursor to pass as `--after` for the next page; null on the last page. */
  next: string | null;
  /** Whether the byte cap ended this page before `limit` items. */
  truncated: boolean;
}

/**
 * What a run reports, for its document and its text: its exit code and result, then what it has
 * of the rest. Errors and warnings are what was thrown or raised, read into the error shape here.
 */
export interface RunOutcome<Result> {
  exitCode: number;
  result: Result | null;
  errors?: readonly unknown[];
  warnings?: readonly unknown[];
  target?: DocumentTarget;
  actor?: DocumentActor;
  /** The environment of the site the run worked on, where the run knows it. */
  environment?: SiteEnvironment | null;
  /** Whether that site is held, where the run knows it. */
  held?: boolean | null;
  plan?: DocumentPlan;
  approval?: DocumentApproval;
  job?: DocumentJob;
  page?: ListPage;
  /** The person answered no to the run's question at the terminal, so nothing was sent to run. */
  declined?: boolean;
}

export interface JsonDocument<Result> {
  /** `nextly.<operation id>/<version>`: the result's shape and its version. */
  schema: string;
  /** The command words as typed, the new ones when an old name was used. */
  command: string;
  nextlyVersion: string;
  /** The operation's ID. */
  operation: string;
  /** Whether the run ended 0: a check's findings and a wait for approval are not ok. */
  ok: boolean;
  /** The process's own exit code. */
  exitCode: number;
  target: DocumentTarget | null;
  actor: DocumentActor | null;
  /**
   * The environment of the site the run worked on: on a saved site, the one the site says it is
   * in; on this machine, the one its database is stamped with. Null where the run can't know it: an
   * older site that does not say, an unstamped database, or work that reaches no site.
   */
  environment: SiteEnvironment | null;
  /**
   * Whether that site is held: as the site says, or on this machine as the site would be by the
   * rule it starts with. Null where the run can't know it.
   */
  held: boolean | null;
  result: Result | null;
  plan: DocumentPlan | null;
  approval: DocumentApproval | null;
  job: DocumentJob | null;
  page: ListPage | null;
  /**
   * Whether the person answered no to the run's question at the terminal (a run on a live site
   * asks before a change), so nothing was sent to run: true tells a declined run from one that
   * failed or was refused, which both end with `ok` false too. False for every run not declined,
   * a run never asked included.
   */
  declined: boolean;
  errors: DocumentProblem[];
  warnings: DocumentProblem[];
}

// One home for the result shape's name, which the program also reads before any code loads.
export { documentSchemaOf };

/**
 * Anything thrown, in the CLI's error shape: read as the CLI reads it for the terminal
 * (`toCliError`), so a document and the text name the same code, cause, next action and page.
 * Only the parts a person is shown; the internal context `--verbose` prints is never in it.
 */
export function documentProblemOf(error: unknown): DocumentProblem {
  const cliError = toCliError(error);
  const problems = problemsIn(cliError);
  return {
    code: cliError.code,
    message: cliError.what,
    cause: cliError.why.length > 0 ? cliError.why : null,
    next: cliError.next.length > 0 ? cliError.next : null,
    docs: cliErrorDocsUrl(cliError.code),
    ...(problems.length === 0 ? {} : { problems }),
  };
}

/** The document of a run of `operation`, typed as `command`, that ended with `outcome`. */
export function documentOf<Result>(args: {
  operation: Pick<OperationDefinition, "id" | "version">;
  command: readonly string[];
  outcome: RunOutcome<Result>;
}): JsonDocument<Result> {
  const { operation, command, outcome } = args;
  const errors = (outcome.errors ?? []).map(documentProblemOf);
  // The code of the error the run ended on goes with its usage data, as the text shape's would.
  const ended = errors[0];
  if (ended !== undefined) recordRunErrorCode(ended.code);
  return {
    schema: documentSchemaOf(operation),
    command: command.join(" "),
    nextlyVersion: getCoreVersion(),
    operation: operation.id,
    ok: outcome.exitCode === 0,
    exitCode: outcome.exitCode,
    target: outcome.target ?? null,
    actor: outcome.actor ?? null,
    environment: outcome.environment ?? null,
    held: outcome.held ?? null,
    result: outcome.result,
    plan: outcome.plan ?? null,
    approval: outcome.approval ?? null,
    job: outcome.job ?? null,
    page: outcome.page ?? null,
    declined: outcome.declined === true,
    errors,
    warnings: (outcome.warnings ?? []).map(documentProblemOf),
  };
}
