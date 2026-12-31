/**
 * A SQLite driver that cannot be loaded, said in plain words with the command
 * that fixes it.
 *
 * better-sqlite3 is a native addon: its install step builds or downloads a
 * compiled file, `better_sqlite3.node`, and opening a database loads it. Two
 * things go wrong with it, and neither is a database problem:
 *
 * - The file was never made. pnpm runs a dependency's build only once the
 *   project approves it (`allowBuilds`), Bun only for trusted dependencies, and
 *   any manager skips it under `ignore-scripts`. The `bindings` package then
 *   throws "Could not locate the bindings file", followed by every path it
 *   tried.
 * - The file was made for another Node.js version or platform, after Node was
 *   upgraded or `node_modules` was copied between machines. Node refuses to
 *   load it with `ERR_DLOPEN_FAILED`, naming `NODE_MODULE_VERSION` when only
 *   the version differs.
 *
 * Either way the driver's own text is a list of paths or a loader error that
 * says nothing about what to run. This turns it into a `NextlyError` whose
 * message names the cause and the fix for each package manager, the one this
 * project uses first. The driver's text stays in `logContext`.
 *
 * @module database/sqlite-driver-build
 */

import { NextlyError } from "../errors/nextly-error";
import type { StartFailurePublicData } from "../errors/public-data";
import { isProductionRuntime } from "../shared/builder-refusal";
import { detectPackageManager } from "../shared/lib/project-package-manager";

import { firstAnswer, ownCode, ownMessage } from "./missing-column";

/** What is wrong with the driver's compiled file. */
export type SqliteDriverFault = "not-built" | "other-build";

/** The managers a fix is written for, in the order they are listed with none detected. */
export type FixManager = "pnpm" | "npm" | "yarn" | "bun";

/**
 * pnpm first when the project says nothing: it is the manager that holds a
 * dependency's build back until the project approves it, so it is the one
 * most likely to have left the driver unbuilt.
 */
const MANAGER_ORDER: readonly FixManager[] = ["pnpm", "npm", "yarn", "bun"];

/** The compiled file's name, which both faults' messages carry in a path. */
const DRIVER_FILE = "better_sqlite3.node";

/** The `bindings` package's message when no compiled file exists at any path it tries. */
const BINDINGS_NOT_FOUND = "Could not locate the bindings file";

/**
 * Which fault one level of an error chain reports, read from that level
 * alone. Both need the driver's file named, so a missing or refused binding of
 * some other native package is not taken for this one.
 */
function faultOfLevel(level: unknown): SqliteDriverFault | undefined {
  const message = ownMessage(level);
  if (!message.includes(DRIVER_FILE)) return undefined;
  if (message.includes(BINDINGS_NOT_FOUND)) return "not-built";
  if (
    ownCode(level) === "ERR_DLOPEN_FAILED" ||
    message.includes("NODE_MODULE_VERSION")
  ) {
    return "other-build";
  }
  return undefined;
}

/**
 * Which fault `error` reports, at any depth: the adapter wraps the driver's
 * error in its own `DatabaseError`, with the driver's as the cause.
 */
export function sqliteDriverFault(
  error: unknown
): SqliteDriverFault | undefined {
  return firstAnswer(error, faultOfLevel);
}

/** Each manager's fix for a driver whose file was never made. */
const NOT_BUILT_FIX: Record<FixManager, string> = {
  // `approve-builds` with the package named approves it and builds it at once
  // (https://pnpm.io/cli/approve-builds). The setting is the same approval
  // written by hand, which the next install acts on.
  pnpm: "pnpm approve-builds better-sqlite3\n    (or set `better-sqlite3: true` under `allowBuilds` in pnpm-workspace.yaml, then run pnpm install)",
  npm: "npm rebuild better-sqlite3",
  // `yarn rebuild` is Yarn 2 and later; Yarn 1 has no rebuild command, and
  // its `install --force` refetches every package, running their builds.
  yarn: "yarn rebuild better-sqlite3\n    (Yarn 1: yarn install --force)",
  // Adds it to `trustedDependencies` and runs its build
  // (https://bun.com/docs/pm/cli/pm).
  bun: "bun pm trust better-sqlite3",
};

