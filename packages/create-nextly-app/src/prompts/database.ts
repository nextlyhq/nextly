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
 * How the installer describes SQLite, wherever it asks for the database, in
 * the docs' own wording: it keeps data well on one computer or one server, and
 * not on Vercel and similar hosts, where the project's files don't last
 * between deploys.
 */
export const SQLITE_HINT =
  "works on your own computer and on a single server; on Vercel and similar hosts, use PostgreSQL or MySQL";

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
