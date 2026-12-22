/**
 * Ending a run that cannot go on: stopping when setting up the app's
 * files fails, refusing a project set up for another package manager, and
 * the message for a step after the install that failed.
 */

import { installErrorCode } from "@nextlyhq/telemetry";

import { redactConnection, scrubbed } from "../lib/connection-string";
import { ui as p } from "../output/ui";
import type { PackageManager } from "../types";
import { stopInstall } from "../usage-data/exit";
import { packageManagerSignals } from "../utils/detect";

/**
 * Stop a run that failed while setting up the app's files: say why, and end
 * the run, recording where it failed. One place for it, since both the check
 * of the templates before anything is written and the writing itself end
 * this way.
 */
export function stopAtConfig(
  error: unknown,
  databaseUrl: string | undefined,
  commandArguments: readonly string[]
): Promise<never> {
  p.cancel(
    scrubbed(
      redactConnection((error as Error).message, databaseUrl),
      commandArguments
    )
  );
  return stopInstall(1, {
    step: "create_files",
    error_code: installErrorCode(error, "config"),
  });
}

/**
 * The message for a step after the install that failed: what failed and why,
 * where the project is, and the commands that finish it there, in order.
 */
export function stepFailedMessage(
  failed: string,
  cwd: string,
  commands: readonly string[]
): string {
  return [
    failed,
    `The project is in ${cwd}. To finish it, run there once the cause is fixed:`,
    ...commands.map(command => `  ${command}`),
  ].join("\n");
}

/**
 * Stop, with nothing written, when anything says the project at `appDir` (or
 * the workspace it joins) is set up for another manager than `selected`:
 * installing with a second one leaves two lockfiles, or is refused part-way by
 * Corepack where a manager is declared. Each signal is checked on its own, so
 * a stale lockfile beside another is as mixed as either disagreeing.
 */
export async function refuseMixedManagers(
  appDir: string,
  selected: PackageManager,
  folder: { emptied?: boolean } = {}
): Promise<void> {
  const signals = await packageManagerSignals(appDir, folder);
  if (signals.every(signal => signal.manager === selected)) return;
  const setUp = signals
    .map(signal => `${signal.manager} (${signal.what})`)
    .join(" and ");
  const managers = [...new Set(signals.map(signal => signal.manager))];
  const remedy =
    managers.length === 1
      ? `Leave out --package-manager, or pass --package-manager ${managers[0]}.`
      : "Make the project use one manager, then pass that one to --package-manager, or leave the flag out.";
  p.cancel(
    `This project is set up for ${setUp}; installing it with ${selected} ` +
      `would mix package managers. ${remedy} Nothing was written.`
  );
  return stopInstall(1, { step: "review", error_code: "unknown" });
}
