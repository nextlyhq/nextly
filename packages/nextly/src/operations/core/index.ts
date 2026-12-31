/**
 * Core's operations, one registration line per group.
 *
 * Each group lives in its own folder beside this file
 * (`core/<group>/`, such as `core/migrations/`), exports its declarations as
 * one array, and is spread in here on one line. The levels table in
 * `../__tests__/levels-table.ts` holds a row for every operation listed here,
 * so adding one without stating its level, effects and doors fails the tests.
 *
 * @module operations/core
 * @experimental
 */
import type { OperationDefinition } from "../definition";

import { API_KEYS_OPERATIONS } from "./api-keys";
import { APPROVALS_OPERATIONS } from "./approvals";
import { CONTENT_OPERATIONS } from "./content";
import { DISCOVER_OPERATIONS } from "./discover";
import { JOBS_OPERATIONS } from "./jobs";
import { MEDIA_OPERATIONS } from "./media";
import { MIGRATIONS_OPERATIONS } from "./migrations";
import { PLUGINS_OPERATIONS } from "./plugins";
import { SITES_OPERATIONS } from "./sites";
import { TELEMETRY_OPERATIONS } from "./telemetry";
import { UPGRADE_OPERATIONS } from "./upgrade";
import { WORKFLOWS_OPERATIONS } from "./workflows";

export const CORE_OPERATIONS: readonly OperationDefinition[] = [
  ...DISCOVER_OPERATIONS,
  ...JOBS_OPERATIONS,
  ...APPROVALS_OPERATIONS,
  ...API_KEYS_OPERATIONS,
  ...SITES_OPERATIONS,
  ...TELEMETRY_OPERATIONS,
  ...PLUGINS_OPERATIONS,
  ...MEDIA_OPERATIONS,
  ...UPGRADE_OPERATIONS,
  ...MIGRATIONS_OPERATIONS,
  ...CONTENT_OPERATIONS,
  ...WORKFLOWS_OPERATIONS,
];
