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
} from "../../cli/errors/areas/local-owner";
import {
  operationDoorRefused,
  operationNeedsPerson,
  operationNotTrusted,
} from "../../cli/errors/areas/operations";
import type { CliError } from "../../cli/errors/cli-error";
import type { Door, OperationAccess } from "../definition";
import type { ListedOperation } from "../list";
import {
  DOORS_WITHOUT_PERMISSION,
  mayRunWithoutPermission,
} from "../start-up-checks";

import type { RunCaller } from "./request";

/** The part of an operation its access is decided from. */
type Accessed = Pick<
  ListedOperation,
  "id" | "source" | "command" | "permission" | "effects"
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

/** How the run may reach the site's data, or why it may not run. */
export type AccessAnswer =
  | { readonly kind: "allowed"; readonly access: OperationAccess }
  | { readonly kind: "refused"; readonly error: CliError };

function refused(error: CliError): AccessAnswer {
  return { kind: "refused", error };
}

/**
 * The access a run of `op` through `door`, asked for by `caller`, gets, or
 * the refusal that stops it before anything is read or changed.
 */
export async function accessFor(
  op: Accessed,
  door: Door,
  caller: RunCaller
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
    case "own-data":
      // A plugin reading its own data needs no stored permission, but it
      // still runs as a person, never as no one.
      if (caller.kind !== "person") {
        return refused(operationNeedsPerson(op.command));
      }
      return {
        kind: "allowed",
        access: { kind: "person", person: caller.person },
      };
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
