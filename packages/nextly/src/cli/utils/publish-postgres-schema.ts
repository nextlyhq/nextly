/**
 * The PostgreSQL schema a CLI command resolves in, published as its config is
 * loaded (`config-loader.ts`).
 *
 * @module cli/utils/publish-postgres-schema
 */
import {
  resolvePostgresSchema,
  setActivePostgresSchema,
} from "../../domains/schema/services/postgres-schema";
import { appDatabaseUrl } from "../../shared/lib/database-url";

/**
 * Make the config's PostgreSQL schema the one this CLI process resolves in.
 *
 * The runtime publishes the same value at boot, from the dialect the adapter
 * reports. A CLI command has no adapter yet when it loads the config, so it
 * resolves against the dialect the environment names — the same answer, taken
 * one step earlier.
 *
 * Without this the application ran in `cms` while `migrate`, `migrate:down`
 * and the status commands worked through `public`: a split lock, a split
 * ledger, and DDL applied to a namespace nothing reads.
 */
export function publishConfiguredPostgresSchema(config: {
  db?: { postgres?: { schema?: string } };
}): void {
  const dialect =
    process.env.DB_DIALECT ??
    (appDatabaseUrl(process.env)?.url.startsWith("postgres") === true
      ? "postgresql"
      : "sqlite");
  // Published on EVERY load, including one that names no schema.
  //
  // Returning early when the key was absent made the value sticky: a process
  // that loaded a config naming `cms` and then loaded one without the key kept
  // `cms` active, so the second config's commands read and wrote a schema it
  // never asked for — its migrations and ledger landing somewhere its own
  // settings do not describe. The CLI reloads config (watch mode, a second
  // command in one process), so this is reachable, not theoretical.
  //
  // `resolvePostgresSchema` already answers `public` for `undefined`, so the
  // absent case has a value; it was simply never being published.
  setActivePostgresSchema(
    resolvePostgresSchema(config.db?.postgres?.schema, dialect)
  );
}
