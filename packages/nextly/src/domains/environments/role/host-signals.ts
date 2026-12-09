/**
 * What a host says about the deploy a site runs in: its role, and the host's
 * own identity for the project.
 *
 * Vercel only, for now. Its system variables, read from Vercel's own
 * documentation on 2026-12-09 ("System environment variables"), all set at
 * build and at run time:
 * - `VERCEL_ENV`: `production`, `preview` or `development` (`vercel dev` and
 *   `vercel env pull`), the last being a person's own machine;
 * - `VERCEL_TARGET_ENV`: the same, or the name of a custom environment, which
 *   is how a project's `staging` environment is told apart from a preview;
 * - `VERCEL_PROJECT_ID`: "The unique identifier for the project".
 *
 * Another host is added here only once its own signals have been checked on
 * the day, so a guess never decides what a site sends.
 *
 * @module domains/environments/role/host-signals
 * @experimental
 */

import type { SiteRole } from "./roles";

/** The process environment, as the rule reads it. */
export type RoleEnvironment = Readonly<Record<string, string | undefined>>;

/** The hosts whose signals are read. */
export type SiteHost = "vercel";

/**
 * The host's own identity for the project a deploy belongs to, where the host
 * gives one: a separate project used as staging has another.
 *
 * @experimental
 */
export interface HostProject {
  host: SiteHost;
  id: string;
}

/** A host's signal for the role: the role, and the setting that said it. */
export interface HostSignal {
  host: SiteHost;
  role: SiteRole;
  /** The variable and value that decided it, as a log line names it. */
  setting: string;
}

/** Each `VERCEL_ENV` value, as the role it means. */
const VERCEL_ENV_ROLES: Readonly<Record<string, SiteRole>> = {
  production: "production",
  preview: "preview",
  development: "local",
};

/** A variable's value, with an empty one read as not set. */
function valueOf(env: RoleEnvironment, name: string): string | undefined {
  const value = env[name];
  return value === undefined || value === "" ? undefined : value;
}

/**
 * The role the host's own signal gives, or undefined where no host this
 * module knows says anything: a custom environment named `staging` is
 * `staging`; otherwise `VERCEL_ENV` decides. A `VERCEL_ENV` this module does
 * not know is no signal, so the next source decides.
 */
export function hostSignalOf(env: RoleEnvironment): HostSignal | undefined {
  if (valueOf(env, "VERCEL_TARGET_ENV") === "staging") {
    return {
      host: "vercel",
      role: "staging",
      setting: "VERCEL_TARGET_ENV=staging",
    };
  }
  const vercelEnv = valueOf(env, "VERCEL_ENV");
  const role =
    vercelEnv !== undefined && Object.hasOwn(VERCEL_ENV_ROLES, vercelEnv)
      ? VERCEL_ENV_ROLES[vercelEnv]
      : undefined;
  return role === undefined || vercelEnv === undefined
    ? undefined
    : { host: "vercel", role, setting: `VERCEL_ENV=${vercelEnv}` };
}

/**
 * The host's identity for this deploy's project, whatever decided the role,
 * or null where the host gives none.
 */
export function hostProjectOf(env: RoleEnvironment): HostProject | null {
  const id = valueOf(env, "VERCEL_PROJECT_ID");
  return id === undefined ? null : { host: "vercel", id };
}
