/**
 * Which environment variable names the database, for the app and for the work that changes its
 * schema. The one reading of those variables: every caller that needs a connection string asks
 * here rather than reading `process.env` itself, so the app, the CLI and the identity a save or a
 * migration records cannot disagree about which variable won. A module that imports nothing, so
 * code that runs while Next.js loads `next.config` reads it too (`stated-dialect`).
 *
 * The app's URL is `DATABASE_URL`. Where it is unset, and the environment does not state MySQL or
 * SQLite, it is `POSTGRES_URL`, the name Supabase's Vercel integration sets (it sets no
 * `DATABASE_URL`) and Neon's sets beside its own for Vercel Postgres templates.
 *
 * Work that changes the schema (every CLI command, and the app in development, where the Schema
 * Builder runs its migration files and a changed configuration is pushed) connects with the direct
 * URL paired with the app's: `DATABASE_URL_UNPOOLED` beside `DATABASE_URL`, as Neon's integration
 * sets them, and `POSTGRES_URL_NON_POOLING` beside `POSTGRES_URL`. Unset, it connects with the
 * app's URL. A direct URL is only ever taken beside its own pair's app URL, so a URL left by
 * another integration never sends a migration to another database.
 *
 * @module shared/lib/database-url
 */

/** The variables the app's URL is read from, first set wins. */
const APP_DATABASE_URL_NAMES = ["DATABASE_URL", "POSTGRES_URL"] as const;

type AppDatabaseUrlName = (typeof APP_DATABASE_URL_NAMES)[number];

/** The direct URL each app URL is paired with. */
const DIRECT_DATABASE_URL_NAMES = {
  DATABASE_URL: "DATABASE_URL_UNPOOLED",
  POSTGRES_URL: "POSTGRES_URL_NON_POOLING",
} as const satisfies Record<AppDatabaseUrlName, string>;

type DirectDatabaseUrlName =
  (typeof DIRECT_DATABASE_URL_NAMES)[AppDatabaseUrlName];

/** A variable Nextly reads a connection string from. */
export type DatabaseUrlName = AppDatabaseUrlName | DirectDatabaseUrlName;

/** A connection string and the variable it came from. */
export interface NamedDatabaseUrl<
  Name extends DatabaseUrlName = DatabaseUrlName,
> {
  readonly name: Name;
  readonly url: string;
}

type Environment = Readonly<Record<string, string | undefined>>;

/** `name`'s value, or undefined where it is unset or empty. */
function valueOf(env: Environment, name: string): string | undefined {
  const value = env[name];
  return value === undefined || value === "" ? undefined : value;
}

/**
 * The database the app connects to, and identifies itself by: `DATABASE_URL`, else `POSTGRES_URL`
 * unless `DB_DIALECT` states MySQL or SQLite. Undefined where neither is set.
 */
export function appDatabaseUrl(
  env: Environment = process.env
): NamedDatabaseUrl<AppDatabaseUrlName> | undefined {
  const own = valueOf(env, "DATABASE_URL");
  if (own !== undefined) return { name: "DATABASE_URL", url: own };
  // A PostgreSQL-only name: a project that states another dialect is not reading one.
  if (env.DB_DIALECT === "mysql" || env.DB_DIALECT === "sqlite") {
    return undefined;
  }
  const postgres = valueOf(env, "POSTGRES_URL");
  return postgres === undefined
    ? undefined
    : { name: "POSTGRES_URL", url: postgres };
}

/**
 * The connection work that changes the schema opens: the direct URL paired with the app's
 * (`DATABASE_URL_UNPOOLED`, `POSTGRES_URL_NON_POOLING`) where it is set, else the app's own.
 * Undefined where the app has no URL, a direct URL alone included.
 */
export function schemaDatabaseUrl(
  env: Environment = process.env
): NamedDatabaseUrl | undefined {
  const app = appDatabaseUrl(env);
  if (app === undefined) return undefined;
  const directName = DIRECT_DATABASE_URL_NAMES[app.name];
  const direct = valueOf(env, directName);
  return direct === undefined ? app : { name: directName, url: direct };
}

/**
 * What to do where no database URL is set, in one sentence every refusal of a missing URL ends
 * with, so the app's start, the factory and the CLI name the same variables.
 */
export const MISSING_DATABASE_URL_ADVICE =
  "Set DATABASE_URL to the database's connection string. On PostgreSQL, POSTGRES_URL is read when DATABASE_URL is unset, as Supabase's Vercel integration names it.";
