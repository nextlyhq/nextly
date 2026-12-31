/**
 * What a refused Direct API or plugin service call tells the server code that
 * made it, when the call relied on the default that used to trust it.
 *
 * A call that names no person and asks for no access now runs as a site
 * visitor. Where that refuses work the old trusted default let through, the
 * generic refusal alone reads as a bug in the site. The thrown error's message
 * and its log message name the fix and the upgrade guide instead. Its public
 * message, code and data are the refusal's own, so what a visitor is answered
 * with over REST stays generic.
 */
import { NextlyError } from "../errors/nextly-error";

import type { DirectAPIConfig } from "./types/index";

/** The upgrade guide's section on calls being checked by default. */
const CHECKED_BY_DEFAULT_GUIDE =
  "https://nextlyhq.com/docs/guides/upgrading#server-calls-are-checked-by-default";

/** What a refused Direct API call that relied on the old default is told. */
const CHECKED_BY_DEFAULT_GUIDANCE =
  "This call names no `user` and asks for no access, so it now runs as a site visitor, and it was refused. " +
  "Server code that must bypass access rules passes `overrideAccess: true`; code that acts for a person passes `user`. " +
  `See ${CHECKED_BY_DEFAULT_GUIDE}`;

/** What a refused plugin service call that relied on the old default is told. */
const SERVICE_CHECKED_BY_DEFAULT_GUIDANCE =
  "This plugin service call names no `as` and no `user`, so it now runs as a site visitor, and it was refused. " +
  'A call that must bypass access rules passes `{ as: "system" }`; one that acts for a person passes `{ user }`. ' +
  `See ${CHECKED_BY_DEFAULT_GUIDE}`;

/** The refusals a visitor's call is answered with. */
const REFUSALS: ReadonlySet<string> = new Set(["AUTH_REQUIRED", "FORBIDDEN"]);

/** The `logContext` key that marks a refusal already given the guidance. */
const GUIDED = "checkedByDefault";

/** The options a call names who it is made as, or how it is checked, with. */
const CALLER_KEYS = [
  "overrideAccess",
  "user",
  "actor",
  "principal",
  "fieldAccessUser",
] as const;

/**
 * Whether a call relied on the default: none of its option objects names a
 * person, a key scope, a principal or an access setting, and the instance
 * names no person and is not trusted. An `overrideAccess: undefined` counts
 * as none, as the call reads it. The instance's own `overrideAccess: false`
 * is its default rather than a choice, so it does not count.
 */
function reliesOnCheckedDefault(
  defaults: DirectAPIConfig,
  args: readonly unknown[]
): boolean {
  const named = (options: unknown): boolean =>
    typeof options === "object" &&
    options !== null &&
    CALLER_KEYS.some(
      key => (options as Record<string, unknown>)[key] !== undefined
    );
  const { overrideAccess, ...person } = defaults;
  return overrideAccess !== true && !named(person) && !args.some(named);
}

/**
 * Whether a plugin service call relied on the default: its options name no
 * `as`, no `user` and no principal.
 */
function serviceReliesOnCheckedDefault(
  opts: { as?: unknown; user?: unknown; principal?: unknown } | undefined
): boolean {
  return (
    opts?.as === undefined &&
    opts?.user === undefined &&
    opts?.principal === undefined
  );
}

/**
 * `error`, given `guidance` where it is a visitor's refusal not yet given it;
 * any other error as it is. The caller decides that the call relied on the
 * default.
 */
function withCheckedByDefaultGuidance(
  error: unknown,
  guidance: string
): unknown {
  if (
    !NextlyError.is(error) ||
    !REFUSALS.has(error.code) ||
    error.logContext?.[GUIDED] === true
  ) {
    return error;
  }
  const guided = new NextlyError({
    code: error.code,
    statusCode: error.statusCode,
    publicMessage: error.publicMessage,
    publicData: error.publicData,
    messageKey: error.messageKey,
    logMessage: error.logMessage
      ? `${error.logMessage}. ${guidance}`
      : guidance,
    logContext: { ...error.logContext, [GUIDED]: true },
    cause: error,
  });
  // Server code reads `message`; the wire reads only `publicMessage`.
  guided.message = `${error.publicMessage} ${guidance}`;
  return guided;
}

/** A Direct API call's `run`, whose refusal is given the guidance where the call relied on the default. */
export async function guidedOnRefusal<R>(
  defaults: DirectAPIConfig,
  args: readonly unknown[],
  run: () => Promise<R>
): Promise<R> {
  try {
    return await run();
  } catch (error) {
    throw reliesOnCheckedDefault(defaults, args)
      ? withCheckedByDefaultGuidance(error, CHECKED_BY_DEFAULT_GUIDANCE)
      : error;
  }
}

/** A plugin service call's `run`, whose refusal is given the guidance where its options relied on the default. */
export async function serviceGuidedOnRefusal<R>(
  opts: { as?: unknown; user?: unknown; principal?: unknown } | undefined,
  run: () => Promise<R>
): Promise<R> {
  try {
    return await run();
  } catch (error) {
    throw serviceReliesOnCheckedDefault(opts)
      ? withCheckedByDefaultGuidance(error, SERVICE_CHECKED_BY_DEFAULT_GUIDANCE)
      : error;
  }
}
