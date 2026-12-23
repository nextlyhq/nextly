/**
 * The mode a CLI run is in, and the environment files it reads for that mode.
 *
 * The files are read by Next.js's own loader (`@next/env`), so a project's
 * `.env`, `.env.local`, `.env.<mode>` and `.env.<mode>.local` mean to the CLI
 * exactly what they mean to the app in the same folder, in the same order of
 * precedence, with a value already in the process environment winning over
 * every file. A second reading of those rules here would drift from Next.js's.
 *
 * The mode is `--mode` when given, else `NODE_ENV` (`production` or `test`),
 * else `development`, unset included. It is written back to `NODE_ENV` before
 * the files are read and before the configuration is evaluated, so a
 * configuration that branches on `NODE_ENV` declares, under `nextly migrate
 * --mode production`, the same schema `next build` evaluates it with.
 *
 * The mode chooses files and nothing else. Whether the database is on this
 * machine is decided by where it is (`shared/lib/database-place`), once a
 * run, so a laptop in development mode whose `.env` holds a remote URL
 * prints that it is about to use a live database.
 *
 * Nothing here imports an application module: the program runs this before a
 * command's work is loaded, because that code may read `process.env` as it
 * loads.
 *
 * @module cli/environment
 */

import { createRequire } from "node:module";
import { relative, resolve } from "node:path";

import type * as NextEnv from "@next/env";
import { detectIsCi } from "@nextlyhq/telemetry/ci";
import type { Command } from "commander";
import pc from "picocolors";

import {
  readDatabaseAddress,
  settingsDisagreement,
  settledPlace,
  type DatabaseAddressInput,
  type DatabasePlace,
  type DatabaseRecord,
} from "../shared/lib/database-place";
import { schemaDatabaseUrl } from "../shared/lib/database-url";

import type { RecordSource } from "./database-record";
import {
  databaseTarget,
  databaseText,
  type DatabaseTarget,
} from "./database-target";
import { databaseSettingsDisagree } from "./errors/areas/database";
import type { CliError } from "./errors/cli-error";
import { recordRunRefusal, startRunWithoutRefusal } from "./errors/run-refusal";

/** The modes a run can be in, as Next.js names them. */
export const CLI_MODES = ["development", "production", "test"] as const;

export type CliMode = (typeof CLI_MODES)[number];

/** What a run read: its mode, the folder its files came from, and those files. */
interface CliEnvironment {
  mode: CliMode;
  folder: string;
  /** Each file read, relative to `folder`, highest precedence first. */
  files: string[];
  /** The variables set before any file was read, which no file overrides. */
  preset: ReadonlySet<string>;
  /** Each file's own variables, in the order of `files`. */
  values: ReadonlyArray<Readonly<Record<string, string | undefined>>>;
}

let current: CliEnvironment | undefined;
let writeModeLine: ((line: string) => void) | undefined;
let modeLinePrinted = false;
/** The database this run uses and where it is, decided once a run (`runDatabase`). */
let decided: DatabaseTarget | undefined;
/**
 * What the run's database holds for where it is, read once before its first
 * line (`settleRunDatabase`), with the database it was read from in the words
 * its line names it by.
 */
let settled: { database: string; record: DatabaseRecord } | undefined;
/** Nothing read of the database: its address decides. */
const NOT_REACHED: DatabaseRecord = { kind: "not-reached" };

function isMode(value: string | undefined): value is CliMode {
  return (CLI_MODES as readonly string[]).includes(value ?? "");
}

/**
 * The mode `--mode` and `nodeEnv` choose: `given` when it is one of the three
 * (Commander has refused any other value before an action runs), else
 * `NODE_ENV`'s `production` or `test`, else `development`.
 */
export function readMode(
  given: string | undefined,
  nodeEnv: string | undefined
): CliMode {
  if (isMode(given)) return given;
  return nodeEnv === "production" || nodeEnv === "test"
    ? nodeEnv
    : "development";
}

