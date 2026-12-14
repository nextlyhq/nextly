/**
 * Cases for the refusals of the one path every operation runs through, and of the command line's
 * runner before it. Each is raised through its
 * helper in `cli/errors/areas/operations.ts`, with the values the run path and the approval rules
 * pass it.
 *
 * @module cli/__tests__/error-cases/operations
 */
import {
  approvalsNotAvailable,
  backgroundRunCancelled,
  backgroundRunFailed,
  backgroundRunNotFound,
  backgroundRunStopped,
  operationDoorNotAvailable,
  operationDoorRefused,
  operationLiveDatabaseRefused,
  operationOutsideProject,
  operationNeedsPerson,
  operationNotTrusted,
  operationPlanChanged,
  operationStoppedAtChangedTarget,
} from "../../errors/areas/operations";

import {
  doorLevelRefusal,
  personOnlyRefusal,
} from "../../../domains/command-door/door-level";

import type { ErrorCases } from "./types";

export const OPERATION_CASES = {
  OPERATION_DOOR_REFUSED: () =>
    operationDoorRefused(["migrate"], "site", ["local", "deploy"]),
  OPERATION_NEEDS_PERSON: () => operationNeedsPerson(["media", "orphans"]),
  APPROVALS_NOT_AVAILABLE: () =>
    approvalsNotAvailable(["media", "orphans"], "critical", "site"),
  // As the command door's approval rules refuse an agent pass's change at Read only.
  AI_ACCESS_LEVEL_EXCEEDED: () =>
    doorLevelRefusal("agent-pass", "read-only", {
      command: ["media", "orphans"],
      level: "change",
    }),
  // As the command door's approval rules refuse an agent pass an act kept for a person.
  OPERATION_KEPT_FOR_PERSON: () =>
    personOnlyRefusal("agent-pass", {
      command: ["media", "orphans"],
      personOnly: true,
    }),
  OPERATION_NOT_TRUSTED: () =>
    operationNotTrusted(["media", "orphans"], "maintenance"),
  OPERATION_PLAN_CHANGED: () => operationPlanChanged(["events", "abandon"]),
  OPERATION_STOPPED_AT_CHANGED_TARGET: () =>
    operationStoppedAtChangedTarget(["events", "abandon"]),
  OPERATION_LIVE_DATABASE_REFUSED: () =>
    operationLiveDatabaseRefused(
      ["media", "orphans"],
      "db.example.com:5432/shop · PostgreSQL",
      true
    ),
  OPERATION_DOOR_NOT_AVAILABLE: () =>
    operationDoorNotAvailable(["media", "orphans"]),
  OPERATION_OUTSIDE_PROJECT: () =>
    operationOutsideProject(
      ["media", "orphans"],
      "/srv/projects/shop",
      "/srv/projects/blog"
    ),
  BACKGROUND_RUN_NOT_FOUND: () =>
    backgroundRunNotFound(
      ["jobs", "get"],
      "0b9e3c1e-6f0a-4d7e-9a43-2f1c5d8e7a10"
    ),
  BACKGROUND_RUN_FAILED: () =>
    backgroundRunFailed(
      "0b9e3c1e-6f0a-4d7e-9a43-2f1c5d8e7a10",
      "The storage bucket refused the upload."
    ),
  BACKGROUND_RUN_CANCELLED: () =>
    backgroundRunCancelled("0b9e3c1e-6f0a-4d7e-9a43-2f1c5d8e7a10"),
  BACKGROUND_RUN_STOPPED: () =>
    backgroundRunStopped("0b9e3c1e-6f0a-4d7e-9a43-2f1c5d8e7a10", "paused"),
} satisfies ErrorCases;
