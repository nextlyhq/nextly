/**
 * Codes for a database the CLI could not find or reach.
 *
 * Raised by the commands themselves, from the environment check and the connection attempt, so
 * this area has no mappings, only the helpers those commands call. A connection string is never
 * printed: it carries the password.
 *
 * @module cli/errors/areas/database
 */

import { isDatabaseBusy } from "../../../database/errors";
import { NextlyError } from "../../../errors/nextly-error";
import type {
  DatabaseEnvValidation,
  SupportedDialect,
} from "../../utils/adapter";
import { CliError } from "../cli-error";
import { defineCodes } from "../define";
import { deepestMessage } from "../messages";

export const DATABASE_CODES = defineCodes({
  DATABASE_URL_MISSING: {
    cause: "`DATABASE_URL` is not set, so the command has no database to use.",
  },
  DATABASE_DIALECT_UNKNOWN: {
    cause:
      "The database type could not be told from `DATABASE_URL`, and `DB_DIALECT` is not set.",
  },
  DATABASE_DIALECT_INVALID: {
    cause: "`DB_DIALECT` names a database Nextly does not support.",
  },
  DATABASE_DIALECT_DIFFERS: {
    cause:
      "`DATABASE_URL` names a database of another dialect than the one the migrations are for, so `migrate:create --record-snapshot` would record another database's translation tables.",
  },
  DATABASE_SETTINGS_DISAGREE: {
    cause:
      "`DB_DIALECT` names one kind of database and `DATABASE_URL` is the address of another, so the command stopped before opening either.",
  },
  DIALECT_NOT_STATED: {
    cause:
      "A command that reads no database could not tell which one its migrations are for: no `--dialect`, no migration file naming one, and no `DB_DIALECT` or `DATABASE_URL`.",
  },
  DATABASE_VERSION_UNSUPPORTED: {
    cause:
      "The database server is older than the oldest version Nextly supports for its dialect.",
  },
  DATABASE_ADAPTER_MISSING: {
    cause:
      "The database adapter package for the dialect `DATABASE_URL` names is not installed.",
  },
  DATABASE_UNREACHABLE: {
    cause:
      "The command could not connect to the database `DATABASE_URL` names.",
  },
  DATABASE_FILE_BUSY: {
    cause:
      "The SQLite file `DATABASE_URL` names was held by another connection for as long as the command waited to open it.",
  },
  DATABASE_LOGIN_REFUSED_UNENCRYPTED: {
    cause:
      "The MySQL server refused the login over an unencrypted connection: a wrong user name or password, or a first login the server has not cached yet, which needs TLS or `allowPublicKeyRetrieval=true`.",
  },
});

const DIALECTS = "`postgresql`, `mysql` or `sqlite`";

/**
 * The refusal of `migrate:create --record-snapshot` where `DATABASE_URL` names a database of
 * another dialect than the migrations are for: the snapshot it writes records the database it
 * reads, so it must be one the migrations run on.
 */
export function databaseDialectDiffers(
  migrations: SupportedDialect,
  database: SupportedDialect
): CliError {
  return new CliError("DATABASE_DIALECT_DIFFERS", {
    what: `\`DATABASE_URL\` names a ${DIALECT_NAMES[database]} database, and the migrations are for ${DIALECT_NAMES[migrations]}.`,
    why: "`--record-snapshot` records the translation tables of the database it reads, in a migration written for the migrations' dialect.",
    next: `Point \`DATABASE_URL\` at the ${DIALECT_NAMES[migrations]} database the migrations run on, or pass the \`--dialect\` they are for.`,
  });
}

/** How each dialect's address is written, for the fix a disagreement names. */
const ADDRESS_EXAMPLES: Record<SupportedDialect, string> = {
  postgresql: "`postgres://user:password@localhost:5432/app`",
  mysql: "`mysql://user:password@localhost:3306/app`",
  sqlite: "`file:./data/nextly.db`",
};

/**
 * The refusal of a run whose `DB_DIALECT` and `DATABASE_URL` name different databases
 * (`settingsDisagreement`): opened as `DB_DIALECT` says, a server's address would be a SQLite
 * file of that name, and a file a server's host, so the run stops before either is opened. It
 * names both settings and never repeats the URL, which can carry a password.
 */
