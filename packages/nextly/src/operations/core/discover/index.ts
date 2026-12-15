/**
 * The discovery commands: `nextly commands`, which lists every command a project offers, and
 * `nextly info`, which reports the project's versions, configuration and target.
 *
 * @module operations/core/discover
 * @experimental
 */
import type { OperationDefinition } from "../../definition";

import { commandsListOperation } from "./commands";
import { infoOperation } from "./info";

/** The discovery group, as core's list holds it. */
export const DISCOVER_OPERATIONS: readonly OperationDefinition[] = [
  commandsListOperation,
  infoOperation,
];
