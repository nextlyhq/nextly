/**
 * The one place a run's access is decided: as the person who asked, held to
 * their permissions, or, for exactly two kinds of operation, without access
 * checks.
 *
 * Access checks are never off, except:
 * - a `maintenance` operation (bringing the schema up to the code, or a
 *   repair) on the person's machine or in a deploy; and
 * - a `project` operation, which changes only files in the project on the
 *   person's machine, and is given no way to reach the site's data at all.
 *
 * One kind of operation is judged on the run it reads or steers rather than on
 * one stored permission: core's own `jobs.` operations (`background-run`). A
 * person may follow a background run when they hold `manage-background-jobs`,
 * or the permission of the long operation that started it (the run's kind is
 * that operation's ID). Decided here, with the same `holds` every other
 * operation's permission is asked through, from one read of the run's kind,
 * before the operation's own code is called: a run the person may not follow
 * is refused exactly as one that does not exist.
 *
 * Another is judged on whose approval requests it reads: core's own `approvals.` operations
 * (`own-approval-requests`) run as the person, and are handed only the requests of the sign-in the
 * door resolved, so no permission decides which requests are theirs.
 *
 * Another is judged on the collection or Single its input names: core's own `content.` and
 * `trash.` operations (`entity`) need the permission for their action on it, made from the parsed
 * input (`./entity-permission`) and asked of the door (`RunCaller.mayOnEntity`). Someone who lacks
 * it is told which it is, in the same words whether the name exists or not; only someone who holds
 * it learns that a name is none of the site's.
 *
 * And one is judged by the service it reads through: core's own `workflows.` operations that read
 * review state (`review-state`) run as the person or the key that asks, and the workflow service
 * decides, document by document, what that caller may see. Refused here is only an asker who is no
 * one, so nothing of a document, not even that it exists, is told before the service has decided.
 *
 * Both exceptions are core's fixed set by operation ID
 * (`OPERATIONS_WITHOUT_PERMISSION`). Every other operation needs a person,
 * and a stored permission unless it is a plugin's read of its own data. The
 * set and the doors are checked again here, beyond the list's own check when
 * it was assembled: this is where trust is granted, so it does not rely on a
 * declaration having passed that check. Who asks is paired with the door
 * first: a person through any door, no one only on the person's machine, and
 * the deployment only in a deploy.
 *
 * @module operations/run/access
 * @experimental
 */
import {
  actingPersonNotPermitted,
  localOwnerNotSuperAdmin,
  onlySomeEntriesPermitted,
} from "../../cli/errors/areas/local-owner";
import {
  backgroundRunNotFound,
  backgroundRunSteerRefused,
  entityNotFound,
  entityNotNamed,
  operationDoorRefused,
  operationNeedsPerson,
  operationNotTrusted,
} from "../../cli/errors/areas/operations";
import type { CliError } from "../../cli/errors/cli-error";
import type { RunSteerer } from "../../domains/data/runs/run-kinds";
import { NextlyError } from "../../errors/nextly-error";
import type { Door, OperationAccess } from "../definition";
import type { ListedOperation } from "../list";
import { longOperationOf, type FollowedRuns } from "../long/runs";
import {
  DOORS_WITHOUT_PERMISSION,
  isEntityPermissionAction,
  mayBeJudgedOnEntity,
  mayFollowBackgroundRuns,
  mayReadOwnApprovalRequests,
  mayReadReviewState,
  mayRunWithoutPermission,
} from "../start-up-checks";

import { namedEntityOf } from "./entity-permission";
import type { RunCaller } from "./request";

/** The part of an operation its access is decided from. */
type Accessed = Pick<
  ListedOperation,
  "id" | "source" | "command" | "permission" | "effects" | "level"
>;

/**
 * Whether `caller` may ask through `door` at all: a person through any door,
 * no one only on the person's machine (a database with no administrator yet),
 * the deployment only in a deploy, and an asker the door could not settle on
 * none.
 */
function pairedWithDoor(caller: RunCaller, door: Door): boolean {
  if (caller.kind === "none") return door === "local";
  if (caller.kind === "deployment") return door === "deploy";
  // An unresolved asker pairs with no door.
  return caller.kind === "person";
}