export function databaseSettingsDisagree(disagreement: {
  stated: SupportedDialect;
  addressed: SupportedDialect;
}): CliError {
  const { stated, addressed } = disagreement;
  return new CliError("DATABASE_SETTINGS_DISAGREE", {
    what: `\`DB_DIALECT\` is \`${stated}\`, and \`DATABASE_URL\` is a ${DIALECT_NAMES[addressed]} address. Nothing was opened or created.`,
    why: `The two settings name different databases. Opened as ${DIALECT_NAMES[stated]}, the address would be read as ${stated === "sqlite" ? "the name of a file to create" : "a server to connect to"}.`,
    next: `To use the ${DIALECT_NAMES[addressed]} database, set \`DB_DIALECT=${addressed}\`. To use ${DIALECT_NAMES[stated]}, set \`DATABASE_URL\` to its address, such as ${ADDRESS_EXAMPLES[stated]}.`,
  });
}

/**
 * The refusal of a command that reads no database (`migrate:check`, `migrate:create`) where nothing
 * says which dialect its migrations are for, and nobody is at a terminal to ask.
 */
export function dialectNotStated(): CliError {
  return new CliError("DIALECT_NOT_STATED", {
    what: "The command could not tell which database the migrations are for.",
    why: "It reads no database, no migration file names its dialect yet, and neither `DB_DIALECT` nor `DATABASE_URL` is set.",
    next: `Pass \`--dialect\` with ${DIALECTS}, or set \`DB_DIALECT\`.`,
  });
}

/** The error for a failed environment check, naming the first thing to fix. */
export function databaseEnvError(validation: DatabaseEnvValidation): CliError {
  // Settings naming two databases carry their refusal from the check that found them.
  if (validation.problem === "settings-disagree" && validation.refusal) {
    return validation.refusal;
  }
  switch (validation.problem) {
    case "dialect-undetected":
      return new CliError("DATABASE_DIALECT_UNKNOWN", {
        what: "The database type could not be told from `DATABASE_URL`.",
        why: "It starts with none of `postgres://`, `mysql://` or `file:`, and `DB_DIALECT` is not set.",
        next: `Set \`DB_DIALECT\` to ${DIALECTS} in \`.env\`.`,
      });
    case "dialect-invalid":
      return new CliError("DATABASE_DIALECT_INVALID", {
        what: `\`DB_DIALECT\` is \`${process.env.DB_DIALECT ?? ""}\`, which is not a database Nextly supports.`,
        why: "Nextly runs on PostgreSQL, MySQL and SQLite.",
        next: `Set \`DB_DIALECT\` to ${DIALECTS}, or remove it to read the type from \`DATABASE_URL\`.`,
      });
    case "url-missing":
    default:
      return new CliError("DATABASE_URL_MISSING", {
        what: "`DATABASE_URL` is not set, so there is no database to use.",
        why: "The command reads the database from `DATABASE_URL` (on PostgreSQL, `POSTGRES_URL` where that is unset), in the environment or the project's `.env` file.",
        next: "Set `DATABASE_URL` in `.env`, for example `DATABASE_URL=postgres://user:password@localhost:5432/app`.",
      });
  }
}

const DIALECT_NAMES: Record<SupportedDialect, string> = {
  postgresql: "PostgreSQL",
  mysql: "MySQL",
  sqlite: "SQLite",
};

/** The error for a connection that failed, with the driver's own reason. */
function databaseUnreachable(
  dialect: SupportedDialect,
  error: unknown
): CliError {
  return new CliError(
    "DATABASE_UNREACHABLE",
    {
      what: `The command could not connect to the ${DIALECT_NAMES[dialect]} database.`,
      why: deepestMessage(error) ?? "The driver gave no reason.",
      next: "Check that the database is running and that `DATABASE_URL` names its host, port, database, user and password.",
    },
    error instanceof Error ? error : undefined
  );
}

/**
 * The error for a SQLite file another connection held for as long as the open waited for it: an
 * exclusive lock, such as a write being committed, keeps every other connection from reading the
 * file at all. The database answered, so nothing about where `DATABASE_URL` points needs checking.
 */
function databaseBusy(error: unknown): CliError {
  return new CliError(
    "DATABASE_FILE_BUSY",
    {
      what: "The SQLite database is busy: another connection holds the file, so the command could not open it.",
      why:
        deepestMessage(error) ?? "SQLite answered that the database is locked.",
      next: "Let the other process using the file finish (a running app's write, or another `nextly` command), then run this command again.",
    },
    error instanceof Error ? error : undefined
  );
}

const ADAPTER_PACKAGES: Record<SupportedDialect, string> = {
  postgresql: "@nextlyhq/adapter-postgres",
  mysql: "@nextlyhq/adapter-mysql",
  sqlite: "@nextlyhq/adapter-sqlite",
};

/**
 * The versions an adapter reports when the server is below its minimum: its error has
 * `kind: "unsupported_version"` with the version found and the one required. Read by shape, as
 * it crosses the package boundary.
 */
