/**
 * Nextly's debug switch: `DEBUG=1` or `DEBUG=true`. The command line reads it
 * as `--verbose` for the error it reports, and the fallback console logger
 * writes its debug lines only while it is on. Any other value, such as the
 * namespace list another tool's `debug` package reads (`DEBUG=express:*`), is
 * off.
 *
 * @module shared/lib/debug-switch
 */

/**
 * Whether the debug switch is on. Read at each call, so a switch set after
 * start-up, as a test sets it, counts; where there is no `process`, as in a
 * browser bundle, it is off.
 */
export function debugSwitchOn(): boolean {
  if (typeof process === "undefined") return false;
  const value = process.env.DEBUG;
  return value === "1" || value === "true";
}
