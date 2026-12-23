/**
 * What the run's database holds for where it is, its environment stamp and its
 * development mark, read once before the run's first line names the database.
 *
 * The database is opened as a command opens it, by the same factory, with the
 * same URL and PostgreSQL schema, read-only, and closed again: the line and
 * the command can never judge two different databases. Nothing is written,
 * and a database that isn't there is not made: a SQLite file that doesn't
 * exist yet is not reached, and its address decides.
 *
 * A database that can't be reached is `not-reached`, so its address decides
 * and the command's own connection reports why: a stopped PostgreSQL on this
 * machine is not called live, and a remote address stays live. One reached
 * whose record can't be read is `unreadable`, which the place rule calls live.
 *
 * Loaded only when a run reads it, so the program's first steps load no
 * database code.
 *
 * @module cli/database-record
 */
import { existsSync } from "node:fs";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { readThisDatabaseRecord } from "../domains/environments/this-database";
import {
  activePostgresSchema,
  DEFAULT_POSTGRES_SCHEMA,
} from "../domains/schema/services/postgres-schema";
import type { DatabaseRecord } from "../shared/lib/database-place";
import type { Dialect } from "../shared/lib/stated-dialect";
import { consoleLogger, type Logger } from "../shared/types";

/** The database a run uses, as the run's settings name it. */
export interface RecordSource {
  /** The dialect the run connects with. */
  dialect: Dialect;
  /** The URL the run connects with. */
  url: string;
  /** A SQLite database's file, resolved as the run's line names it, or `:memory:`. */
  file?: string;
}

/**
 * Only the debug lines, behind the debug switch: the adapter's own connection
 * notices would print before the run's first line.
 */
const QUIET: Logger = {
  debug: (message, meta) => consoleLogger.debug(message, meta),
  info: () => {},
  warn: () => {},
  error: () => {},
};

/** Opens the database `source` names, read-only, as a command's connection opens it. */
async function openReadOnly(source: RecordSource): Promise<DrizzleAdapter> {
  const { createAdapter } = await import("../database/factory");
  const schema =
    source.dialect === "postgresql" ? activePostgresSchema() : undefined;
  return createAdapter({
    type: source.dialect,
    url: source.url,
    // The configured schema, as a command's connection reads it (`cli/utils/adapter`).
    ...(schema === undefined || schema === DEFAULT_POSTGRES_SCHEMA
      ? {}
      : { schema }),
    readOnly: true,
    // A SQLite file keeps the journal mode the app chose, as a command's open does.
    wal: false,
    logger: QUIET,
  });
}

/**
 * What the database `source` names holds of its stamp and development mark,
 * read on a read-only connection of its own that is closed before this
 * answers.
 */
export async function readRunDatabaseRecord(
  source: RecordSource
): Promise<DatabaseRecord> {
  if (source.dialect === "sqlite") {
    // Nothing to read in a database no one has made yet; an in-memory one is
    // made empty by every open.
    if (source.file === undefined || source.file === ":memory:") {
      return { kind: "not-reached" };
    }
    if (!existsSync(source.file)) return { kind: "not-reached" };
  }
  let adapter: DrizzleAdapter;
  try {
    adapter = await openReadOnly(source);
  } catch (error) {
    QUIET.debug(
      `The database was not reached to read its stamp: ${error instanceof Error ? error.message : String(error)}`
    );
    return { kind: "not-reached" };
  }
  try {
    return await readThisDatabaseRecord(adapter, QUIET);
  } finally {
    await adapter.disconnect().catch(() => {});
  }
}
