/**
 * `--site <name>`: the global option that runs a command on a saved site, through the site's
 * command door. Only a command built from an operation on the `site` door may take it; any other
 * command, a command registered by hand included, refuses it before its action runs, so nothing is
 * loaded, read or changed, and the run ends with 2: refused until the command is run where it
 * runs.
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

/** The programs `--site` was added to, so a second build adds neither the option nor the check. */
const withSiteFlag = new WeakSet<Command>();

/**
 * Adds `--site <name>` to `program` as a global option, and refuses it, before any action runs,
 * on every command `runsOnSite` does not accept, naming the command and the door.
 */
export function addSiteFlag(
  program: Command,
  runsOnSite: (command: Command) => boolean,
  pathOf: (command: Command) => string
): void {
  if (withSiteFlag.has(program)) return;
  withSiteFlag.add(program);
  program.option("--site <name>", SITE_HELP);
  program.hook("preAction", (_program, actionCommand) => {
    if (actionCommand.optsWithGlobals().site === undefined) return;
    if (runsOnSite(actionCommand)) return;
    actionCommand.error(
      `error: "${pathOf(actionCommand)}" does not run on a saved site: it is not on the site door, so it cannot take --site.`,
      { exitCode: 2, code: "nextly.siteDoorRefused" }
    );
  });
}
