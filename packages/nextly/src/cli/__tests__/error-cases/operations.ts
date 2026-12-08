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
  operationPlanChanged,
} from "../../errors/areas/operations";

import type { ErrorCases } from "./types";

export const OPERATION_CASES = {
  OPERATION_DOOR_REFUSED: () =>
    operationDoorRefused(["migrate"], "site", ["local", "deploy"]),
  OPERATION_NEEDS_PERSON: () => operationNeedsPerson(["media", "orphans"]),
  APPROVALS_NOT_AVAILABLE: () =>
    approvalsNotAvailable(["media", "orphans"], "change", "site"),
  OPERATION_PLAN_CHANGED: () =>
    operationPlanChanged(
      ["events", "abandon"],
      "0193b1f4-7c2a-7d3e-9f10-4b5c6d7e8f90"
    ),
} satisfies ErrorCases;
