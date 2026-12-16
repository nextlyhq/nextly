/**
 * The kinds of data run core can run.
 *
 * One list, so "which runs can this installation take" has one answer, the
 * way every built-in job type is registered in one place. Each kind is added
 * here as it is built (backups, restores, imports, ...); until then the list
 * is empty and no run can be started on a site.
 *
 * @module domains/data/runs/core-run-kinds
 */

import { RunKindRegistry, type AnyRunKind } from "./run-kinds";

const CORE_RUN_KINDS: readonly AnyRunKind[] = [];

/** A registry holding core's run kinds. */
export function coreRunKinds(): RunKindRegistry {
  const registry = new RunKindRegistry();
  for (const kind of CORE_RUN_KINDS) registry.register(kind);
  return registry;
}
