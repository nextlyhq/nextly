/**
 * What each command asks of the person the command line acts as, and the run's own record of
 * that person.
 *
 * On a database on this machine the command line acts as a person (`acting-person.ts`). Before
 * any administrator exists, setup and project work runs as no one: `nextly migrate` on a new
 * project is how the tables an administrator is kept in come to exist. Once one exists, every
 * command acts as the person, setup work included, and a chosen person who can no longer act
 * stops it. The commands that exist to drop or rewrite data or accounts (`super-admin` below) run
 * only as a super-admin. Any other command deletes data only under a consent to it, and only a
 * super-admin may give one: the consent is checked where it is honoured
 * (`data-loss-consent-check.ts`), whether it came by `--accept-data-loss`, by
 * `NEXTLY_ACCEPT_DATA_LOSS` or would come by a yes at the terminal, so a setup command such as
 * `db:sync`, `plugins uninstall`, `repair-columns --apply` or `migrate` deletes nothing for anyone
 * else. A command that works on the site's data is refused while there is no one to act as, and
 * is held to the person's permissions.
 *
 * Every command the program registers is named here, one way or the other; a test walks the
 * program and fails on any command missing, so a new command cannot skip the rule unseen.
 *
 * Light on purpose: the program reads it as every run begins, before a command's code loads.
 *
 * @module cli/local-owner/setup-only
 * @experimental
 */
import type { Command } from "commander";

import {
  forgetDataLossConsent,
  holdDataLossConsentTo,
} from "../../domains/schema/migrate/data-loss-consent-check";
import type { CliError } from "../errors/cli-error";

import type { ActingPerson, ResolvedPerson } from "./person";

/** What a command does, as the local owner rule reads it. */
export type CommandKind =
  /**
   * Setup, project or read-only work: runs as no one before any administrator exists, and as the
   * person once one does.
   */
  | "setup"
  /**
   * Setup work that drops or rewrites data or accounts: runs as no one before any administrator
   * exists, and once one does, only as a super-admin.
   */
  | "super-admin"
  /** Work on the site's data: acts as the person, refused while there is no one. */
  | "person"
  /** `nextly whoami`, which resolves the person itself, so it can name and replace a choice. */
  | "self";

/**
 * Every command registered by hand, by the words that name it after `nextly`. A group that only
 * leads to other commands is setup: run alone, it prints its help. A command built from the
 * operation list, and a group the list made for it, is not named here: its kind comes from its
 * operation's declaration (`operationCommandKind`).
 */
