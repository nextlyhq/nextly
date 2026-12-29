/**
 * Reading OAuth parameters, by the two rules the standard gives for every
 * endpoint (RFC 6749 §3.1, §3.2): one sent without a value counts as not
 * sent, and one sent twice makes the request invalid.
 *
 * @module oauth/sign-in/parameters
 */

/** One parameter: its value, or why it has none to use. */
export type Parameter =
  | { readonly sent: true; readonly value: string }
  | { readonly sent: false; readonly repeated: boolean };

/** The parameter `name` of `params`. */
export function parameter(params: URLSearchParams, name: string): Parameter {
  const [value, ...more] = params.getAll(name);
  if (more.length > 0) return { sent: false, repeated: true };
  return value === undefined || value === ""
    ? { sent: false, repeated: false }
    : { sent: true, value };
}
