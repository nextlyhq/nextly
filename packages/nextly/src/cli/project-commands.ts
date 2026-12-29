/**
 * The commands a project's own collections and Singles add to the program (`nextly posts list`),
 * read from its configuration for a run whose words no command of the program has.
 *
 * The entry point loads this inside a project alone, for such a word (`projectWordsTyped`), once
 * the run's environment files are read. The configuration is loaded as every command loads it, so
 * a collection added, renamed or removed there has its commands, or none, on the next run; it
 * opens no database, and prints nothing of its own for a project that loads. What the
 * configuration or a plugin's setup prints goes where the run's own printing does.
 *
 * @module cli/project-commands
 * @experimental
 */
import { resolve } from "node:path";

import type { Command } from "commander";

import type { ContentView } from "../operations/core/content/views";
import {
  loadProjectConfig,
  projectOperations,
} from "../operations/core/discover/catalogue";

import { wordsNameSite } from "./door-client/target";
import { readFurtherEnvironment } from "./environment";
import { reportCliError } from "./errors/report";
import { projectOutsideRun } from "./project-folder";
import { outputModeOf } from "./render/output-mode";
import { printingAsRun } from "./render/run-rendered";

/** Said after why the project's commands can't be made, before the word is refused as unknown. */
const CORE_ALONE =
  "The commands of the project's collections and Singles are made from its configuration, so this run knows only core's.\n";

/**
 * The views of the project in `folder`, for a run of `words`, loaded there: where `--cwd` names another folder than the
 * run's own, in that folder and with what its environment files add, as project work is.
 */
async function viewsIn(
  folder: string,
  configPath: string | undefined,
  words: readonly string[]
): Promise<readonly ContentView[]> {
  const startedIn = process.cwd();
  const elsewhere = projectOutsideRun(folder) !== undefined;
  if (elsewhere) {
    readFurtherEnvironment(folder);
    process.chdir(folder);
  }
  // Read once the folder's environment files are, which may ask for JSON too. No command is found
  // for the words yet, so the flag is looked for among them.
  const mode = outputModeOf({ json: words.includes("--json") }, process.env);
  try {
    return await printingAsRun(mode, async () => {
      const project = await loadProjectConfig(folder, configPath, {
        builderDefinitions: "refuse",
      });
      return project === undefined
        ? []
        : (await projectOperations(project)).views;
    });
  } finally {
    if (elsewhere) process.chdir(startedIn);
  }
}

/**
 * `program` built again by `build` with every collection's and Single's own command, for a run of
 * `words` (those typed after `nextly`) whose `typed` ones lead to no command it has: the run then
 * reaches the one typed, or is refused with the nearest names, the project's among them.
 *
 * `program` itself where the configuration can't be loaded, or its names make no program: why is
 * printed as any command prints it, and the word is then refused as unknown, so nothing a project
 * declares keeps the program from starting. And where the run asks for a saved site and `typed`
 * names nothing here: the names a refusal suggests would be this project's, which that site may
 * keep from the person asking.
 */
export async function withProjectCommands(
  program: Command,
  build: (views: readonly ContentView[]) => Command,
  { typed, words }: { typed: readonly string[]; words: readonly string[] }
): Promise<Command> {
  const globals = program.opts<{
    config?: string;
    cwd: string;
    verbose?: boolean;
    color?: boolean;
  }>();
  try {
    const views = await viewsIn(resolve(globals.cwd), globals.config, words);
    const named = views.some(({ command }) =>
      typed.every((word, at) => command[at] === word)
    );
    return named || !wordsNameSite(words) ? build(views) : program;
  } catch (error) {
    reportCliError(error, {
      verbose: globals.verbose === true,
      noColor: globals.color === false,
    });
    process.stderr.write(CORE_ALONE);
    return program;
  }
}
