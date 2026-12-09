/**
 * The rule that gives a running site its role, from its deploy, in one order:
 *
 * 1. `NEXTLY_SITE_ROLE`, when it holds one of the four roles;
 * 2. else the host's own signal (`host-signals`);
 * 3. else, for a database on this machine, `local` under `next dev` and
 *    `production` under `next start`;
 * 4. else `production`.
 *
 * Whether the database is on this machine is the one rule
 * `shared/lib/database-place` holds, asked here and never restated, so a
 * site and a command never disagree about one database. The run mode decides
 * the role only in the third step: anywhere else a staging site in production
 * mode is still staging.
 *
 * A `NEXTLY_SITE_ROLE` that holds anything else is not ignored: the decision
 * names it, the role is the one the other sources give (every site has one),
 * and the role service starts the site held.
 *
 * Pure: everything it reads is handed to it.
 *
 * @module domains/environments/role/rule
 * @experimental
 */

import {
  databasePlace,
  type DatabaseAddressInput,
  type DatabasePlace,
} from "../../../shared/lib/database-place";

import { hostSignalOf, type RoleEnvironment } from "./host-signals";
import { isSiteRole, type RoleSource, type SiteRole } from "./roles";

/** What the rule reads. */
export interface RoleRuleInput {
  /** The process environment: `NEXTLY_SITE_ROLE` and the host's variables. */
  env: RoleEnvironment;
  /** The database's address, as the place rule reads it. */
  database: DatabaseAddressInput;
  /** Whether this is a production start (`next start`) rather than `next dev`. */
  productionStart: boolean;
}

/** The role the rule gives, and why. */
export interface RoleDecision {
  role: SiteRole;
  source: RoleSource;
  /**
   * What decided it, in the words a log line uses: the setting
   * (`NEXTLY_SITE_ROLE`, `VERCEL_ENV=preview`), or where the database is.
   */
  because: string;
  /** Where the database is, read only when the rule reached that step. */
  place?: DatabasePlace;
  /**
   * The `NEXTLY_SITE_ROLE` value that is not a role, as written. Present,
   * the site starts held, whatever the other sources say.
   */
  unknownValue?: string;
}

/** The role the sources after `NEXTLY_SITE_ROLE` give. */
function fromHostOrDatabase(
  input: RoleRuleInput
): Omit<RoleDecision, "unknownValue"> {
  const signal = hostSignalOf(input.env);
  if (signal !== undefined) {
    return { role: signal.role, source: "host", because: signal.setting };
  }
  const place = databasePlace(input.database);
  if (place === "live") {
    return {
      role: "production",
      source: "database-location",
      because: "the database is not on this machine",
      place,
    };
  }
  return input.productionStart
    ? {
        role: "production",
        source: "database-location",
        because: "the database is on this machine, under next start",
        place,
      }
    : {
        role: "local",
        source: "database-location",
        because: "the database is on this machine, under next dev",
        place,
      };
}

/**
 * The site's role by the rule above. An empty `NEXTLY_SITE_ROLE` is read as
 * not set, as an `.env` line with no value means.
 *
 * @experimental
 */
export function decideRole(input: RoleRuleInput): RoleDecision {
  const stated = input.env.NEXTLY_SITE_ROLE;
  if (stated === undefined || stated === "") return fromHostOrDatabase(input);
  if (isSiteRole(stated)) {
    return { role: stated, source: "config", because: "NEXTLY_SITE_ROLE" };
  }
  return { ...fromHostOrDatabase(input), unknownValue: stated };
}
