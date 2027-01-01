/**
 * Work that must tell a refusal from a check that could not be answered.
 *
 * A reader that refuses rather than fails takes a role or grant lookup that
 * could not be read for holding nothing, a refusal. A reader that says its
 * answer may be incomplete (the Activity log) runs its checks inside
 * {@link withLookupsThatFail}, and there each such lookup throws instead, so
 * the check it was for goes unanswered. Every other reader keeps refusing as
 * before.
 *
 * Its own module, imported by the permission lookups and the actor alike, so
 * neither reaches the other for it.
 *
 * @module auth/access/lookup-failures
 */
import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Which lookups fail rather than refuse: every one, or the roles alone, for a
 * reader whose answer rests on their roles (a super-admin), whose roles must
 * answer and whose grants a failed read may leave out.
 */
export type LookupsThatFail = "every" | "roles";

/** Set while work runs that must tell a refusal from a failed lookup. */
const failing = new AsyncLocalStorage<LookupsThatFail>();

/**
 * Runs `work` so that a lookup of `which` that cannot be read, inside it,
 * throws rather than counting as holding nothing.
 */
export function withLookupsThatFail<T>(
  work: () => Promise<T>,
  which: LookupsThatFail = "every"
): Promise<T> {
  return failing.run(which, work);
}

/**
 * Whether a `lookup` that could not be read must throw here rather than count
 * as holding nothing.
 */
export function lookupFailureThrows(lookup: "roles" | "grants"): boolean {
  const which = failing.getStore();
  return which === "every" || (which === "roles" && lookup === "roles");
}

/**
 * Whether the work running asked to hear of a check that could not be
 * answered, in either mode: a reader that says its answer may be incomplete.
 * A lookup of what the registry holds, which no caller's roles or grants stand
 * in for, then fails the check it was for rather than refusing it.
 */
export function failedChecksAreHeard(): boolean {
  return failing.getStore() !== undefined;
}
