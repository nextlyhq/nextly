/**
 * The Align grid's identity: one per block or shared style, state and
 * device, so what the grid said after a press under one edit is never said
 * under another.
 *
 * @module align-grid-key
 */

/** What the Style tab edits, as far as the grid's identity reads it. */
type EditedTarget =
  | { readonly kind: "block" }
  | { readonly kind: "shared"; readonly style: { readonly id: string } };

/**
 * The grid's key. Each part is its own field of a JSON tuple, so no id can
 * read as another part: a shared style may be called anything, "block"
 * included, and an id may hold a space.
 */
export function alignGridKey(
  nodeId: string,
  target: EditedTarget,
  state: string,
  device: string
): string {
  return JSON.stringify([
    nodeId,
    target.kind,
    target.kind === "shared" ? target.style.id : null,
    state,
    device,
  ]);
}
