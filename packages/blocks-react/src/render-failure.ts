/**
 * An error that fails the whole render rather than one block: a host's answer that the page must
 * not be drawn now (`NamedQueryHost.failRender`), which no block boundary contains as its
 * placeholder.
 *
 * Kept in a registry rather than written on the error, which may be frozen or shared; the
 * registry is the process's one, so a second copy of this package marks and reads the same.
 *
 * @module render-failure
 */

const REGISTRY = Symbol.for("@nextlyhq/blocks-react/fails-the-render");

function failures(): WeakSet<object> {
  const scope = globalThis as { [REGISTRY]?: WeakSet<object> };
  scope[REGISTRY] ??= new WeakSet();
  return scope[REGISTRY];
}

/**
 * `error`, marked to fail the whole render: the error itself where it is an `Error`, or one over
 * it where it is not.
 */
export function failingTheRender(error: unknown): Error {
  const failure =
    error instanceof Error
      ? error
      : new Error("The render was failed by its host.", { cause: error });
  failures().add(failure);
  return failure;
}

/** Whether `error` fails the whole render (`failingTheRender`). */
function failsTheRender(error: unknown): boolean {
  return typeof error === "object" && error !== null && failures().has(error);
}

/**
 * For a boundary that contains a block's failure: throw `error` on where it fails the whole
 * render (`failingTheRender`), and return for the boundary's own answer otherwise.
 */
export function passRenderFailure(error: unknown): void {
  if (failsTheRender(error)) throw error;
}
