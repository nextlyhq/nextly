/**
 * Every command the program defines, each with arguments it accepts, as the
 * runs that are timed to their first line of output. Shared by the test that
 * holds each command to printing that line before its code loads and by the
 * script that times it (`scripts/check-cli-startup.mjs`).
 *
 * The arguments are a table, since what a command accepts is the command's
 * own; a command with no entry is refused rather than run without one, so a
 * new command cannot ship untimed.
 */
import { stripVTControlCharacters } from "node:util";

import type { Command } from "commander";

import { declaredFirstLine, whyUntimedToConnect } from "../../first-line";

import { commandAt, commandPaths } from "./answer-only-invocations";

/**
 * The arguments each command is run with, by the words that name it. Each
 * set gets the command past Commander's own checks to its action; a run is
 * stopped at its first line, so what the command would go on to do never
 * happens. A parent that only holds subcommands is run alone, which answers
 * with its help.
 */
export const FIRST_LINE_ARGUMENTS: Readonly<Record<string, readonly string[]>> =
  {
    add: ["@nextlyhq/plugin-seo"],
    agents: [],
    // A dry run: stopped at its first line before anything is read, and it would change nothing.
    "agents setup": ["--tools", "claude-code", "--dry-run"],
    build: [],
    ai: [],
    "ai setup": ["--provider", "openai", "--yes", "--dry-run"],
    "ai status": [],
    "ai test": [],
    approvals: [],
    // A request ID as a site makes one; without `--site` the run is refused before anything is read.
    "approvals get": ["6f1d2c3b-4a5e-4f60-8b7a-9c0d1e2f3a4b"],
    "approvals list": [],
    "approvals reject": ["6f1d2c3b-4a5e-4f60-8b7a-9c0d1e2f3a4b"],
    "api-keys": [],
    // Without `--site` the run is refused before anything is read.
    "api-keys request": ["--name", "Deploy bot", "--token-type", "read-only"],
    codemods: [],
    // A report over the test's own folder: it changes nothing.
    "codemods run": ["checked-server-calls"],
    plan: [],
    // Without `--site` the run is refused before the plan is read.
    "plan run": ["plan.json"],
    commands: [],
    // A shell's script: it reads nothing, so any shell names it.
    completion: ["bash"],
    content: [],
    "content describe": ["--collection", "posts"],
    // An entry's ID and its collection: the run is stopped before anything reads either.
    "content get": [
      "0b6f1c2e-6d0a-4c3e-9a51-2f1e8d7c4b39",
      "--collection",
      "posts",
    ],
    "content list": ["--collection", "posts"],
    "db:sync": [],
    events: [],
    "events abandon": [],
    "events report": [],
    "generate:manifest": [],
    "generate:schema": [],
    "generate:types": [],
    "generate:widget": ["first-line-widget"],
    "i18n:convert-zoned-dates": [],
    "i18n:restore": ["--collection", "fl_posts"],
    info: [],
    init: [],
    jobs: [],
    // A run ID as a site's run record makes one; the run is stopped before anything reads it.
    "jobs cancel": ["0b6f1c2e-6d0a-4c3e-9a51-2f1e8d7c4b39"],
    "jobs get": ["0b6f1c2e-6d0a-4c3e-9a51-2f1e8d7c4b39"],
    "jobs list": [],
    "jobs resume": ["0b6f1c2e-6d0a-4c3e-9a51-2f1e8d7c4b39"],
    login: ["https://first-line.invalid"],
    logout: ["https://first-line.invalid"],
    // Stopped at its first line, before the server would read standard input.
    mcp: [],
    media: [],
    // An item's ID and a file's name: the run is stopped before anything reads either.
    "media delete": ["0b6f1c2e-6d0a-4c3e-9a51-2f1e8d7c4b39"],
    "media get": ["0b6f1c2e-6d0a-4c3e-9a51-2f1e8d7c4b39"],
    "media list": [],
    "media make-thumbnails": [],
    "media move-uploads": [],
    "media orphans": [],
    "media reindex-usage": [],
    "media remove-sizes": [],
    "media upload": ["photo.jpg"],
    migrate: [],
    "migrate:baseline": [],
    "migrate:check": [],
    "migrate:create": ["--name", "first_line"],
    "migrate:down": [],
    "migrate:field-groups": [],
    "migrate:fresh": [],
    "migrate:resolve": [],
    "migrate:status": [],
    "permissions:cleanup": [],
    plugins: [],
    "plugins add": ["@nextlyhq/plugin-seo"],
    "plugins info": ["first-line-plugin"],
    "plugins install": [],
    "plugins list": [],
    "plugins search": [],
    "plugins uninstall": ["first-line-plugin"],
    "plugins update": ["first-line-plugin"],
    prune: [],
    "repair-columns": [],
    "setup-token": [],
    setup: [],
    "setup token": [],
    sites: [],
    // A site nothing answers at: the run stops at its first line before calling it.
    "sites add": ["first-line", "https://first-line.invalid"],
    "sites list": [],
    "sites remove": ["first-line"],
    telemetry: [],
    trash: [],
    "trash empty": [],
    "trash list": [],
    "trash restore": ["first-line-id"],
    "telemetry disable": [],
    "telemetry enable": [],
    "telemetry reset": [],
    "telemetry status": [],
    upgrade: [],
    users: [],
    // Answers with the version, as `--version` does: no action, so no first line of its own.
    version: [],
    "users create": ["--role", "admin"],
    "users create-admin": [],
    "users:clear-plaintext-passwords": [],
    "users:create-admin": [],
    "webhooks:prune": [],
    whoami: [],
    "workflow:move-stranded": [
      "--to",
      "draft",
      "--as",
      "admin@example.com",
      "--comment",
      "timing",
    ],
    "workflow:stranded": [],
    workflows: [],
    "workflows get": ["--collection", "posts"],
    "workflows status": [
      "0b6f1c2e-6d0a-4c3e-9a51-2f1e8d7c4b39",
      "--collection",
      "posts",
    ],
    "workflows waiting": [],
  };

