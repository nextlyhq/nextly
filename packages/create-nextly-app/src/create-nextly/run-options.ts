/**
 * What a run starts from: its options with the plan answers read into
 * them, and the project name used when installing in the current folder.
 */

import path from "path";

import { databaseTypeFor, projectTypeFor } from "../plan/from-flags";
import { DEFAULT_PROJECT_NAME } from "../prompts/project-name";
import type { CreateNextlyOptions } from "../types";

/**
 * Pick a safe project name when the user has chosen "install in cwd".
 *
 * `path.basename("/")` returns `""`, which would silently propagate through
 * the scaffold (the `isFreshProject && projectName` guard later in this
 * file evaluates false on empty strings) and leave the user with a half-
 * scaffolded directory. Also defends against directory names that aren't
 * valid as the `package.json` "name" field (npm forbids uppercase, etc).
 */
export function cwdProjectName(cwd: string): string {
  const basename = path.basename(cwd);
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(basename)) {
    return DEFAULT_PROJECT_NAME;
  }
  return basename;
}

/**
 * The options with each of `planAnswers` read into the option it answers
 * (the template, the database, the skills) where that option is left out,
 * so a call's plan answers choose what is made, not only what is checked.
 */
export function withPlanAnswers(
  options: CreateNextlyOptions
): CreateNextlyOptions {
  const answers = options.planAnswers;
  if (!answers) return options;
  return {
    ...options,
    projectType:
      options.projectType ?? (answers.start && projectTypeFor(answers.start)),
    database: options.database ?? (answers.db && databaseTypeFor(answers.db)),
    // Read for a new project and an existing app alike: either installs what
    // the host needs.
    host: options.host ?? answers.host,
    skills: options.skills ?? (answers.agents && answers.agents.length > 0),
    agents: options.agents ?? answers.agents,
  };
}
