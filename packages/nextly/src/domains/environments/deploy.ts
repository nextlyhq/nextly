/**
 * The environment this deploy gives, read from the process alone: the part of
 * the environment service's decision that needs no database.
 *
 * The rule (`rule.ts`) reads `NEXTLY_ENV`, the host's signal, where the
 * database's address points and the run mode; the database's stamp decides
 * only whether the site is held. So what a request is answered with by
 * environment is known before Nextly starts, and without it: the site's Proxy
 * asks here (on a site whose plugins give it no handler it never starts
 * Nextly), and so do the robots and sitemap helpers, which have no config to
 * start with.
 *
 * The environment service decides from the same inputs
 * ({@link ruleInputsOfThisProcess}), so the two never disagree about one
 * process. Read-only, as the service is.
 *
 * @module domains/environments/deploy
 * @experimental
 */

import { isProductionStart } from "../../init/production-start";
import { appDatabaseUrl } from "../../shared/lib/database-url";

import { safetyDefaultsFor, type SearchDefault } from "./defaults";
import type { SiteEnvironment } from "./environments";
import { decideEnvironment, type EnvironmentRuleInput } from "./rule";

/**
 * What the rule reads for this process: its variables, the database the
 * site's adapter is made from (the app's database URL, `DATABASE_URL` or
 * `POSTGRES_URL`, and `DB_DIALECT`, a relative
 * SQLite file resolved against the process's folder, as the adapter opens it)
 * and whether this is a production start.
 *
 * @experimental
 */
export function ruleInputsOfThisProcess(): EnvironmentRuleInput {
  return {
    env: process.env,
    database: {
      url: appDatabaseUrl(process.env)?.url,
      dialect: process.env.DB_DIALECT,
      env: process.env,
      folder: process.cwd(),
    },
    productionStart: isProductionStart(),
  };
}

/**
 * The environment this process's deploy gives, as the environment service
 * decides it.
 *
 * @experimental
 */
export function deployEnvironment(): SiteEnvironment {
  return decideEnvironment(ruleInputsOfThisProcess()).environment;
}

/**
 * What search engines are told on this deploy: its environment's search
 * default (`noindex` off production, and no sitemap on staging).
 *
 * @experimental
 */
export function deploySearchDefault(): SearchDefault {
  return safetyDefaultsFor(deployEnvironment()).search;
}
