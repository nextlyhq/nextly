// Auto-detects the PostgreSQL provider from the host the adapter connects to
// and returns appropriate connection defaults.
// Standard pg driver works with all providers - only config changes.
import { poolDefaultsFor } from "@nextlyhq/adapter-drizzle/serverless";

export type PostgresProvider = "standard" | "neon" | "supabase";

/**
 * A provider's connection defaults.
 *
 * No statement timeout among them: one the adapter chose would have to be sent
 * as a startup parameter, and a transaction-mode pooler (PgBouncer, Supavisor,
 * Neon's pooled host) refuses a startup parameter it does not track, or drops
 * it unseen. A statement timeout is the database role's to set
 * (`ALTER ROLE … SET statement_timeout`), or the `statementTimeout` option's,
 * where the operator has made sure the pooler passes it on.
 */
export interface ProviderDefaults {
  ssl: boolean;
  poolMax: number;
  poolMin: number;
  idleTimeoutMs: number;
  connectionTimeoutMs: number;
  retryAttempts: number;
}

/** The domains each provider's hosts are under, as their connection strings name them. */
const PROVIDER_DOMAINS: ReadonlyArray<[PostgresProvider, readonly string[]]> = [
  // Direct and pooled hosts alike: `ep-…[-pooler].<region>.aws.neon.tech`.
  ["neon", ["neon.tech"]],
  // `db.<ref>.supabase.co` directly, `<region>.pooler.supabase.com` through
  // Supavisor.
  ["supabase", ["supabase.co", "supabase.com"]],
];

/**
 * The provider of the database at `host`: `explicitProvider` (`DB_PROVIDER`)
 * when it names one, else the provider whose domain `host` is under.
 *
 * Judged from the host name alone, never from the whole connection string,
 * whose user, password and database name are the operator's to choose: a
 * database named `neon_archive` on a server of one's own is not Neon.
 *
 * @param host - The host the adapter connects to, as configured or read from
 *   the connection string (`undefined` when neither names one)
 * @param explicitProvider - `DB_PROVIDER`, which wins when it is valid
 */
export function detectPostgresProvider(
  host: string | undefined,
  explicitProvider?: string
): PostgresProvider {
  // Explicit override takes priority (if valid)
  if (explicitProvider) {
    const normalized = explicitProvider.toLowerCase();
    if (
      normalized === "neon" ||
      normalized === "supabase" ||
      normalized === "standard"
    ) {
      return normalized;
    }
  }

  // A fully qualified name may end in a dot; a name is case-insensitive.
  const name = (host ?? "").trim().toLowerCase().replace(/\.$/, "");
  for (const [provider, domains] of PROVIDER_DOMAINS) {
    if (
      domains.some(domain => name === domain || name.endsWith(`.${domain}`))
    ) {
      return provider;
    }
  }
  return "standard";
}

/** Where the pool runs, as far as its defaults depend on it. */
export interface ProviderDefaultsOptions {
  /**
   * The pool runs inside serverless functions (Vercel's), whose suspended
   * instances keep their open connections: the pool size and idle timeout
   * come from `SERVERLESS_POOL_DEFAULTS` instead of the provider's, whatever
   * the provider, since a suspended instance holds a Neon or Supabase
   * connection as surely as any other. So does the wait for a connection,
   * except on Neon: pg bounds opening a connection with the same setting, and
   * a Neon compute waking from suspend needs longer than the serverless wait
   * to accept one. The provider keeps every other setting: SSL and the connect
   * retries.
   */
  serverless?: boolean;
  /**
   * The pool runs inside `next build`: it waits for a connection as long as a
   * build may (`BUILD_POOL_CONNECTION_TIMEOUT_MS`), on Neon too, and keeps
   * the size and idle timeout of where the build runs.
   */
  build?: boolean;
}

// Get connection defaults for a provider, for a pool that runs where
// `options` says. Which pool settings apply where is the shared adapter
// package's answer (`poolDefaultsFor`), so PostgreSQL and MySQL agree; the
// provider adds its own defaults for a long-running server and, on Neon, the
// longer wait a waking compute needs to accept a connection.
export function getProviderDefaults(
  provider: PostgresProvider,
  options: ProviderDefaultsOptions = {}
): ProviderDefaults {
  const defaults = providerOwnDefaults(provider);
  const pool = poolDefaultsFor(
    {
      max: defaults.poolMax,
      min: defaults.poolMin,
      idleTimeoutMs: defaults.idleTimeoutMs,
      connectionTimeoutMs: defaults.connectionTimeoutMs,
    },
    { vercel: options.serverless === true, build: options.build === true },
    provider === "neon" ? defaults.connectionTimeoutMs : 0
  );
  return {
    ...defaults,
    poolMax: pool.max,
    poolMin: pool.min,
    idleTimeoutMs: pool.idleTimeoutMs,
    connectionTimeoutMs: pool.connectionTimeoutMs,
  };
}

// The provider's own defaults, for a long-running server.
function providerOwnDefaults(provider: PostgresProvider): ProviderDefaults {
  switch (provider) {
    case "neon":
      // Neon: serverless PG with auto-suspend, cold starts need more retries
      return {
        ssl: true,
        poolMax: 5,
        poolMin: 0,
        idleTimeoutMs: 10000,
        connectionTimeoutMs: 20000,
        retryAttempts: 5,
      };
    case "supabase":
      // Supabase: managed PG with Supavisor pooler, SSL required
      return {
        ssl: true,
        poolMax: 5,
        poolMin: 0,
        idleTimeoutMs: 30000,
        connectionTimeoutMs: 15000,
        retryAttempts: 3,
      };
    case "standard":
    default:
      // Standard: Docker, self-hosted, direct PG connections
      return {
        ssl: false,
        poolMax: 10,
        poolMin: 0,
        idleTimeoutMs: 30000,
        connectionTimeoutMs: 15000,
        retryAttempts: 3,
      };
  }
}
