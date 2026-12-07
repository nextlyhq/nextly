/**
 * Which commands need a person, and the run's own record of the one it acts as.
 *
 * On a database on this machine the command line acts as a person (`acting-person.ts`). Setup
 * and project work needs no one, and must run before any administrator exists: `nextly migrate`
 * on a new project is how the tables an administrator is kept in come to exist. Every other
 * command acts as the person, is refused while there is no one to act as, and is held to that
 * person's permissions.
 *
 * Every command the program registers is named here, one way or the other; a test walks the
 * program and fails on any command missing, so a new command cannot skip the rule unseen.
 *
 * Light on purpose: the program reads it as every run begins, before a command's code loads.
 *
 * @module cli/local-owner/setup-only
 * @experimental
 */
import { resolve } from "node:path";

import type { Command } from "commander";

import type { ActingPerson } from "./person";

/** What a command does, as the local owner rule reads it. */
export type CommandKind =
  /** Setup or project work: runs before any administrator exists, and acts as no one. */
  | "setup"
  /** Work on the site's data: acts as the person, refused while there is no one. */
  | "person";

/**
 * Every command, by the words that name it after `nextly`. A group that only leads to other
 * commands is setup: run alone, it prints its help.
 */
export const COMMAND_KINDS: Readonly<Record<string, CommandKind>> = {
  add: "setup",
  build: "setup",
  codemods: "setup",
  "codemods run": "setup",
  "db:sync": "setup",
  events: "setup",
  "events abandon": "person",
  "events report": "person",
  "generate:manifest": "setup",
  "generate:schema": "setup",
  "generate:types": "setup",
  "generate:widget": "setup",
  "i18n:convert-zoned-dates": "setup",
  "i18n:restore": "person",
  init: "setup",
  media: "setup",
  // Moves files in the project folder and reads no database.
  "media move-uploads": "setup",
  "media orphans": "person",
  "media reindex-usage": "person",
  "media remove-sizes": "person",
  migrate: "setup",
  "migrate:baseline": "setup",
  "migrate:check": "setup",
  "migrate:create": "setup",
  "migrate:down": "setup",
  "migrate:field-groups": "setup",
  "migrate:fresh": "setup",
  "migrate:resolve": "setup",
  "migrate:status": "setup",
  "permissions:cleanup": "setup",
  plugins: "setup",
  "plugins add": "setup",
  "plugins info": "setup",
  "plugins install": "setup",
  "plugins list": "setup",
  "plugins uninstall": "setup",
  prune: "setup",
  "repair-columns": "setup",
  "setup-token": "setup",
  telemetry: "setup",
  "telemetry disable": "setup",
  "telemetry enable": "setup",
  "telemetry reset": "setup",
  "telemetry status": "setup",
  upgrade: "setup",
  "users:clear-plaintext-passwords": "setup",
  "users:create-admin": "setup",
  "webhooks:prune": "person",
  // Says who the command line acts as, or why no one: it must answer before an administrator
  // exists too.
  whoami: "setup",
  "workflow:move-stranded": "person",
  "workflow:stranded": "person",
};

/** The words that name `command` after `nextly`: `media orphans` for `nextly media orphans`. */
export function commandWords(command: Command): string {
  const words: string[] = [];
  for (let at: Command | null = command; at?.parent; at = at.parent) {
    words.unshift(at.name());
  }
  return words.join(" ");
}

/**
 * What a command is. One the list does not name is taken to need a person: refusing a command
 * by mistake is noticed and fixed, acting with no one by mistake is not.
 */
export function kindOf(words: string): CommandKind {
  return Object.hasOwn(COMMAND_KINDS, words) ? COMMAND_KINDS[words] : "person";
}

/** The run, as the program began it. */
interface LocalOwnerRun {
  command: string;
  kind: CommandKind;
  /** The command's own options, as Commander parsed them: what it needs may depend on them. */
  options: Readonly<Record<string, unknown>>;
  /**
   * The project folder the run works in, absolute: `--cwd`, else the folder it was started in.
   * Resolved as the run begins, since a command may enter the folder before it connects.
   */
  cwd: string;
  /** The entity the command chose to work on, once it has (`declareRunTarget`). */
  target?: RunTarget;
  verbose: boolean;
  noColor: boolean;
}

let run: LocalOwnerRun | undefined;
let settled: ActingPerson | undefined;

/** Records the command a run is about to run; the program calls it as each run begins. */
export function beginLocalOwnerRun(
  command: Command,
  globals: { verbose?: boolean; color?: boolean; cwd?: string }
): void {
  const words = commandWords(command);
  run = {
    command: words,
    kind: kindOf(words),
    options: command.opts(),
    cwd: resolve(globals.cwd ?? process.cwd()),
    verbose: globals.verbose === true,
    noColor: globals.color === false,
  };
  settled = undefined;
}

/** An entity a command works on, as it chose it: the archive's spelling of its kind. */
export interface RunTarget {
  kind: "collection" | "single" | "fieldGroup";
  slug: string;
}

/**
 * Records the entity the running command chose to work on, before it connects, so the gate
 * holds the person to that entity's permission rather than one guessed from the slug.
 */
export function declareRunTarget(target: RunTarget): void {
  if (run !== undefined) run = { ...run, target };
}

/** The run's command, when it needs a person; undefined for setup work or outside a run. */
export function runNeedingPerson(): Omit<LocalOwnerRun, "kind"> | undefined {
  return run?.kind === "person" ? run : undefined;
}

/** Keeps the person the run acts as, once resolved at its first connection. */
export function settleRunPerson(person: ActingPerson): void {
  settled = person;
}

/**
 * The person the run acts as: resolved at the run's first connection to a database on this
 * machine, by a command that needs one. Undefined before then, for setup work, and on a
 * database that is not on this machine.
 *
 * @experimental
 */
export function runActingPerson(): ActingPerson | undefined {
  return settled;
}