/** Each manager's fix for a driver built for another Node.js. */
const OTHER_BUILD_FIX: Record<FixManager, string> = {
  pnpm: "pnpm rebuild better-sqlite3",
  npm: "npm rebuild better-sqlite3",
  yarn: "yarn rebuild better-sqlite3\n    (Yarn 1: yarn install --force)",
  // Bun has no rebuild command; a fresh install builds the trusted package
  // again, for the Node.js running now.
  bun: "delete node_modules, then run bun install",
};

/** The fixes, one line each, the detected manager's first. */
function fixLines(
  fixes: Record<FixManager, string>,
  manager: FixManager | undefined
): string {
  const order =
    manager === undefined
      ? MANAGER_ORDER
      : [manager, ...MANAGER_ORDER.filter(other => other !== manager)];
  return order
    .map(
      (name, index) =>
        `  ${name}${index === 0 && manager !== undefined ? " (this project)" : ""}: ${fixes[name]}`
    )
    .join("\n");
}

/** What the person is told: the cause, then the fixes. */
export function sqliteDriverMessage(
  fault: SqliteDriverFault,
  manager: FixManager | undefined
): string {
  if (fault === "not-built") {
    return (
      "Nextly could not open the SQLite database: its driver, better-sqlite3, " +
      "was never built. Its install step did not run, which happens when the " +
      "package manager holds a dependency's build back until it is approved, " +
      "as pnpm does. Build it with the line for your package manager, then " +
      "start the server again:\n" +
      fixLines(NOT_BUILT_FIX, manager)
    );
  }
  return (
    "Nextly could not open the SQLite database: its driver, better-sqlite3, " +
    `was built for a different Node.js version or platform than this one ` +
    `(Node.js ${process.versions.node}). Rebuild it with the line for your ` +
    "package manager, then start the server again:\n" +
    fixLines(OTHER_BUILD_FIX, manager)
  );
}

/** What a response carries to say which start failure this is. */
const START_FAILURE: Record<SqliteDriverFault, StartFailurePublicData> = {
  "not-built": { startFailure: "sqlite-driver-not-built" },
  "other-build": { startFailure: "sqlite-driver-other-build" },
};

/**
 * The error `error` becomes when it reports a fault of the driver's file;
 * undefined for any other error, which is left as it is.
 *
 * `SERVICE_UNAVAILABLE`, so a production response is the one a server that
 * cannot serve always gives, and a page render treats it as an outage. The
 * message and `data` are public only outside production: in production the
 * response says what any outage says, and the cause and fix reach the server's
 * log alone. The fix carries no secret, so a development server and a command
 * run without `NODE_ENV` both say it where the person is looking.
 */
export function sqliteDriverError(
  error: unknown,
  manager: FixManager | undefined
): NextlyError | undefined {
  const fault = sqliteDriverFault(error);
  if (fault === undefined) return undefined;
  const message = sqliteDriverMessage(fault, manager);
  const generic = NextlyError.serviceUnavailable();
  const production = isProductionRuntime();
  return new NextlyError({
    code: "SERVICE_UNAVAILABLE",
    publicMessage: production ? generic.publicMessage : message,
    ...(production ? {} : { publicData: START_FAILURE[fault] }),
    logMessage: message,
    logContext: {
      reason: START_FAILURE[fault].startFailure,
      driverError:
        firstAnswer(error, level =>
          faultOfLevel(level) === undefined ? undefined : ownMessage(level)
        ) ?? ownMessage(error),
    },
    ...(error instanceof Error ? { cause: error } : {}),
  });
}

/**
 * The manager the project in `folder` is installed with, or undefined when
 * nothing there says: read as `nextly upgrade` reads it, from a lockfile or
 * the `packageManager` field. Called only when the driver has failed, so a
 * start that opens it reads nothing. The detection lives in shared/lib, apart
 * from the command line, so a running site reaching this module never reaches
 * the command line's process-ending helpers.
 */
export function projectFixManager(folder: string): FixManager | undefined {
  try {
    const detected = detectPackageManager(folder);
    // `detectPackageManager` names npm where nothing says; only a lockfile it
    // found is taken as the project's word.
    return detected.lockfile === undefined ? undefined : detected.manager;
  } catch {
    // A folder that cannot be read leaves the order at its default.
    return undefined;
  }
}
