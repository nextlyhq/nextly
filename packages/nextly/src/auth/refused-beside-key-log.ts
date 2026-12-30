/**
 * Says where a call was refused for naming somebody other than an API key's
 * owner inside the key's request, so whoever maintains the site finds it.
 *
 * The refusal reaches whoever sent the request, and a field rule's reaches
 * nobody: the field is left out. The hook or the rule to change is known only
 * where it ran, so it is named there, once for each place rather than for each
 * request. The person and the key are not named: they say nothing about it.
 *
 * @module auth/refused-beside-key-log
 */
import { NextlyError } from "../errors/nextly-error";
import { consoleLogger } from "../shared/types";

import { NAMES_ANOTHER_BESIDE_KEY } from "./caller-scope";

/** The places already named, each once in this process. */
const named = new Set<string>();
/** Refusals a hook was named for, which pass the hooks around it too. */
const placed = new WeakSet<object>();

/**
 * Whether `error` is that refusal. Any value may be thrown, a revoked proxy
 * too, which refuses being looked at: that one is not it, and asking must not
 * take the place of what was thrown.
 */
function isRefusedBesideKey(error: unknown): error is NextlyError {
  try {
    return (
      NextlyError.is(error) &&
      error.logContext?.reason === NAMES_ANOTHER_BESIDE_KEY
    );
  } catch {
    return false;
  }
}

function sayOnce(place: string, what: string): void {
  if (named.has(place)) return;
  named.add(place);
  consoleLogger.warn(`[rbac] ${place} ${what}`);
}

/** Names the hook a refused call was made in: the innermost it passes. */
export function noticeHookRefusedBesideKey(
  error: unknown,
  phase: string,
  collection: string
): void {
  if (!isRefusedBesideKey(error) || placed.has(error)) return;
  placed.add(error);
  sayOnce(
    `The ${phase} hook of "${collection}"`,
    `made a checked call for somebody other than the owner of the API key the ` +
      `request is made with, and the call was refused. Pass the scope the call ` +
      `is made with (authenticatedScope, or actor on the Direct API), or make ` +
      `this call trusted (overrideAccess: true, or as: "system" on a plugin's ` +
      `services).`
  );
}

/** Names the field rule that could not be asked, and whose field is left out. */
export function noticeFieldRuleRefusedBesideKey(
  error: unknown,
  operation: string,
  slug: string,
  field: string | undefined
): void {
  if (!isRefusedBesideKey(error)) return;
  sayOnce(
    field === undefined
      ? `A field ${operation} rule of "${slug}"`
      : `The ${operation} rule of the field "${field}" of "${slug}"`,
    `would be asked of somebody other than the owner of the API key the ` +
      `request is made with, so the field is withheld. Pass the scope the call ` +
      `is made with (authenticatedScope, or actor on the Direct API).`
  );
}

/** Forgets the places named, so a test can watch the first notice again. */
export function clearRefusedBesideKeyNotices(): void {
  named.clear();
}
