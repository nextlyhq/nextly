/**
 * The environment of the site a command acted on, as `command_run` reports
 * it: the environment the site's own rule gives the database the run reached
 * (`domains/environments/rule`), or `none` for a run that reached no database.
 * Reported, never decided here: the rule is the environment service's, read
 * with this run's settings, and a run that reached no database is never
 * given one.
 *
 * @module cli/usage-data/target-environment
 */
import { decideEnvironment } from "../../domains/environments/rule";
import { schemaDatabaseUrl } from "../../shared/lib/database-url";
import { runDatabaseReached } from "../environment";

/** What `command_run` may say of a command's target. */
export type CommandEnvironment = "local" | "staging" | "production" | "none";

/**
 * The environment of the database this run reached, read from `env` (the
 * run's own, its environment files included). A database on this machine is
 * `local`, as under `next dev`, unless the run is in production mode, which
 * is how `next start` would run against it.
 */
export function targetEnvironment(
  env: Readonly<Record<string, string | undefined>>
): CommandEnvironment {
  const reached = runDatabaseReached();
  if (reached === undefined || reached.kind === "none") return "none";
  return decideEnvironment({
    env,
    database: {
      // The database the run reached: the one its commands connect with.
      url: schemaDatabaseUrl(env)?.url,
      dialect: env.DB_DIALECT,
      env,
      folder: process.cwd(),
    },
    productionStart: env.NODE_ENV === "production",
  }).environment;
}