/**
 * The environment step of a run, given the program Commander has parsed: the
 * mode its `--mode` option holds, read from the one option definition, then
 * `loadCliEnvironment`. The entry point runs it before any command's action,
 * so an invocation that runs no action reads no file.
 */
export function loadProgramEnvironment(
  program: Command,
  folder: string = process.cwd()
): void {
  loadCliEnvironment(program.opts<{ mode?: string }>().mode, folder);
}

/**
 * Chooses the run's mode from `given` (`--mode`) and `NODE_ENV`, makes it
 * `NODE_ENV`, and reads the environment files of `folder` for it with
 * Next.js's loader. Runs before a command's work is imported.
 */
export function loadCliEnvironment(
  given: string | undefined,
  folder: string = process.cwd()
): void {
  const mode = readMode(given, process.env.NODE_ENV);
  // Next.js types `NODE_ENV` read-only, for app code; the CLI is what sets it
  // for the run, as `next build` and `next dev` do for theirs.
  Object.assign(process.env, { NODE_ENV: mode });
  const preset = new Set(Object.keys(process.env));
  const { loadEnvConfig } = nextEnv();
  // The loader announces each file it reads; the CLI prints its own line
  // instead, so only a file it could not read is reported.
  const { loadedEnvFiles } = loadEnvConfig(folder, mode === "development", {
    info: () => {},
    error: (...args: unknown[]) => console.error(...args),
  });
  // A run starts here: its line is printed, and its database judged, once a run.
  modeLinePrinted = false;
  decided = undefined;
  settled = undefined;
  startRunWithoutRefusal();
  current = {
    mode,
    folder,
    files: loadedEnvFiles.map(file =>
      relative(folder, resolve(folder, file.path))
    ),
    preset,
    values: loadedEnvFiles.map(file => file.env),
  };
}

/**
 * Next.js's own loader of environment files, typed from its declarations.
 * `fresh` gives a copy of its own: the loader remembers the first folder it
 * read and the environment it started from, for the whole process.
 */
function nextEnv(fresh = false): typeof NextEnv {
  // `@next/env` is a bundled CommonJS file whose exports Node's ESM loader
  // cannot name, so it is loaded through `require`. Loaded when asked, not
  // when this module is imported: the app's dev boot imports the database
  // check that prints the run's line, and never reads environment files
  // through the CLI.
  const load = createRequire(import.meta.url);
  if (!fresh) return load("@next/env") as typeof NextEnv;
  const id = load.resolve("@next/env");
  const kept = load.cache[id];
  delete load.cache[id];
  try {
    return load(id) as typeof NextEnv;
  } finally {
    // The run's own copy stays the one every other reader gets.
    if (kept) load.cache[id] = kept;
    else delete load.cache[id];
  }
}

/**
 * Reads the environment files of a second project folder, for a command told
 * to work in another folder than the one the CLI ran in: the files Next.js
 * reads there for the run's mode, in its order of precedence, each setting
 * only what nothing has set yet. A value the first folder's files or the
 * process environment gave stays as it is, and a variable the process has
 * removed stays removed.
 */
export function readFurtherEnvironment(folder: string): void {
  const mode = current?.mode ?? readMode(undefined, process.env.NODE_ENV);
  // A loader of its own starts from the environment as it stands now, so it
  // adds what that folder's files set and nothing has, and changes nothing
  // else; the run's loader keeps what it read first.
  const { loadedEnvFiles } = nextEnv(true).loadEnvConfig(
    folder,
    mode === "development",
    { info: () => {}, error: (...args: unknown[]) => console.error(...args) },
    true
  );
  if (!current) return;
  // Recorded after the first folder's files, which won where both set a value.
  const ranIn = current.folder;
  current = {
    ...current,
    files: [
      ...current.files,
      ...loadedEnvFiles.map(file =>
        relative(ranIn, resolve(folder, file.path))
      ),
    ],
    values: [...current.values, ...loadedEnvFiles.map(file => file.env)],
  };
}

