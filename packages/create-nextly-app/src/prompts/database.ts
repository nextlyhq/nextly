import type { DatabaseConfig, DatabaseType } from "../types";

/**
 * Database configuration presets
 */
export const DATABASE_CONFIGS: Record<
  DatabaseType,
  Omit<DatabaseConfig, "type">
> = {
  postgresql: {
    adapter: "@nextlyhq/adapter-postgres",
    databaseDriver: "pg",
    connectionUrl: "postgresql://user:password@localhost:5432/nextly",
    envExample: "postgresql://user:password@localhost:5432/nextly",
  },
  mysql: {
    adapter: "@nextlyhq/adapter-mysql",
    databaseDriver: "mysql2",
    connectionUrl: "mysql://user:password@localhost:3306/nextly",
    envExample: "mysql://user:password@localhost:3306/nextly",
  },
  sqlite: {
    adapter: "@nextlyhq/adapter-sqlite",
    databaseDriver: "better-sqlite3",
    connectionUrl: "file:./data/nextly.db",
    envExample: "file:./data/nextly.db",
  },
};

/**
 * How the installer describes SQLite, wherever it asks for the database: it
 * keeps data well on one machine or one server, and not on Vercel, where the
 * project's files don't last between deploys.
 */
export const SQLITE_HINT =
  "great on your own machine and on a single server; on Vercel, choose PostgreSQL";

/**
 * Labels shown in the CLI select prompt for each database type.
 */
export const DATABASE_LABELS: Record<
  DatabaseType,
  { label: string; hint: string }
> = {
  sqlite: {
    label: "SQLite",
    hint: SQLITE_HINT,
  },
  postgresql: {
    label: "PostgreSQL",
    hint: "Recommended for production",
  },
  mysql: {
    label: "MySQL",
    hint: "Popular alternative for production",
  },
};
