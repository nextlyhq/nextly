/**
 * What `nextly upgrade`'s operation runs with, from the command line: the package work, the start
 * line, the dry run's wording, the run's logger and the coding tools' refresh. Handed to the operation by the command line's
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
  const [context, dryRun, environment, build, packages, codingTools] =
    await Promise.all([
      import("../context"),
      import("../dry-run"),
      import("../environment"),
      import("../render/build"),
      import("./upgrade-packages/upgrade-packages"),
      import("./upgrade-coding-tools"),
    ]);
  /** The program's own options, as every command reads them. */
  const globals = (): GlobalOptions =>
    build.programBuiltFromList()?.opts<GlobalOptions>() ?? {};
  return {
    upgradePackages: packages.upgradePackages,
    announceStart: environment.announceStart,
    // The dry run's own wording, less its closing line, which the command line prints itself.
    planSteps: report => dryRun.dryRunLines(report).slice(0, -1),
    // From the program's own options, so `--quiet`, `--verbose` and `--no-color` read as on
    // every command.
    logger: () => context.createContext(globals()).logger,
    // Run by the release just installed, given the run's `--config`, its lines through the run's
    // logger, so `--json` keeps them off standard output. A dry run's plan carries the refresh as
    // a step of its own, so it says nothing here.
    refreshCodingTools: ({ projectDir, dryRun: planOnly, version }) => {
      const options = globals();
      const { logger } = context.createContext(options);
      return codingTools.refreshCodingTools(
        {
          projectDir,
          dryRun: planOnly,
          after: "upgrade",
          ...(options.config === undefined
            ? {}
            : { configPath: options.config }),
        },
        {
          runNode: codingTools.nodeRunner(
            undefined,
            version === undefined
              ? undefined
              : codingTools.endStoppedAt(version)
          ),
          log: planOnly ? () => {} : line => logger.info(line),
          warn: line => logger.warn(line),
        }
      );
    },
  };
}
