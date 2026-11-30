/**
 * An edit the placement rule refused, as the editor's store hands it to its
 * host beside the refusal.
 *
 * @module refused-edit
 */
import type { BlockDocument } from "@nextlyhq/blocks-engine";

import type { BuilderOp } from "./op-vocabulary";

/** Apply a group of ops into a history, as the store's `run` does. */
export type ApplyGroup = (
  ops: readonly BuilderOp[],
  into: "undo" | "redo" | "new" | "none"
) => BlockDocument | null;

/**
 * An edit the placement rule refused: its ops, the page they would have
 * made, and a way to apply a different group in its place as one fresh
 * edit, for a refusal that offers to do what was meant another way (a
 * heading's link used for the linked box around it).
 *
 * @experimental Settles with linked containers.
 */
export interface RefusedEdit {
  readonly ops: readonly BuilderOp[];
  readonly result: BlockDocument;
  readonly applyInstead: (ops: readonly BuilderOp[]) => BlockDocument | null;
}

/**
 * An edit's `applyInstead`, through the store's newest `run` as a fresh edit:
 * pressed long after the render that refused it, it folds onto the page as
 * it then stands. Answers null, as a refused edit does, before any `run`.
 */
export function insteadThrough(latest: {
  readonly current: ApplyGroup | null;
}): RefusedEdit["applyInstead"] {
  return ops => latest.current?.(ops, "new") ?? null;
}
