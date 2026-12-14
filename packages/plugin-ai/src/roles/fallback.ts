import { NextlyError } from "@nextlyhq/plugin-sdk";

import type { ResolvedRole, RoleModelTarget } from "./resolve";

/**
 * The failures a fallback answers: the provider answered with an error, or
 * couldn't be reached. Anything else (a refused key, a role with no model, a
 * key missing or unreadable, a task's own error) is the site's to fix, and
 * sending the content to a second provider wouldn't fix it.
 */
const PROVIDER_FAILURES: ReadonlySet<string> = new Set([
  "ai-provider-failed",
  "ai-provider-unreachable",
]);

/** Whether `error` is a provider failing or out of reach. */
function isProviderFailure(error: unknown): boolean {
  if (!NextlyError.is(error)) return false;
  const reason = error.logContext?.["reason"];
  return typeof reason === "string" && PROVIDER_FAILURES.has(reason);
}

/** A call's result and the model that gave it. */
export interface Answered<T> {
  readonly result: T;
  /** The model that answered: the role's own, or its fallback. */
  readonly answeredBy: RoleModelTarget;
  /** Whether the fallback answered, the first provider having failed. */
  readonly fellBack: boolean;
}

/**
 * Calls the role's model, and its fallback only when the first provider
 * fails or can't be reached. With no fallback set, which is the default,
 * the first failure is the answer. When the fallback fails too, its failure
 * is the one thrown: the first was logged by `onFallback`.
 */
export async function withFallback<T>(
  role: ResolvedRole,
  attempt: (target: RoleModelTarget) => Promise<T>,
  onFallback: (failed: RoleModelTarget, fallback: RoleModelTarget) => void
): Promise<Answered<T>> {
  try {
    return { result: await attempt(role), answeredBy: role, fellBack: false };
  } catch (error) {
    const fallback = role.fallback;
    if (fallback === undefined || !isProviderFailure(error)) throw error;
    onFallback(role, fallback);
    return {
      result: await attempt(fallback),
      answeredBy: fallback,
      fellBack: true,
    };
  }
}
