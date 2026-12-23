/**
 * Writes a new project's generated types and its first migration, through
 * the project's own `nextly generate:types` and `nextly migrate:create`, once
 * its packages and features are installed. Both are what the first deploy
 * needs, so they come before the first commit. Neither reads the database:
 * the types come from the config, and the migration from the config and the
 * migrations folder.
 *
 * @module installers/first-files
 */
import type { PackageManager } from "../types";

import {
  type ProjectCommand,
  type RunCommand,
  failureReason,
  nextlyCommand,
  projectEnvironment,
  runInProject,
} from "./project-cli";

/** The name the first migration's files carry. */
const FIRST_MIGRATION_NAME = "initial";

/** One of the two steps, with the words a failure is named by. */
interface FirstFileStep {
  /** What the step does, as a failure names it: "Generating the types". */
  doing: string;
  command: ProjectCommand;
}

/** The two steps for a project installed with `packageManager`, in order. */
function firstFileSteps(packageManager: PackageManager): FirstFileStep[] {
  return [
    {
      doing: "Generating the types",
      command: nextlyCommand(packageManager, ["generate:types"]),
    },
    {
      doing: "Writing the first migration",
      command: nextlyCommand(packageManager, [
        "migrate:create",
        FIRST_MIGRATION_NAME,
      ]),
    },
  ];
}

/** The commands that write the types and the first migration, in order, as typed. */
export function firstFilesCommands(packageManager: PackageManager): string[] {
  return firstFileSteps(packageManager).map(step => step.command.shown);
}

/** A step that failed: what it was doing, why, and the commands that finish both steps. */
export class FirstFilesError extends Error {
  constructor(
    readonly doing: string,
    readonly reason: string,
    /** The failed step's command, then any step after it. */
    readonly commands: readonly string[]
  ) {
    super(`${doing} failed: ${reason}`);
    this.name = "FirstFilesError";
  }
}

/**
 * Runs both steps in `cwd`, in order, in the environment the project's
 * `.env` decides. Stops at the first that fails with a {@link FirstFilesError}.
 */
export async function writeFirstFiles(
  cwd: string,
  packageManager: PackageManager,
  run: RunCommand = runInProject
): Promise<void> {
  const env = await projectEnvironment(cwd);
  const steps = firstFileSteps(packageManager);
  for (const [at, step] of steps.entries()) {
    try {
      await run(step.command.file, step.command.args, cwd, env);
    } catch (error) {
      throw new FirstFilesError(
        step.doing,
        failureReason(error),
        steps.slice(at).map(remaining => remaining.command.shown)
      );
    }
  }
}
