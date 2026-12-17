/**
 * The rule that gives a running site its environment, from its deploy, in one
 * order:
 *
 * 1. `NEXTLY_ENV`, when it holds one of the three environments;
 * 2. else the host's own signal (`host-signals`);
 * 3. else, for a database on this machine, `local` under `next dev` and
 *    `production` under `next start`;
 * 4. else `production`.
 *
 * Whether the database is on this machine is the one rule
 * `shared/lib/database-place` holds, asked here and never restated, so a
 * site and a command never disagree about one database. The run mode decides
 * the environment only in the third step: anywhere else a staging site in production
 * mode is still staging.
 *
 * A `NEXTLY_ENV` that holds anything else is not ignored: the decision
 * names it, the environment is the one the other sources give (every site has
 * one), and the environment service starts the site held.
 *
 * Pure: everything it reads is handed to it.
 *
 * @module domains/environments/rule
 * @experimental
 */

import {
  databasePlace,
  type DatabaseAddressInput,
  type DatabasePlace,
} from "../../shared/lib/database-place";

import {
  isSiteEnvironment,
  type EnvironmentSource,
  type SiteEnvironment,
} from "./environments";
import { hostSignalOf, type EnvironmentVariables } from "./host-signals";

/** What the rule reads. */
export interface EnvironmentRuleInput {
  /** The process environment: `NEXTLY_ENV` and the host's variables. */
  env: EnvironmentVariables;
  /** The database's address, as the place rule reads it. */
  database: DatabaseAddressInput;
  /** Whether this is a production start (`next start`) rather than `next dev`. */
  productionStart: boolean;
}

/** The environment the rule gives, and why. */
export interface EnvironmentDecision {
  environment: SiteEnvironment;
  source: EnvironmentSource;
  /**
   * What decided it, in the words a log line uses: the setting
   * (`NEXTLY_ENV`, `VERCEL_ENV=preview`), or where the database is.
   */
  because: string;
  /** Where the database is, read only when the rule reached that step. */
  place?: DatabasePlace;
  /**
   * The `NEXTLY_ENV` value that is not an environment, as written. Present,
   * the site starts held, whatever the other sources say.
   */
  unknownValue?: string;
}

/** The environment the sources after `NEXTLY_ENV` give. */
function fromHostOrDatabase(
  input: EnvironmentRuleInput
): Omit<EnvironmentDecision, "unknownValue"> {
  const signal = hostSignalOf(input.env);
  if (signal !== undefined) {
    return {
      environment: signal.environment,
      source: "host",
      because: signal.setting,
    };
  }
  const place = databasePlace(input.database);
  if (place === "live") {
    return {
      environment: "production",
      source: "database-location",
      because: "the database is not on this machine",
      place,
    };
  }
  return input.productionStart
    ? {
        environment: "production",
        source: "database-location",
        because: "the database is on this machine, under next start",
        place,
      }
    : {
        environment: "local",
        source: "database-location",
        because: "the database is on this machine, under next dev",
        place,
      };
}

/**
 * The site's environment by the rule above. An empty `NEXTLY_ENV` is read as
 * not set, as an `.env` line with no value means.
 *
 * @experimental
 */
export function decideEnvironment(
  input: EnvironmentRuleInput
): EnvironmentDecision {
  const stated = input.env.NEXTLY_ENV;
  if (stated === undefined || stated === "") return fromHostOrDatabase(input);
  if (isSiteEnvironment(stated)) {
    return { environment: stated, source: "config", because: "NEXTLY_ENV" };
  }
  return { ...fromHostOrDatabase(input), unknownValue: stated };
}