/**
 * Where `name`'s value came from: the process environment, the file of
 * highest precedence that sets it (the one Next.js takes it from), or nowhere.
 */
function sourceOf(environment: CliEnvironment, name: string): string {
  if (environment.preset.has(name)) return "from the process environment";
  const index = environment.values.findIndex(
    values => values[name] !== undefined
  );
  return index === -1 ? "not set" : `from ${environment.files[index]}`;
}

/**
 * `name`'s value where the process environment set it, and undefined where it
 * is unset or only an environment file set it: for a setting a project's file
 * must never decide, such as which live site a command reaches. With no
 * environment loaded, as in a test that calls a command directly, no file was
 * read, so the process's own value is the answer.
 */
export function fromProcessEnvironment(name: string): string | undefined {
  if (current !== undefined && !current.preset.has(name)) return undefined;
  const value = process.env[name];
  return value === undefined || value.trim() === "" ? undefined : value.trim();
}

/**
 * The environment files this run read, as absolute paths, highest precedence
 * first; none when no environment was loaded, as in a test that calls a
 * command directly.
 */
export function environmentFilesRead(): string[] {
  if (!current) return [];
  const { folder, files } = current;
  return files.map(file => resolve(folder, file));
}

/**
 * The mode this run's environment files were read for, which decides which
 * of them the loader reads (`.env.local` not in test mode); `undefined`
 * when no environment was loaded, as in a test that calls a command
 * directly.
 */
export function environmentMode(): CliMode | undefined {
  return current?.mode;
}

/**
 * The folder this run's environment files were read from, which is where its
 * database settings came from; `undefined` when no environment was loaded, as
 * in a test that calls a command directly.
 */
export function environmentFolder(): string | undefined {
  return current?.folder;
}

/**
 * The database this run uses, and whether it is on this machine, decided
 * once a run: at the first ask, which is the line a command prints before
 * its first connection, so before anything is read or changed. Every rule
 * that depends on where the database is reads this one answer
 * (`runDatabasePlace`), never a second reading. `undefined` when no
 * environment was loaded, as in a test that calls a command directly.
 */
function runDatabase(): DatabaseTarget | undefined {
  if (!current) return undefined;
  if (decided === undefined) {
    const byAddress = databaseTarget(runAddressInput());
    decided = {
      ...byAddress,
      place: settledPlace(byAddress.place, recordFor(byAddress)),
    };
  }
  return decided;
}

/** The run's database settings, as its connection reads them. */
function runAddressInput(): DatabaseAddressInput & { folder: string } {
  return {
    // The URL the run's commands connect with: the direct one where it is set.
    url: schemaDatabaseUrl(process.env)?.url,
    dialect: process.env.DB_DIALECT,
    env: process.env,
    // Where the connection resolves a relative file: the folder the
    // process is in now, which a command told to work elsewhere has entered.
    folder: process.cwd(),
  };
}

/** A database in the words of its line: its kind, dialect and target. */
function identityOf(database: DatabaseTarget): string {
  return `${database.kind}\u0000${database.dialect ?? ""}\u0000${database.target}`;
}

/**
 * What was read from `database` before the run's first line, or nothing where
 * nothing was read from that database: a run that has since entered another
 * folder names another database, and is never judged by the first one's
 * record.
 */
function recordFor(database: DatabaseTarget): DatabaseRecord {
  return settled !== undefined && settled.database === identityOf(database)
    ? settled.record
    : NOT_REACHED;
}

/** The record as `cli/database-record` reads it, loaded only when a run asks. */
async function readRecord(source: RecordSource): Promise<DatabaseRecord> {
  const { readRunDatabaseRecord } = await import("./database-record");
  return readRunDatabaseRecord(source);
}

