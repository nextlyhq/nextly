/**
 * What a host says about the deploy a site runs in: its environment, and the
 * host's own identity for the project.
 *
 * Vercel only, for now. Its system variables, read from Vercel's own
 * documentation on 2026-12-09 ("System environment variables"), all set at
 * build and at run time:
 * - `VERCEL_ENV`: `production`, `preview` or `development` (`vercel dev` and
 *   `vercel env pull`), the last being a person's own machine. A preview
 *   deployment, a custom environment's included, is a staging site;
 * - `VERCEL_PROJECT_ID`: "The unique identifier for the project".
 *
 * Another host is added here only once its own signals have been checked on
 * the day, so a guess never decides what a site sends.
 *
 * @module domains/environments/host-signals
 * @experimental
 */

import type { SiteEnvironment } from "./environments";

/** The process's variables, as the rule reads them. */
export type EnvironmentVariables = Readonly<Record<string, string | undefined>>;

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

/** A host's signal: the environment, and the setting that said it. */
export interface HostSignal {
  host: SiteHost;
  environment: SiteEnvironment;
  /** The variable and value that decided it, as a log line names it. */
  setting: string;
}

/**
 * Each `VERCEL_ENV` value, as the environment it means. A preview is staging:
 * a site has no preview environment of its own.
 */
const VERCEL_ENV_ENVIRONMENTS: Readonly<Record<string, SiteEnvironment>> = {
  production: "production",
  preview: "staging",
  development: "local",
};

/** A variable's value, with an empty one read as not set. */
function valueOf(env: EnvironmentVariables, name: string): string | undefined {
  const value = env[name];
  return value === undefined || value === "" ? undefined : value;
}

/**
 * The environment the host's own signal gives, or undefined where no host
 * this module knows says anything. A `VERCEL_ENV` this module does not know
 * is no signal, so the next source decides.
 */
export function hostSignalOf(
  env: EnvironmentVariables
): HostSignal | undefined {
  const vercelEnv = valueOf(env, "VERCEL_ENV");
  if (
    vercelEnv === undefined ||
    !Object.hasOwn(VERCEL_ENV_ENVIRONMENTS, vercelEnv)
  ) {
    return undefined;
  }
  return {
    host: "vercel",
    environment: VERCEL_ENV_ENVIRONMENTS[vercelEnv],
    setting: `VERCEL_ENV=${vercelEnv}`,
  };
}

/**
 * The host's identity for this deploy's project, whatever decided the
 * environment, or null where the host gives none.
 */
export function hostProjectOf(env: EnvironmentVariables): HostProject | null {
  const id = valueOf(env, "VERCEL_PROJECT_ID");
  return id === undefined ? null : { host: "vercel", id };
}
