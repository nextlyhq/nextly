/**
 * The hand-off to the Activity log: one row for each run of an operation
 * that is not a read, refusals included, naming the operation, the plan, how
 * the run ended and its level; and for a door reached with a credential,
 * one for every run, reads included, naming the credential as well
 * (`siteActivityLogFor`).
 *
 * The run path decides when a row is written and what it says; a door hands
 * it the way to write one (`OperationRunActivity`), so a test can stand in
 * for the database. Rows are filed as settings rows under their own
 * namespace, `operation-runs`, read by whoever may read the site's settings.
 * The door a run came through is the row's attribution, never a fact of its
 * own, spelled as every row spells doors (`ATTRIBUTION_DOOR_OF`).
 *
 * Names, never values: a row carries no input and nothing the plan read.
 *
 * @module operations/run/activity
 * @experimental
 */
import type {
  ActorAttribution,
  AttributionDoor,
} from "../../domains/audit/attribution";
import type { Door, RiskLevel, RunPerson } from "../definition";

/**
 * The activity-log `collection` operation runs are filed under.
 *
 * @experimental
 */
export const OPERATION_RUN_ACTIVITY_COLLECTION = "operation-runs";

/**
 * How a run ended, as its row says it:
 * - `done`: it ran;
 * - `refused`: refused before it changed anything: the input, the door, the
 *   person's permission or the approval rules;
 * - `out-of-date`: its target changed since its plan was made;
 * - `held`: waiting for a person's approval;
 * - `failed`: it went wrong while planning or running.
 *
 * @experimental
 */
export type OperationRunActivityOutcome =
  | "done"
  | "refused"
  | "out-of-date"
  | "held"
  | "failed";

/**
 * One run's row, as the run path hands it over.
 *
 * @experimental
 */
export interface OperationRunRow {
  readonly operation: {
    readonly id: string;
    readonly command: readonly string[];
  };
  readonly door: Door;
  /** Who asked: a row names a person, and only a person's run gets one. */
  readonly person: RunPerson;
  /**
   * The latest plan's ID: the run's own, or for `out-of-date` the fresh one
   * made against what is there now, where making it succeeded. Null for a
   * run refused before it was planned.
   */
  readonly plan: string | null;
  readonly outcome: OperationRunActivityOutcome;
  /**
   * The run's level: that of the plan it went ahead on, else its latest
   * plan's, else the declared one where no plan was made.
   */
  readonly level: RiskLevel;
  /** For a run that did not end `done` or `held`: the error's code, never its text. */
  readonly reason: string | null;
  /**
   * For a `held` run: the approval request it waits in, by its id, so the row
   * leads to the request a person decides. Each operation of a plan held as one
   * request names that one request.
   */
  readonly request?: string;
}

/**
 * How a door writes a run's row.
 *
 * @experimental
 */
export interface OperationRunActivity {
  /** Writes one run's row, once the run has ended. Throws when it can't. */
  record(row: OperationRunRow): Promise<void>;
  /**
   * Whether a read gets a row too. Left out, it gets none: a door on the
   * person's own machine records what changed. A door a credential reaches
   * from elsewhere records every call, reads included.
   */
  readonly recordsReads?: boolean;
}

/**
 * The credential a door's call came with, as its row names it beside the
 * person: its kind and its own id, and the agent for a call an agent made.
 * Ids and names only, never the value that authenticates it.
 *
 * @experimental
 */
export interface OperationRunCredential {
  /** Its kind, a short fact: `cli-sign-in`, `agent-pass`, `agent-key` or `api-key`. */
  readonly kind: string;
  /** The credential's own id. */
  readonly id: string;
  /** The agent that made the call, and its session. */
  readonly agent?: { readonly name: string; readonly sessionId?: string };
  /**
   * The approval the call runs under: present only for the server's run of a
   * request its person approved on the approval page, so the row says which
   * request, who approved it and where.
   */
  readonly approval?: ActorAttribution["approval"];
}

/**
 * Each door as an Activity log row's attribution spells it: the site's
 * command door is `command` there, the chat door `chat-app`. Typed by both
 * lists, so a door added to either without its spelling here fails to
 * compile.
 *
 * @experimental
 */
export const ATTRIBUTION_DOOR_OF: Readonly<Record<Door, AttributionDoor>> =
  Object.freeze({
    local: "local",
    deploy: "deploy",
    site: "command",
    chat: "chat-app",
  });

/**
 * Writes `row` to the site's Activity log, through the settings seam, as
 * its own row, naming `credential` where the call came with one. A read is
 * recorded as a read, so an agent's reads are filed together; any other
 * level as a run. Throws when it can't be written, so the run path can
 * report that. What writes it is loaded with the first row, so project work,
 * which is given none, loads nothing of the site's record.
 */
async function recordOperationRun(
  row: OperationRunRow,
  credential?: OperationRunCredential
): Promise<void> {
  const { recordSettingsActivity } = await import(
    "../../domains/audit/record-settings-activity"
  );
  await recordSettingsActivity({
    // A run, as every run row records one: its own row, which an export
    // names "Ran". A read is recorded only where a door asks for reads.
    action: row.level === "read" ? "read" : "run",
    collection: OPERATION_RUN_ACTIVITY_COLLECTION,
    entityId: row.operation.id,
    entityTitle: row.operation.command.join(" "),
    metadata: {
      operation: row.operation.id,
      plan: row.plan,
      outcome: row.outcome,
      level: row.level,
      ...(row.reason === null ? {} : { reason: row.reason }),
      ...(row.request === undefined ? {} : { request: row.request }),
      ...(credential === undefined ? {} : { credential: credential.kind }),
    },
    actor: {
      type: "user",
      id: row.person.id,
      attribution: {
        door: ATTRIBUTION_DOOR_OF[row.door],
        ...(credential === undefined
          ? {}
          : {
              credentialId: credential.id,
              ...(credential.agent === undefined
                ? {}
                : { agent: credential.agent }),
              ...(credential.approval === undefined
                ? {}
                : { approval: credential.approval }),
            }),
      },
    },
    // Always its own row: never counted into a system run, and never
    // dropped for want of an actor or of the activity log.
    required: true,
  });
}

/**
 * The site's own Activity log, as a door hands the run path the way to
 * write a run's row: every door that reaches the site's database writes
 * there.
 *
 * @experimental
 */
export const SITE_ACTIVITY_LOG: OperationRunActivity = Object.freeze({
  record: recordOperationRun,
});

/**
 * The site's own Activity log as a door reached with a credential writes to
 * it: every run, reads included, each row naming `credential` beside the
 * person.
 *
 * @experimental
 */
export function siteActivityLogFor(
  credential: OperationRunCredential
): OperationRunActivity {
  return Object.freeze({
    recordsReads: true,
    record: (row: OperationRunRow) => recordOperationRun(row, credential),
  });
}
