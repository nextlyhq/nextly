/**
 * What `nextly upgrade`'s operation runs with, from the command line: the package work, the start
 * line, the dry run's wording and the run's logger. Handed to the operation by the command line's
 * program (`provideUpgradeCommandLine`), never imported by it: core's operation list is read by a
 * running site's build too, and this work stops package managers and ends the process, which no
 * site may reach.
 *
 * Each piece is loaded only when an upgrade runs, so declaring the program loads none of them.
 *
 * @module cli/commands/upgrade-command-line
 */
import type { UpgradeCommandLine } from "../../operations/core/upgrade";
import type { GlobalOptions } from "../context";

/** Loads what an upgrade runs with, once it runs. */
export async function loadUpgradeCommandLine(): Promise<UpgradeCommandLine> {
  const [context, dryRun, environment, build, packages] = await Promise.all([
    import("../context"),
    import("../dry-run"),
    import("../environment"),
    import("../render/build"),
    import("./upgrade-packages/upgrade-packages"),
  ]);
  return {
    upgradePackages: packages.upgradePackages,
    announceStart: environment.announceStart,
    // The dry run's own wording, less its closing line, which the command line prints itself.
    planSteps: report => dryRun.dryRunLines(report).slice(0, -1),
    // From the program's own options, so `--quiet`, `--verbose` and `--no-color` read as on
    // every command.
    logger: () =>
      context.createContext(
        build.programBuiltFromList()?.opts<GlobalOptions>() ?? {}
      ).logger,
  };
}
