/**
 * Cases for the refusals of the one path every operation runs through. Each is raised through its
 * helper in `cli/errors/areas/operations.ts`, with the values the run path and the approval rules
 * pass it.
 *
 * @module cli/__tests__/error-cases/operations
 */
import {
  approvalsNotAvailable,
  operationDoorRefused,
  operationNeedsPerson,
  operationNotTrusted,
  operationPlanChanged,
  operationStoppedAtChangedTarget,
} from "../../errors/areas/operations";

import type { ErrorCases } from "./types";

export const OPERATION_CASES = {
  OPERATION_DOOR_REFUSED: () =>
    operationDoorRefused(["migrate"], "site", ["local", "deploy"]),
  OPERATION_NEEDS_PERSON: () => operationNeedsPerson(["media", "orphans"]),
  APPROVALS_NOT_AVAILABLE: () =>
    approvalsNotAvailable(["media", "orphans"], "change", "site"),
  OPERATION_NOT_TRUSTED: () =>
    operationNotTrusted(["media", "orphans"], "maintenance"),
  OPERATION_PLAN_CHANGED: () => operationPlanChanged(["events", "abandon"]),
  OPERATION_STOPPED_AT_CHANGED_TARGET: () =>
    operationStoppedAtChangedTarget(["events", "abandon"]),
} satisfies ErrorCases;
