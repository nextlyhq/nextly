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
import { readFile } from "node:fs/promises";
import path from "node:path";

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

/** What the types step did for an app that already exists. */
export type ExistingAppTypes =
  /** Generation ran, for the file the config names. */
  | { written: true; file: string }
  /** Nothing was generated: why, as the person is told, with the command. */
  | { written: false; why: string };

/**
 * Generate an existing app's types with its own `nextly generate:types`, once
 * its packages are installed and its config written, unless the file the
 * config names is the person's own: neither Nextly's placeholder nor the
 * generator's output. That file is kept, and the caller says so. So is one
 * that cannot be read, and generation does not run where the config names
 * its file in a way that cannot be told (`typesFile` undefined, from
 * `configuredTypesFile`). A failed generation is a {@link FirstFilesError}
 * with the command to run again, and the app keeps every other change the
 * run made.
 */
export async function writeExistingAppTypes(
  cwd: string,
  packageManager: PackageManager,
  typesFile: string | undefined,
  run: RunCommand = runInProject
): Promise<ExistingAppTypes> {
  const command = nextlyCommand(packageManager, ["generate:types"]);
  if (typesFile === undefined) {
    return {
      written: false,
      why: `Where nextly.config.ts puts the types cannot be read from it: typescript.outputFile, or the config holding it, is set through a variable, a call other than defineConfig, or a spread. So the file the types would go to cannot be told, and they were not generated, so that no file of yours is written over. Run ${command.shown} to generate them.`,
    };
  }
  let present: string | null;
  try {
    present = await readTypesFile(cwd, typesFile);
  } catch (error) {
    // A file that cannot be read may still be one generation can write
    // over, and what it holds cannot be told: it is kept.
    return {
      written: false,
      why: `${typesFile} could not be read (${(error as NodeJS.ErrnoException).code ?? "unknown error"}), so the types were not generated into it. Run ${command.shown} once it can be read.`,
    };
  }
  if (present !== null && !replaceableTypesFile(present)) {
    return {
      written: false,
      why: `${typesFile} is your own file, not Nextly's generated types or its placeholder, so the types were not generated into it. Move it, or set typescript.outputFile in nextly.config.ts to another path, then run ${command.shown}.`,
    };
  }
  try {
    await run(command.file, command.args, cwd, await projectEnvironment(cwd));
  } catch (error) {
    throw new FirstFilesError("Generating the types", failureReason(error), [
      command.shown,
    ]);
  }
  return { written: true, file: typesFile };
}

/**
 * A types file's text, or null where there is none; any other failure to
 * read it is thrown. Resolved against the project as the generator resolves
 * it, so an absolute path is that path.
 */
async function readTypesFile(
  cwd: string,
  typesFile: string
): Promise<string | null> {
  try {
    return await readFile(path.resolve(cwd, typesFile), "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** The mark the generator writes into the types it generates. */
const GENERATED_MARK = "@generated by Nextly TypeGenerator";

/** Whether a types file is Nextly's placeholder (`generateTypesDirectory`), which names itself. */
const isPlaceholder = (text: string): boolean =>
  text.includes("Nextly Generated Types") && /^export \{\};$/m.test(text);

/**
 * Whether a types file may be replaced by generation: Nextly's placeholder,
 * or the generator's own output, which carries its mark.
 */
function replaceableTypesFile(text: string): boolean {
  return isPlaceholder(text) || text.includes(GENERATED_MARK);
}

/**
 * Whether the types a successful generation left declare no collection and
 * no Single, as a project whose schema is still empty has them: the `Config`
 * interface's `collections` and `singles` maps hold nothing, or there are no
 * generated types at all. `nextly generate:types` writes none for a schema
 * with nothing in it, and exits 0, so Nextly's placeholder (or no file) is
 * still where they go. Undefined where the file cannot be read or is neither.
 */
export async function generatedTypesAreEmpty(
  cwd: string,
  typesFile: string
): Promise<boolean | undefined> {
  const text = await readTypesFile(cwd, typesFile).catch(() => undefined);
  if (text === undefined) return undefined;
  if (text === null || isPlaceholder(text)) return true;
  if (!text.includes("export interface Config {")) return undefined;
  const empty = (map: string) =>
    new RegExp(`^\\s*${map}: \\{\\s*\\};`, "m").test(text);
  return empty("collections") && empty("singles");
}