export const COMMAND_KINDS: Readonly<Record<string, CommandKind>> = {
  add: "setup",
  // Project work: writes the coding tools' files and adds a package, and opens no database.
  agents: "setup",
  "agents setup": "setup",
  ai: "setup",
  // Writes the site's AI settings as the person, who must hold "Manage AI settings"; the package
  // and the env file it adds first are project work, done by `nextly plugins add` and itself.
  "ai setup": "person",
  // Reads the site's AI state as the person; its settings part needs "Manage AI settings".
  "ai status": "person",
  // Sends requests to the site's AI providers as the person, who must hold "Manage AI settings".
  "ai test": "person",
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
  "i18n:convert-zoned-dates": "super-admin",
  "i18n:restore": "person",
  init: "setup",
  // Sign this command line in to a live site and out of it: they keep the sign-in in the system
  // keychain and read no database here.
  login: "setup",
  logout: "setup",
  // The local MCP server: before any administrator exists it serves only the setup tool, as no
  // one; once one does, every call acts as the person and is held to their permissions by the run
  // path.
  mcp: "setup",
  media: "setup",
  // Moves files in the project folder and reads no database.
  "media move-uploads": "setup",
  "media orphans": "person",
  "media reindex-usage": "person",
  "media make-thumbnails": "person",
  "media remove-sizes": "person",
  migrate: "setup",
  "migrate:baseline": "setup",
  "migrate:check": "setup",
  "migrate:create": "setup",
  "migrate:down": "super-admin",
  "migrate:field-groups": "setup",
  "migrate:fresh": "super-admin",
  "migrate:resolve": "setup",
  "migrate:status": "setup",
  "permissions:cleanup": "super-admin",
  // Sends a plan to a saved site through its command door alone, where the site's own rules judge
  // the person; it reads no database here. A group that only leads to it is setup too.
  plan: "setup",
  "plan run": "setup",
  plugins: "setup",
  "plugins add": "setup",
  "plugins install": "setup",
  "plugins uninstall": "setup",
  // Moves an added plugin to a newer version through the same steps as `plugins add`.
  "plugins update": "setup",
  prune: "super-admin",
  "repair-columns": "setup",
  "setup-token": "setup",
  // `setup-token` under its new name, and the group that leads to it.
  setup: "setup",
  "setup token": "setup",
  // A group that only leads to its commands, each of which works on the site's deleted entries
  // as the person, held to what REST would let them see, restore and empty.
  trash: "setup",
  "trash empty": "person",
  "trash list": "person",
  "trash restore": "person",
  // Makes the first administrator, so it runs before one exists; a group that only leads to it is
  // setup too.
  users: "setup",
  "users create": "setup",
  "users create-admin": "setup",
  "users:clear-plaintext-passwords": "super-admin",
  "users:create-admin": "setup",
  // Prints the CLI's version, as `--version` does; it runs no action, so the rule never reaches it.
  version: "setup",
  "webhooks:prune": "person",
  // Says who the command line acts as, or why no one, and chooses: it must answer, and replace a
  // choice that can no longer act, so it resolves the person itself.
  whoami: "self",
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

/** The kind of each command built from the operation list, from its operation's declaration. */
const builtKinds = new WeakMap<Command, CommandKind>();

/**
 * What a command built from an operation is, from the operation's declaration: project work and
 * schema upkeep are setup, which runs as no one before any administrator exists; upkeep that
 * removes or overwrites data needs a super-admin once one does; anything else works on the
 * site's data, as a person. A declaration that says neither is taken to need a person.
 */
export function operationCommandKind(operation: {
  permission?: { kind: string };
  effects?: { destroys: boolean };
}): CommandKind {
  switch (operation.permission?.kind) {
    case "project":
      return "setup";
    case "maintenance":
      return operation.effects?.destroys === true ? "super-admin" : "setup";
    default:
      return "person";
  }
}

/** Records what `command`, built from the operation list, is, for the run that runs it. */
export function declareBuiltCommandKind(
  command: Command,
  kind: CommandKind
): void {
  builtKinds.set(command, kind);
}

/** Whether this run's gate hands its refusal back by throwing it, rather than ending the run. */
let gateRefusalsThrow = false;

/** The refusals the gate threw, so the run that catches one can end with the gate's code. */
const gateRefusals = new WeakSet<object>();

/**
 * Has this run's gate throw its refusal rather than print it and end the process: for a runner
 * that writes the run's outcome itself, its JSON document included. Set again by every run.
 */
export function throwGateRefusals(): void {
  gateRefusalsThrow = true;
}

/** Whether this run's gate throws its refusal (`throwGateRefusals`). */
export function gateThrowsRefusals(): boolean {
  return gateRefusalsThrow;
}

/** Records `refusal` as one the gate threw. */
export function markGateRefusal(refusal: CliError): void {
  gateRefusals.add(refusal);
}

/** Whether `error` is a refusal the gate threw: a refusal, which ends the run with 2. */
export function isGateRefusal(error: unknown): boolean {
  return typeof error === "object" && error !== null && gateRefusals.has(error);
}

/** The run, as the program began it. */
interface LocalOwnerRun {
  command: string;
  kind: CommandKind;
  /** The command's own options, as Commander parsed them: what it needs may depend on them. */
  options: Readonly<Record<string, unknown>>;
  /** The entity the command chose to work on, once it has (`declareRunTarget`). */
  target?: RunTarget;
  verbose: boolean;
  noColor: boolean;
}

let run: LocalOwnerRun | undefined;
let settled: ActingPerson | undefined;
/** Whether the run's gate has passed, a person resolved or, before any administrator, no one. */
let held = false;
/** Whether the run's gate passed it by: its database is not one on this machine. */
let passedBy = false;
/** The run's refusal of a consent to delete data, once its check has refused one. */
let consentRefused: CliError | undefined;

/** Records the command a run is about to run; the program calls it as each run begins. */
export function beginLocalOwnerRun(
  command: Command,
  globals: { verbose?: boolean; color?: boolean }
): void {
  const words = commandWords(command);
  run = {
    command: words,
    // A built command's kind comes from its operation; the list above names the others.
    kind: builtKinds.get(command) ?? kindOf(words),
    options: command.opts(),
    verbose: globals.verbose === true,
    noColor: globals.color === false,
  };
  settled = undefined;
  held = false;
  gateRefusalsThrow = false;
  passedBy = false;
  consentRefused = undefined;
  // A new run holds no consent to anyone until its gate says who it acts as, and has honoured none.
  forgetDataLossConsent();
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

/**
 * The run, while its gate has yet to pass: every command but `nextly whoami`, which resolves the
 * person itself. Undefined outside a run, and once the gate has passed.
 */
export function runToHold(): LocalOwnerRun | undefined {
  return run !== undefined && run.kind !== "self" && !held ? run : undefined;
}

/**
 * Records that the run's gate passed: acting as `person`, or as no one where setup work runs
 * before any administrator exists.
 */
export function settleRunPerson(person: ActingPerson | undefined): void {
  settled = person;
  held = true;
  // Settled again, the run's consent is held as the gate decides for this person, and by nobody
  // for a run as no one.
  holdDataLossConsentTo(undefined);
}

/**
 * Records that the run's gate passed it by, holding nothing: its database is not one on this
 * machine.
 */
export function passRunBy(): void {
  passedBy = true;
}

/**
 * How the run's gate answered, as a door that acts as its person reads it: the person it
 * settled; the no-administrator answer, where setup work runs as no one; a database the gate
 * does not hold (one not on this machine); or not yet, before the gate has run. Only the second
 * is "no one": the last two are unknowns, never a reason to act as nobody.
 *
 * @experimental
 */
export type GateAnswer =
  | { kind: "person"; person: ResolvedPerson }
  | { kind: "no-administrator" }
  | { kind: "not-held" }
  | { kind: "not-yet" };

/**
 * The run's gate answer, read from what the gate recorded.
 *
 * @experimental
 */
export function runGateAnswer(): GateAnswer {
  if (held) {
    return settled?.kind === "person"
      ? { kind: "person", person: settled }
      : { kind: "no-administrator" };
  }
  return passedBy ? { kind: "not-held" } : { kind: "not-yet" };
}

/**
 * Holds the run's consent to deleting data to `refusal`: where a consent is honoured, the run
 * records the refusal and throws it, before anything is deleted. Recorded, so the run ends with it
 * (`runConsentRefusal`) whatever its command made of the error on the way out.
 */
export function refuseDataLossConsent(refusal: CliError): void {
  holdDataLossConsentTo(() => {
    consentRefused = refusal;
    throw refusal;
  });
}

/**
 * The refusal of a consent to delete data this run met, if it met one: the error the run ends
 * with, exit 2, in place of whatever its command made of it.
 *
 * @experimental
 */
export function runConsentRefusal(): CliError | undefined {
  return consentRefused;
}

/**
 * The person the run acts as: resolved at the run's first connection to a database on this
 * machine. Undefined before then, for setup work before any administrator exists, and on a
 * database that is not on this machine.
 *
 * @experimental
 */
export function runActingPerson(): ActingPerson | undefined {
  return settled;
}

/**
 * Who a command's records name: the person the run acts as, by id and name, where it resolved
 * one; undefined otherwise, for the writer's own default, the system.
 *
 * @experimental
 */
export function runPersonRef(): { id: string; name: string } | undefined {
  return settled?.kind === "person"
    ? { id: settled.userId, name: settled.name }
    : undefined;
}
