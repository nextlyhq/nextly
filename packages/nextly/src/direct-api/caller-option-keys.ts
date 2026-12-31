/**
 * The options of a Direct API call that carry its caller, in a module of their
 * own that imports nothing, so a check of them loads nothing of the Direct API.
 *
 * @module direct-api/caller-option-keys
 */

/**
 * Every option of a Direct API call that says who is calling, under which
 * key, as which plugin person or account, with which roles, or with what
 * trust: the keys `accessOptions` and `suppliedByCall` read for a call's
 * access, and those a namespace reads for the account it acts for
 * (`principal`, `userId`, `userRoles`, `apiKeyId`, `authenticatedScope`),
 * which it reads only through `ownCallerOption`. The one list of them: a
 * handle that names its caller itself refuses a call carrying any of these.
 *
 * @experimental
 */
export const CALLER_OPTION_KEYS = Object.freeze([
  "user",
  "overrideAccess",
  "enforceFieldAccess",
  "fieldAccessUser",
  "trusted",
  "actor",
  "request",
  "principal",
  "userId",
  "userRoles",
  "apiKeyId",
  "authenticatedScope",
] as const);

/** One of the options that carry a caller (`CALLER_OPTION_KEYS`). */
export type CallerOptionKey = (typeof CALLER_OPTION_KEYS)[number];