/**
 * The stored permission that lets a person follow every background run.
 *
 * @experimental
 */
export const MANAGE_BACKGROUND_JOBS = "manage-background-jobs";

/**
 * What the access step may read to judge a `background-run` operation: a run's kind, and the
 * door's operations, among which the long operation each kind names. Narrow on purpose: the step
 * reads one column and can write nothing.
 *
 * @experimental
 */
export interface AccessRunReads {
  kindOf(id: string): Promise<string | null>;
  readonly operations: readonly ListedOperation[];
  /**
   * Whether `steerer` may steer the run `id`, by its kind's own steer check
   * (`DataRuns.maySteer`). Left out only by a door's check before the site's
   * services start, where no kind is known yet: the run itself asks it.
   */
  maySteer?(id: string, steerer: RunSteerer): Promise<boolean>;
}

/** What a run asks, beyond the operation, the door and who asks: its parsed input, and what it may read. */
export interface AccessSubject {
  readonly input: unknown;
  readonly runs?: AccessRunReads;
}

/**
 * How the run may reach the site's data, or why it may not run. A `background-run` operation's
 * answer also says which runs the person may follow.
 */
export type AccessAnswer =
  | {
      readonly kind: "allowed";
      readonly access: OperationAccess;
      readonly follows?: FollowedRuns;
    }
  | { readonly kind: "refused"; readonly error: CliError };

function refused(error: CliError): AccessAnswer {
  return { kind: "refused", error };
}

/**
 * The access a run of `op` through `door`, asked for by `caller`, gets, or
 * the refusal that stops it before anything is read or changed. One switch on
 * purpose: which kind of permission lets whom through is read in one place.
 */
export async function accessFor(
  op: Accessed,
  door: Door,
  caller: RunCaller,
  subject: AccessSubject = { input: undefined }
): Promise<AccessAnswer> {
  if (!pairedWithDoor(caller, door)) {
    return refused(operationNeedsPerson(op.command));
  }
  const permission = op.permission;
  switch (permission.kind) {
    case "permission": {
      if (caller.kind !== "person") {
        return refused(operationNeedsPerson(op.command));
      }
      if (!(await caller.holds(permission.name))) {
        return refused(
          actingPersonNotPermitted(caller.person.name, op.command.join(" "), [
            permission.name,
          ])
        );
      }
      return {
        kind: "allowed",
        access: { kind: "person", person: caller.person },
      };
    }
    case "background-run":
      return backgroundRunAccess(op, caller, subject);
    case "entity":
      return entityAccess(op, permission.action, caller, subject.input);
    case "own-approval-requests":
      // Read again here, beside the list's check: only core's own `approvals.` operations are
      // handed the caller's requests. They run as the person; which requests are theirs is the
      // sign-in the door hands, never a permission (`run-operation.ts`).
      return mayReadOwnApprovalRequests(op)
        ? asPerson(op, caller)
        : refused(operationNotTrusted(op.command, "own-approval-requests"));
    case "review-state":
      // Read again here, beside the list's check: only core's own `workflows.` operations, whose
      // service judges the caller the handle names, are let through with no permission named.
      return mayReadReviewState(op)
        ? asPerson(op, caller)
        : refused(operationNotTrusted(op.command, "review-state"));
    case "own-data":
      // A plugin reading its own data needs no stored permission, but it
      // still runs as a person, never as no one.
      return asPerson(op, caller);
    case "maintenance":
      if (!mayRunWithoutPermission(op, "maintenance")) {
        return refused(operationNotTrusted(op.command, "maintenance"));
      }
      return maintenanceAccess(op, door, caller, permission.reason);
    case "project":
      // Read again here, beside the list's check, in case a declaration
      // reached the run path some other way.
      if (!mayRunWithoutPermission(op, "project")) {
        return refused(operationNotTrusted(op.command, "project"));
      }
      if (!DOORS_WITHOUT_PERMISSION.project.includes(door)) {
        return refused(
          operationDoorRefused(
            op.command,
            door,
            DOORS_WITHOUT_PERMISSION.project
          )
        );
      }
      return {
        kind: "allowed",
        access: { kind: "project", reason: permission.reason },
      };
    default:
      // A kind no declaration holds once the list has checked it: refused,
      // never trusted, should one reach here another way.
      return refused(operationNeedsPerson(op.command));
  }
}

