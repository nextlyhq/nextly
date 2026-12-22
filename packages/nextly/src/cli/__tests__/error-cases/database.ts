/**
 * Cases for a database the CLI could not find or reach, through the helpers the commands call.
 *
 * @module cli/__tests__/error-cases/database
 */
import {
  connectionFailure,
  databaseDialectDiffers,
  databaseSettingsDisagree,
  dialectNotStated,
} from "../../errors/areas/database";
import { databaseEnvError } from "../../errors";

import type { ErrorCases } from "./types";

export const DATABASE_CASES = {
  DATABASE_URL_MISSING: () =>
    databaseEnvError({ valid: false, errors: [], problem: "url-missing" }),
  DATABASE_DIALECT_UNKNOWN: () =>
    databaseEnvError({
      valid: false,
      errors: [],
      problem: "dialect-undetected",
    }),
  DATABASE_DIALECT_INVALID: () => {
    const previous = process.env.DB_DIALECT;
    process.env.DB_DIALECT = "mssql";
    try {
      return databaseEnvError({
        valid: false,
        errors: [],
        problem: "dialect-invalid",
      });
    } finally {
      if (previous === undefined) delete process.env.DB_DIALECT;
      else process.env.DB_DIALECT = previous;
    }
  },
  DATABASE_DIALECT_DIFFERS: () => databaseDialectDiffers("mysql", "postgresql"),
  DATABASE_SETTINGS_DISAGREE: () =>
    databaseSettingsDisagree({ stated: "sqlite", addressed: "postgresql" }),
  DIALECT_NOT_STATED: () => dialectNotStated(),
  DATABASE_UNREACHABLE: () =>
    connectionFailure(
      "postgresql",
      Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), {
        code: "ECONNREFUSED",
      })
    ),
  // As the MySQL adapter throws it at connect for a MySQL 8 `caching_sha2_password` login over a
  // plain connection the server has not cached: mysql2's own code, on the cause the adapter wraps.
  DATABASE_LOGIN_REFUSED_UNENCRYPTED: () =>
    connectionFailure(
      "mysql",
      new Error("Failed to connect to the database", {
        cause: Object.assign(
          new Error(
            "Authentication requires secure connection, or allowPublicKeyRetrieval to be set"
          ),
          { code: "PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED" }
        ),
      })
    ),
  // As the SQLite adapter throws it at connect when another connection holds the file: the
  // driver's own code and message, with the adapter's kind for a busy database.
  DATABASE_FILE_BUSY: () =>
    connectionFailure(
      "sqlite",
      Object.assign(new Error("database is locked"), {
        code: "SQLITE_BUSY",
        kind: "timeout",
      })
    ),
  // The factory's own wording when the adapter's package cannot be imported.
  DATABASE_ADAPTER_MISSING: () =>
    connectionFailure(
      "mysql",
      new Error(
        "Failed to load database adapter for \"mysql\". Make sure @nextlyhq/adapter-mysql is installed:\n\n  npm install @nextlyhq/adapter-mysql\n\nOriginal error: Cannot find package '@nextlyhq/adapter-mysql'"
      )
    ),
  // As the PostgreSQL adapter's version check throws it at connect.
  DATABASE_VERSION_UNSUPPORTED: () =>
    connectionFailure(
      "postgresql",
      Object.assign(
        new Error(
          "PostgreSQL 12.4 is not supported; Nextly needs 15 or later."
        ),
        {
          kind: "unsupported_version",
          dialect: "postgresql",
          detectedVersion: "12.4",
          requiredVersion: "15",
        }
      )
    ),
} satisfies ErrorCases;
