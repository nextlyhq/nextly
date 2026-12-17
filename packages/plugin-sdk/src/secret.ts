/**
 * `Secret`, `secret` and `isSecret`, from core.
 *
 * Core keeps the class because core makes values of it too: what
 * `ctx.security.sealed.open` answers is a `Secret`. One class, re-exported
 * here, so `isSecret` is true for those values and for a plugin's own
 * `secret(...)` alike; a copy kept here would answer false for core's.
 */
export { Secret, secret, isSecret } from "nextly";