/**
 * Reads what the run's database holds for where it is, its environment stamp
 * and development mark, once a run and before its first line names the
 * database, so the line and every rule that reads the run's one answer judge
 * the database by what it holds as well as by its address: a database stamped
 * `production` is live on this machine too, and one marked as a development
 * copy is local wherever it is. Reads nothing where the run's answer is
 * already decided, where there is no database or none of a known dialect, and
 * where the settings name two databases (refused before either opens).
 * `read` stands in for the reading in a test.
 */
export async function settleRunDatabase(
  read: (source: RecordSource) => Promise<DatabaseRecord> = readRecord
): Promise<void> {
  if (!current || decided !== undefined || settled !== undefined) return;
  if (runSettingsRefusal() !== undefined) return;
  const input = runAddressInput();
  const address = readDatabaseAddress(input);
  if (input.url === undefined) return;
  let source: RecordSource;
  if (address.kind === "sqlite") {
    source = { dialect: "sqlite", url: input.url, file: address.file };
  } else if (address.kind === "server") {
    source = { dialect: address.dialect, url: input.url };
  } else {
    return;
  }
  const record = await read(source);
  settled = { database: identityOf(databaseTarget(input)), record };
}

/**
 * Whether this run's database is on this machine (`local`) or anywhere else
 * (`live`), by where it is and never by the mode: `--mode` and `NODE_ENV`
 * only choose the environment files. The run's one answer; `undefined` when
 * no environment was loaded.
 */
export function runDatabasePlace(): DatabasePlace | undefined {
  return runDatabase()?.place;
}

/**
 * The database this run uses, as the run's line names it: the same one answer the line and
 * `runDatabasePlace` read, for a caller that reports it elsewhere (the JSON document's `target`).
 * `undefined` when no environment was loaded.
 */
export function runDatabaseTarget(): Readonly<DatabaseTarget> | undefined {
  return runDatabase();
}

/**
 * The database this run has used, once something has asked for it (its line,
 * or its connection), and `undefined` until then: asked by usage data at the
 * end of a run, which must name the database the run reached and never decide
 * one for a run that reached none.
 */
export function runDatabaseReached(): Readonly<DatabaseTarget> | undefined {
  return decided;
}

/**
 * The line naming the database a run is about to use, where it is, the
 * run's mode and where its URL came from:
 * `● local · /srv/app/data/nextly.db · SQLite (development; DATABASE_URL from .env)`
 * or `● LIVE database db.internal:5432/shop · PostgreSQL (production;
 * DATABASE_URL from .env.production)`; `undefined` when no environment was
 * loaded, as in a test that calls a command directly. Of the URL it says the
 * target alone (`databaseTarget`): never a user name, a password or a query
 * parameter.
 */
export function modeLine(): string | undefined {
  const database = runDatabase();
  if (!current || !database) return undefined;
  // The variable the URL came from, so a run over `DATABASE_URL_UNPOOLED` says so.
  const name = schemaDatabaseUrl(process.env)?.name ?? "DATABASE_URL";
  const facts = `(${current.mode}; ${name} ${sourceOf(current, name)})`;
  if (database.kind === "none") return `● no database ${facts}`;
  const where = databaseText(database);
  return database.place === "local"
    ? `● local · ${where} ${facts}`
    : `● LIVE database ${where} ${facts}`;
}

/**
 * The run's refusal where `DB_DIALECT` and `DATABASE_URL` name different databases
 * (`settingsDisagreement`), recorded so the run ends with it, exit 2; undefined where they agree.
 * Asked by every step that comes before a command uses its database: its first line, which is not
 * printed for such settings (it could only name a database the command will not open), its
 * settings check, which reports the refusal as the command reports a missing setting (in the
 * error shape, or in the document `--json` asks for), and its connection, which throws it before
 * the driver is loaded, so no SQLite file named after a server's address is created. Only in a
 * run the program started; an app's own start reads the settings its own way.
 */