/**
 * Every command `program` defines, as the words that name it followed by the
 * arguments it is timed with. Throws naming each command the table leaves
 * out, and each entry that names no command, so the table and the program
 * cannot drift apart unseen.
 */
export function firstLineInvocations(program: Command): string[][] {
  const paths = commandPaths(program);
  const names = new Set(paths.map(path => path.join(" ")));
  const missing = [...names].filter(name => !(name in FIRST_LINE_ARGUMENTS));
  const stale = Object.keys(FIRST_LINE_ARGUMENTS).filter(
    name => !names.has(name)
  );
  if (missing.length > 0 || stale.length > 0) {
    throw new Error(
      [
        missing.length > 0
          ? `No arguments to time ${missing.join(", ")} with: add each to FIRST_LINE_ARGUMENTS.`
          : "",
        stale.length > 0
          ? `FIRST_LINE_ARGUMENTS names ${stale.join(", ")}, which the program does not define.`
          : "",
      ]
        .filter(Boolean)
        .join(" ")
    );
  }
  return paths.map(path => [
    ...path,
    ...(FIRST_LINE_ARGUMENTS[path.join(" ")] ?? []),
    ...dryRunOf(commandAt(program, path)),
  ]);
}

/**
 * `--dry-run` for a command that takes it: what the command would go on to do
 * is never done, even when a run outlasts the stop at its first line. Read
 * from the command's own options, so a command that gains the flag is run
 * with it.
 */
function dryRunOf(command: Command): string[] {
  return command.options.some(option => option.long === "--dry-run")
    ? ["--dry-run"]
    : [];
}

/** The words of `args` that name a command under `program`, before its own arguments. */
export function commandPathOf(
  program: Command,
  args: readonly string[]
): string[] {
  const path: string[] = [];
  let at = program;
  for (const word of args) {
    const child = at.commands.find(each => each.name() === word);
    if (child === undefined) break;
    path.push(word);
    at = child;
  }
  return path;
}

/**
 * Why `line` is not what a command with no action of its own answers with, or
 * `undefined` when it is: `version` answers with the version, as the program
 * answers `--version`, and a parent that only holds subcommands with its help.
 */