/**
 * Access as the person who asked, with no stored permission asked: refused to anyone who is not a
 * person, since an operation on the site's data never runs as no one.
 */
function asPerson(op: Accessed, caller: RunCaller): AccessAnswer {
  if (caller.kind !== "person") {
    return refused(operationNeedsPerson(op.command));
  }
  return { kind: "allowed", access: { kind: "person", person: caller.person } };
}

/**
 * The access of an `entity` operation, core's own `content.` and `trash.` operations alone: a
 * person who holds the permission for `action` on the collection or Single `input` names.
 *
 * The door answers it (`mayOnEntity`), in the order that is safe where it is reached from, and
 * every answer is worded here: lacking the permission is one refusal, naming it, whether the site
 * has the name or not. A super-admin holds the permission on any name, so a name the site doesn't
 * have is an answer of its own, and never lets a run through.
 */
async function entityAccess(
  op: Accessed,
  action: unknown,
  caller: RunCaller,
  input: unknown
): Promise<AccessAnswer> {
  // Read again here, beside the list's check, as every kind that grants trust is.
  if (!mayBeJudgedOnEntity(op) || !isEntityPermissionAction(action)) {
    return refused(operationNotTrusted(op.command, "entity"));
  }
  if (caller.kind !== "person") {
    return refused(operationNeedsPerson(op.command));
  }
  const named = namedEntityOf(action, input);
  if ("problem" in named) {
    return refused(entityNotNamed(op.command, named.problem));
  }
  if (caller.mayOnEntity === undefined) {
    // The door's fault, not the person's: it can't say what they may do to the name.
    throw NextlyError.internal({
      logContext: { reason: "door-judges-no-entities", operation: op.id },
    });
  }
  const answer = await caller.mayOnEntity(action, {
    kind: named.kind,
    slug: named.slug,
  });
  switch (answer.kind) {
    case "may":
      return asPerson(op, caller);
    case "not-found":
      return refused(entityNotFound(op.command, named.slug, answer.found));
    case "some-entries":
      return refused(
        onlySomeEntriesPermitted(
          caller.person.name,
          op.command.join(" "),
          named.permission
        )
      );
    default:
      // Lacking the permission, and any answer that is none of these.
      return refused(
        actingPersonNotPermitted(caller.person.name, op.command.join(" "), [
          named.permission,
        ])
      );
  }
}

/**
 * The run ID the input names, or undefined for input that names none (a list of runs). Every
 * operation judged on a run is one of core's `jobs.` operations, and each names its run `id`
 * (`positional: ["id"]`); a new one naming it otherwise would be judged as a list.
 */
function runIdOf(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const id = (input as Record<string, unknown>).id;
  return typeof id === "string" ? id : undefined;
}

/**
 * Whether `caller` may run `long`, and so follow its runs: a person holding its stored permission.
 * A long operation of any other kind is followed only with `manage-background-jobs`.
 */
async function mayRun(
  long: ListedOperation,
  caller: Extract<RunCaller, { kind: "person" }>
): Promise<boolean> {
  return (
    long.permission.kind === "permission" &&
    (await caller.holds(long.permission.name))
  );
}

/**
 * The access of a `background-run` operation, core's own `jobs.` operations alone: a person who
 * holds `manage-background-jobs` follows every run; anyone else follows the runs of the long
 * operations they may run. For the run the input names, its kind is read and judged; for a list,
 * the kinds the person may follow are worked out. Either way through `holds`, as every stored
 * permission is asked.
 *
 * An operation that steers the run it names (any that is not a read: `jobs cancel`, `jobs
 * resume`) then asks the run's kind's own steer check, ON TOP of the follow rule: a person who may
 * follow the run may still be refused its steering, never the other way round, and a kind that
 * declares no check is steered by whoever follows it.
 */