export function runSettingsRefusal(): CliError | undefined {
  if (!current) return undefined;
  const disagreement = settingsDisagreement({
    url: schemaDatabaseUrl(process.env)?.url,
    dialect: process.env.DB_DIALECT,
  });
  if (disagreement === undefined) return undefined;
  const refusal = databaseSettingsDisagree(disagreement);
  recordRunRefusal(refusal);
  return refusal;
}

/** What a live database's line adds, outside a deploy pipeline. */
const LIVE_HINT =
  "This database isn't on this machine. If it's a development copy: nextly db mark-dev";

/**
 * What a live database's line adds outside a deploy pipeline: why it is live
 * where what it holds decided that, since a database stamped `staging` or
 * `production` can't be marked as a development copy and the hint to mark it
 * would send the person to a refusal; else how to mark a development copy.
 */
function liveHint(database: DatabaseTarget): string {
  const record = recordFor(database);
  if (record.kind === "unreadable") {
    return "This database's environment stamp can't be read, so it is treated as live.";
  }
  if (
    record.kind === "read" &&
    (record.stamp === "production" || record.stamp === "staging")
  ) {
    return `This database is stamped ${record.stamp}, so it is live wherever it is.`;
  }
  return LIVE_HINT;
}

/**
 * Whether this run is a CI or hosting build's, where a live database is the
 * one it means to reach, so the line needs no hint. The one list of CI and
 * host markers, telemetry's, read through its light entry so the first line
 * loads nothing more.
 */
function inDeployPipeline(): boolean {
  return detectIsCi(process.env);
}

/**
 * Whether the run's line goes to a terminal that takes color: off under
 * `NO_COLOR` and `--no-color`, and where standard error is not a terminal.
 * Every line printed through `announceStart` is colored by this one answer.
 */
export function runLineInColor(): boolean {
  return pc.isColorSupported && process.stderr.isTTY === true;
}

/**
 * The run's line in color when standard error is a terminal that takes
 * color: the local dot in the success color, a live database's whole line
 * in the danger color, the hint dimmed. Plain text otherwise, so a pipe, a
 * log and a test read the words alone.
 */
function colored(line: string, place: DatabasePlace | undefined): string {
  if (!runLineInColor()) return line;
  if (place === "local") return line.replace(/^●/, pc.green("●"));
  return place === "live" && line.startsWith("● LIVE")
    ? pc.red(pc.bold(line))
    : line;
}

/**
 * Where the run's line goes, set by the program once it has read `--quiet`:
 * `undefined` prints nothing.
 */
export function setModeLineWriter(
  write: ((line: string) => void) | undefined
): void {
  writeModeLine = write;
}

/**
 * Prints `line` through the writer the program set for the run's line: a
 * command's start line, which goes where the database line goes (standard
 * error, kept back by `--quiet`), so a command's `--json` output stays one
 * document.
 */
export function announceStart(line: string): void {
  writeModeLine?.(line);
}

/**
 * Prints the run's line once a run, through the writer the program set. Called
 * where a command first validates its database settings, so every command
 * that reaches a database names the database, whether it is on this machine,
 * the mode it runs in and where its URL came from, and a command that does
 * not stays as quiet as it was. A live database outside a deploy pipeline
 * gets a second line saying how to mark a development copy. Settings that
 * name two different databases get no line: the step that checks them next
 * refuses them (`runSettingsRefusal`).
 */
export function announceMode(): void {
  if (runSettingsRefusal() !== undefined) return;
  // The run's database is decided here whether or not its line is printed, so a `--quiet` run
  // reaches the same one answer, which its usage data reports.
  const line = modeLine();
  if (modeLinePrinted || !writeModeLine) return;
  if (line === undefined) return;
  modeLinePrinted = true;
  const place = decided?.kind === "none" ? undefined : decided?.place;
  writeModeLine(colored(line, place));
  if (place === "live" && decided !== undefined && !inDeployPipeline()) {
    const hint = `  ${liveHint(decided)}`;
    writeModeLine(runLineInColor() ? pc.dim(hint) : hint);
  }
}
