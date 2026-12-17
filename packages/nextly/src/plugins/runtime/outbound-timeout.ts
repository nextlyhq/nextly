/**
 * The rule for how long one `ctx.fetch` request may take, as a manifest
 * declares it in `capabilities.net.timeoutSeconds`.
 *
 * Its own module, importing nothing, so the start's manifest check and the
 * package declaration's reader can read the rule without loading the fetch
 * runtime it bounds.
 *
 * @module plugins/runtime/outbound-timeout
 */

/**
 * How long one request may take, redirects included, when the manifest
 * declares no `capabilities.net.timeoutSeconds`.
 */
export const DEFAULT_TIMEOUT_SECONDS = 30;

/**
 * The longest limit a manifest may declare. A request held this long holds a
 * worker for as long, so a reviewer reading the manifest can count on a bound
 * rather than on whatever the plugin chose.
 */
export const MAX_TIMEOUT_SECONDS = 300;

/**
 * Whether `value` is a limit a manifest may declare: a whole number of seconds
 * from 1 to {@link MAX_TIMEOUT_SECONDS}. The one reading of the rule, which
 * the start's manifest check and the provider building `ctx.fetch` both ask.
 */
export function isOutboundTimeout(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_TIMEOUT_SECONDS
  );
}

/**
 * A declared limit as a refusal names it: a number as it is, anything else by
 * its kind ("as a string", "as a bigint").
 *
 * Never by converting it to text. `120n`, `[120]` and a boxed `120` all read
 * as "120", which looks valid; a string may carry the "; " a reader splits the
 * message on; and an object's own `toString` may throw, which would turn the
 * refusal into an unrelated error.
 */
export function describedTimeout(value: unknown): string {
  if (typeof value === "number") {
    return Object.is(value, -0) ? "-0" : String(value);
  }
  if (value === null) return "as null";
  if (Array.isArray(value)) return "as an array";
  const kind = typeof value;
  const article = kind === "object" || kind === "undefined" ? "an" : "a";
  return `as ${article} ${kind}`;
}
