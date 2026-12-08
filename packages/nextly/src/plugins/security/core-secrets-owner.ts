/**
 * The owner core's own one-purpose secrets are kept under, as a context built for no plugin uses
 * them: a first administrator's sign-in link among them. No plugin may take the name
 * (`plugins/validate-names`). A module of its own, so the boot check that reads it loads nothing
 * more.
 *
 * @module plugins/security/core-secrets-owner
 */
export const CORE_SECRETS_OWNER = "nextly";
