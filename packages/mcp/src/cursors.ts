/**
 * Opaque cursors for list tools.
 *
 * An operation pages with a cursor of its own (`page.next`, taken back as
 * `after`). The adapter wraps it in a token that also names the tool and a
 * fingerprint of the call's other inputs, so a cursor from one list can't be
 * sent to another tool, or with different filters, and silently answer with
 * the wrong page. The token is opaque to agents by contract, not by
 * encryption: the operation still checks the cursor it is given, as it does
 * one typed on the command line.
 *
 * @module cursors
 * @experimental
 */
import { createHash } from "node:crypto";

import { AFTER_KEY, FORMAT_KEY, LIMIT_KEY } from "./schemas";

/**
 * Inputs that may change from one page to the next: the page size, the
 * cursor itself, the answer's format and the field choice.
 */
const PAGE_FREE_KEYS: ReadonlySet<string> = new Set([
  LIMIT_KEY,
  AFTER_KEY,
  FORMAT_KEY,
  "fields",
]);

/**
 * `value` as JSON text with each object's keys sorted and unset ones left out,
 * so two equal inputs always give the same text.
 */
function sortedJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry))
      return entry;
    const keys = Object.keys(entry).sort();
    return Object.fromEntries(
      keys.map(key => [key, (entry as Record<string, unknown>)[key]])
    );
  });
}

/** A short fingerprint of the inputs that must stay the same across pages. */
function queryFingerprint(input: Readonly<Record<string, unknown>>): string {
  // Built from entries rather than by assignment, so an input named
  // `__proto__` (which a parsed JSON call can carry) is fingerprinted like any
  // other instead of setting the copy's prototype and dropping out.
  const query = Object.fromEntries(
    Object.entries(input).filter(([key]) => !PAGE_FREE_KEYS.has(key))
  );
  return createHash("sha256")
    .update(sortedJson(query))
    .digest("base64url")
    .slice(0, 22);
}

interface CursorBody {
  readonly v: 1;
  readonly t: string;
  readonly q: string;
  readonly n: string;
}

function isCursorBody(value: unknown): value is CursorBody {
  if (typeof value !== "object" || value === null) return false;
  const body = value as Record<string, unknown>;
  return (
    body.v === 1 &&
    typeof body.t === "string" &&
    typeof body.q === "string" &&
    typeof body.n === "string"
  );
}

/** The token an answer hands out for the operation's cursor `next`. */
export function encodeCursor(
  tool: string,
  input: Readonly<Record<string, unknown>>,
  next: string
): string {
  const body: CursorBody = {
    v: 1,
    t: tool,
    q: queryFingerprint(input),
    n: next,
  };
  return Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
}

/** Why a cursor was refused, in a phrase that follows "The cursor". */
export type CursorProblem =
  | "is not one this server issued"
  | "belongs to another tool"
  | "was issued for different inputs";

/**
 * The operation's cursor inside `token`, or why the token can't be used for
 * this call: it is not one of ours, or it came from another tool or from a
 * call with other inputs.
 */
export function decodeCursor(
  token: string,
  tool: string,
  input: Readonly<Record<string, unknown>>
): { readonly next: string } | { readonly problem: CursorProblem } {
  let body: unknown;
  try {
    body = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
  } catch {
    return { problem: "is not one this server issued" };
  }
  if (!isCursorBody(body)) return { problem: "is not one this server issued" };
  if (body.t !== tool) return { problem: "belongs to another tool" };
  if (body.q !== queryFingerprint(input)) {
    return { problem: "was issued for different inputs" };
  }
  return { next: body.n };
}
