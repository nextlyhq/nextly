/**
 * Who ends a run on Ctrl+C.
 *
 * Node ends a process on SIGINT only while nothing listens for it, and then
 * with no `exit` event, so nothing could be sent. Usage data listens for the
 * whole run instead, and ends the run as Node would have, through
 * `process.exit(130)`, so its closing event still goes. Its listener, and any
 * other that ends the run only when nothing else handles the interrupt, is
 * marked here: such a listener ends the run only while every listener is
 * marked, and leaves it to the others (a schema lock letting go, a process
 * the command started being stopped) otherwise.
 *
 * Imports nothing, so a command can mark its listener without loading usage
 * data.
 *
 * @module cli/usage-data/interrupt
 */

const ENDS_RUN_WHEN_ALONE: unique symbol = Symbol.for(
  "nextly.cli.endsRunWhenAlone"
);

type Listener = (...args: never[]) => unknown;

/** Marks `listener` as one that ends the run only when nothing else handles the interrupt. */
export function endsRunWhenAlone<F extends Listener>(listener: F): F {
  Object.defineProperty(listener, ENDS_RUN_WHEN_ALONE, { value: true });
  return listener;
}

/** Whether every SIGINT listener now is one `endsRunWhenAlone` marked. */
export function nothingElseHandlesInterrupt(): boolean {
  return process
    .listeners("SIGINT")
    .every(listener => Object.hasOwn(listener, ENDS_RUN_WHEN_ALONE));
}