function unsupportedVersion(
  error: unknown
): { detected: string; required: string } | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const fields = error as {
    kind?: unknown;
    detectedVersion?: unknown;
    requiredVersion?: unknown;
  };
  if (fields.kind !== "unsupported_version") return undefined;
  return {
    detected:
      typeof fields.detectedVersion === "string"
        ? fields.detectedVersion
        : "unknown",
    required:
      typeof fields.requiredVersion === "string"
        ? fields.requiredVersion
        : "the supported minimum",
  };
}

/**
 * A failure to open the database, as the code for what failed.
 *
 * Every command opens its database through `createCliAdapter`, so this one place tells apart the
 * what fails there: an error that already has its code (a PostgreSQL schema Nextly cannot use)
 * keeps it; a server older than Nextly supports; the adapter's package not being installed,
 * which the factory reports as "Failed to load database adapter"; a SQLite file another
 * connection holds; and the connection itself.
 */
export function connectionFailure(
  dialect: SupportedDialect,
  error: unknown
): NextlyError {
  if (NextlyError.is(error)) return error;
  const version = unsupportedVersion(error);
  if (version !== undefined) {
    return new CliError(
      "DATABASE_VERSION_UNSUPPORTED",
      {
        what: `The ${DIALECT_NAMES[dialect]} server is version ${version.detected}, older than Nextly supports.`,
        why: `Nextly needs ${DIALECT_NAMES[dialect]} ${version.required} or later.`,
        next: `Upgrade the ${DIALECT_NAMES[dialect]} server, or point \`DATABASE_URL\` at one that is ${version.required} or later.`,
      },
      error instanceof Error ? error : undefined
    );
  }
  if (
    error instanceof Error &&
    error.message.startsWith("Failed to load database adapter")
  ) {
    const pkg = ADAPTER_PACKAGES[dialect];
    return new CliError(
      "DATABASE_ADAPTER_MISSING",
      {
        what: `The ${DIALECT_NAMES[dialect]} adapter, \`${pkg}\`, is not installed.`,
        why: `\`DATABASE_URL\` names a ${DIALECT_NAMES[dialect]} database, and Nextly reaches it through that package.`,
        next: `Install it in the project, for example \`pnpm add ${pkg}\`, then run the command again.`,
      },
      error
    );
  }
  // Busy is read as the rest of Nextly reads it (`isDatabaseBusy`), and only for SQLite: the one
  // dialect whose connect can meet another connection's lock on the database itself.
  if (dialect === "sqlite" && isDatabaseBusy(error)) {
    return databaseBusy(error);
  }
  // The server answered, so "unreachable" would send the reader to check that it is running. Read
  // only for MySQL, the one driver that gives this code.
  if (dialect === "mysql" && hasDriverCode(error, PUBLIC_KEY_NEEDED)) {
    return loginRefusedUnencrypted(error);
  }
  return databaseUnreachable(dialect, error);
}

/**
 * mysql2's code for a login it will not finish over a plain connection: the server asked for a
 * password it has not cached, which the driver sends only over TLS or with the server's public
 * key. A wrong password is never cached, so over a plain connection it gets the same answer.
 */
const PUBLIC_KEY_NEEDED = "PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED";

/** How far a cause chain is followed for a driver's code, as `deepestMessage` follows messages. */
const MAX_CAUSE_DEPTH = 5;

/**
 * Whether `error`, or an error it was caused by, carries the driver code `code`. An adapter wraps
 * the driver's error, so the code is read along the cause chain, by shape.
 */
function hasDriverCode(error: unknown, code: string): boolean {
  let current: unknown = error;
  for (
    let depth = 0;
    depth < MAX_CAUSE_DEPTH && typeof current === "object" && current !== null;
    depth += 1
  ) {
    if ((current as { code?: unknown }).code === code) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * The error for a MySQL login refused over an unencrypted connection. It names both ways through
 * (TLS, or `allowPublicKeyRetrieval=true` on a trusted network) and the wrong-password case, since
 * the driver can't tell them apart, and never repeats the URL, which carries the password.
 */
function loginRefusedUnencrypted(error: unknown): CliError {
  return new CliError(
    "DATABASE_LOGIN_REFUSED_UNENCRYPTED",
    {
      what: "The MySQL server refused the login over an unencrypted connection.",
      why: "Either the user name or password in `DATABASE_URL` is wrong, or this is the first login since the server started: MySQL 8's default `caching_sha2_password` login needs TLS, or the server's public key, until the server has cached it.",
      next: "Check the user name and password. If they are right, connect with TLS (the `ssl` option), or, on a network you trust, add `allowPublicKeyRetrieval=true` to `DATABASE_URL`.",
    },
    error instanceof Error ? error : undefined
  );
}
