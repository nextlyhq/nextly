/**
 * `--site <name>`: the option that runs a command on a saved site, through the site's command
 * door. Every command built from the operation list takes it, after its words; one whose operation
 * is not on the `site` door refuses it before its action runs, so nothing is loaded, read or
 * changed, and the run ends with 2: refused until the command is run where it runs.
 *
 * It is declared on each built command rather than on the program: a program option is parsed
 * wherever it is typed, so it would take the value of a command registered by hand that has a
 * `--site` of its own (`generate:widget --site`). Commands registered by hand keep the options
 * they declare until they move onto the list.
 *
 * What a run on a saved site does is the run path's; this module only decides which commands may
 * be asked to.
 *
 * @module cli/render/site-flag
 * @experimental
 */
import type { Command } from "commander";

/** The help line `--site` carries. */
export const SITE_HELP = "Run on this saved site, through its command door";

/** The programs the refusal was installed on, so a second build installs it once. */
const withSiteCheck = new WeakSet<Command>();

/** The commands built from the list that take `--site`. */
const takesSite = new WeakSet<Command>();

/** Declares `--site <name>` on `command`, a command built from the operation list. */
export function declareSiteFlag(command: Command): void {
  command.option("--site <name>", SITE_HELP);
  takesSite.add(command);
}

/**
 * Whether `command` is one built from the operation list, which takes `--site` and so may run on
 * a saved site.
 */
export function takesSiteFlag(command: Command): boolean {
  return takesSite.has(command);
}

/**
 * Refuses `--site`, before any action runs, on every built command `runsOnSite` does not accept,
 * naming the command and the door. A command registered by hand is left to its own options.
 */
export function addSiteFlag(
  program: Command,
  runsOnSite: (command: Command) => boolean,
  pathOf: (command: Command) => string
): void {
  if (withSiteCheck.has(program)) return;
  withSiteCheck.add(program);
  program.hook("preAction", (_program, actionCommand) => {
    if (!takesSite.has(actionCommand)) return;
    if (actionCommand.opts<{ site?: string }>().site === undefined) return;
    if (runsOnSite(actionCommand)) return;
    actionCommand.error(
      `error: "${pathOf(actionCommand)}" does not run on a saved site: it is not on the site door, so it cannot take --site.`,
      { exitCode: 2, code: "nextly.siteDoorRefused" }
    );
  });
}
