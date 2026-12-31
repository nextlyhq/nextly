/**
 * Waiting for an element a request is about to draw: a panel opened by the
 * same request, or a group drawn once its read lands, may not be there on
 * the first look.
 *
 * @module admin/editor/shared/when-drawn
 */

/** How many times the element is looked for, 50ms apart: two seconds. */
const TRIES = 40;
const GAP_MS = 50;

/**
 * Calls `found` with the element `find` answers, once it answers one; or,
 * where it never does within the tries, `missing`, if given. The first look
 * is at once, after the current task.
 *
 * Returns a function that stops looking.
 */
export function whenDrawn<TElement extends Element>(
  find: () => TElement | null,
  found: (element: TElement) => void,
  missing?: () => void
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const look = (left: number): void => {
    timer = setTimeout(
      () => {
        if (stopped) return;
        const element = find();
        if (element !== null) {
          found(element);
          return;
        }
        if (left > 1) look(left - 1);
        else missing?.();
      },
      left === TRIES ? 0 : GAP_MS
    );
  };
  look(TRIES);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