function wrongAnswerWithoutAction(
  program: Command,
  path: readonly string[],
  line: string
): string | undefined {
  if (path.join(" ") === "version") {
    return line === program.version()
      ? undefined
      : `expected the version ${String(program.version())}, got: ${line}`;
  }
  return line.startsWith("Usage:")
    ? undefined
    : `expected its help, got: ${line}`;
}

/**
 * Why `line`, the first a run of the command `path` names printed, is not the
 * one it declared, or `undefined` when it is: the database line (`● local · …`,
 * `● LIVE database …` or `● no database …`), its
 * start line, or, for a command that prints its own at once, any line but
 * Commander's refusal (the arguments never reached it). A parent that only
 * holds subcommands (`hasAction`) answers with its help, and `version`, which
 * has no action, with the version.
 */
export function wrongFirstLine(
  program: Command,
  path: readonly string[],
  line: string | undefined
): string | undefined {
  if (line === undefined) return "printed nothing";
  if (line.startsWith("error:")) return `refused before it ran: ${line}`;
  const command = commandAt(program, path);
  if (!hasAction(command)) return wrongAnswerWithoutAction(program, path, line);
  const first = declaredFirstLine(command);
  if (first === undefined) return "declares no first line";
  if (first.kind === "database") {
    return /^● (local · |LIVE database |no database )/.test(line)
      ? undefined
      : `expected the database line, got: ${line}`;
  }
  if (first.kind === "start") {
    return line === first.line
      ? undefined
      : `expected "${first.line}", got: ${line}`;
  }
  return first.pattern.test(line)
    ? undefined
    : `expected a line matching ${String(first.pattern)}, got: ${line}`;
}

/**
 * The runs the start-up timing stops once their command's code has loaded:
 * every command with an action of its own (`hasAction`), with the arguments
 * it is timed to its first line with. A parent that only holds subcommands
 * answers with its help and loads nothing, so it is not among them. A variant of a command's
 * arguments would time the same thing: the run stops as the action's module
 * loads, before the action reads them.
 */
export function codeLoadInvocations(program: Command): string[][] {
  return firstLineInvocations(program).filter(args =>
    hasAction(commandAt(program, commandPathOf(program, args)))
  );
}

/** The runs timed to their command's connection, and the commands left out, each with why. */
export interface ConnectRuns {
  timed: string[][];
  untimed: { name: string; why: string }[];
}

/**
 * The runs the start-up timing stops once their command has connected, and
 * the commands it does not run: see `connectRunsOf`.
 */
export function connectInvocations(program: Command): ConnectRuns {
  return connectRunsOf(program, codeLoadInvocations(program));
}

/**
 * Of `runs`, those whose command may connect to a database, by the first line
 * it declares. `untimed` names the rest, which are not run, each with why: a
 * command that connects to nothing would run on to the end of its work, and
 * one that may connect says for itself why it must not be run.
 */
export function connectRunsOf(
  program: Command,
  runs: readonly string[][]
): ConnectRuns {
  const timed: string[][] = [];
  const untimed: ConnectRuns["untimed"] = [];
  for (const args of runs) {
    const path = commandPathOf(program, args);
    const first = declaredFirstLine(commandAt(program, path));
    const why =
      first === undefined
        ? "declares no first line"
        : whyUntimedToConnect(first);
    if (why === undefined) timed.push(args);
    else untimed.push({ name: path.join(" "), why });
  }
  return { timed, untimed };
}

/**
 * Whether `command` has an action of its own: a leaf's, or a parent's that
 * Commander runs instead of answering with its help. Read from the handler
 * Commander keeps (`_actionHandler`, set by `.action()`, the one its own run
 * dispatches on), since it offers no public way to ask; the test of this
 * helper builds a parent with an action, so a rename reads as none and fails
 * there.
 */
export function hasAction(command: Command): boolean {
  const handler: unknown = Reflect.get(command, "_actionHandler");
  return typeof handler === "function";
}

/** The first line of `output` that is not blank, its colour codes removed. */
export function firstNonBlankLine(output: string): string | undefined {
  return (
    // Colour codes carry no words.
    stripVTControlCharacters(output)
      .split("\n")
      .map(line => line.trim())
      .find(line => line !== "")
  );
}