async function backgroundRunAccess(
  op: Accessed,
  caller: RunCaller,
  subject: AccessSubject
): Promise<AccessAnswer> {
  if (!mayFollowBackgroundRuns(op)) {
    return refused(operationNotTrusted(op.command, "background-run"));
  }
  if (caller.kind !== "person") {
    return refused(operationNeedsPerson(op.command));
  }
  const access: OperationAccess = { kind: "person", person: caller.person };
  const id = runIdOf(subject.input);
  const follows: FollowedRuns = (await caller.holds(MANAGE_BACKGROUND_JOBS))
    ? "all"
    : subject.runs === undefined
      ? []
      : id === undefined
        ? await kindsFollowed(subject.runs, caller)
        : await runFollowed(subject.runs, caller, id);
  if (follows === "all" || follows.length > 0) {
    if (
      op.level !== "read" &&
      id !== undefined &&
      !(await maySteerRun(subject.runs, caller, id))
    ) {
      return refused(backgroundRunSteerRefused(op.command, id));
    }
    return { kind: "allowed", access, follows };
  }
  // A run the person may not follow reads as one that does not exist.
  return refused(
    id === undefined
      ? actingPersonNotPermitted(caller.person.name, op.command.join(" "), [
          MANAGE_BACKGROUND_JOBS,
        ])
      : backgroundRunNotFound(op.command, id)
  );
}

/**
 * Whether `caller` may steer the run `id` by its kind's steer check, where the reads can ask it.
 * Reads that can't (a door's check before its services start) leave it to the run, which asks
 * again with the site's run record.
 */
async function maySteerRun(
  runs: AccessRunReads | undefined,
  caller: Extract<RunCaller, { kind: "person" }>,
  id: string
): Promise<boolean> {
  if (runs?.maySteer === undefined) return true;
  return runs.maySteer(id, {
    id: caller.person.id,
    ...(caller.apiKeyId === undefined ? {} : { apiKeyId: caller.apiKeyId }),
    holds: permission => caller.holds(permission),
  });
}

/** The kinds of run `caller` may follow: the IDs of the long operations they may run. */
async function kindsFollowed(
  runs: AccessRunReads,
  caller: Extract<RunCaller, { kind: "person" }>
): Promise<string[]> {
  const follows: string[] = [];
  for (const long of runs.operations.filter(each => each.long)) {
    if (await mayRun(long, caller)) follows.push(long.id);
  }
  return follows;
}

/** The run `id`'s kind, where `caller` may follow it, or none where they may not or it is not there. */
async function runFollowed(
  runs: AccessRunReads,
  caller: Extract<RunCaller, { kind: "person" }>,
  id: string
): Promise<string[]> {
  const kind = await runs.kindOf(id);
  const long =
    kind === null ? undefined : longOperationOf(runs.operations, kind);
  return long !== undefined && (await mayRun(long, caller)) ? [long.id] : [];
}

/**
 * Schema upkeep without access checks, on the person's machine or in a
 * deploy only. On the person's machine an operation that removes or
 * overwrites data runs only as a super-admin once there is a person to act
 * as; while the database has no administrator, it runs as no one, as setup
 * work does.
 */
async function maintenanceAccess(
  op: Accessed,
  door: Door,
  caller: RunCaller,
  reason: string
): Promise<AccessAnswer> {
  if (!DOORS_WITHOUT_PERMISSION.maintenance.includes(door)) {
    return refused(
      operationDoorRefused(
        op.command,
        door,
        DOORS_WITHOUT_PERMISSION.maintenance
      )
    );
  }
  if (caller.kind === "person") {
    if (op.effects.destroys && !(await caller.isSuperAdmin())) {
      return refused(
        localOwnerNotSuperAdmin(caller.person.name, op.command.join(" "))
      );
    }
    return {
      kind: "allowed",
      access: { kind: "maintenance", reason, by: caller.person },
    };
  }
  return {
    kind: "allowed",
    access: {
      kind: "maintenance",
      reason,
      by: caller.kind === "deployment" ? "deployment" : null,
    },
  };
}
