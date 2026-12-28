/**
 * Whether this run's environment files came from a folder other than the
 * project a plugin is added to. A command started in one project with
 * `--cwd` naming another has the first project's environment loaded, so the
 * database it names is that project's, not the one the plugin goes into.
 * Each step that would reach the project's database asks this one question
 * and leaves the database alone where the answer is a folder.
 *
 * @module cli/commands/plugins-add/environment-elsewhere
 */
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

import { environmentFolder } from "../../environment";

/**
 * A folder as the system names it, links followed, so a folder and a link
 * to it (`/var` and `/private/var` on macOS) are one; the path as written,
 * resolved, where it is not there to follow.
 */
function realFolder(folder: string): string {
  try {
    return realpathSync.native(folder);
  } catch {
    return resolve(folder);
  }
}

/**
 * The folder the environment files were read from where it is not
 * `project`; undefined where it is `project`, reached by any path, or no
 * environment was loaded.
 */
export function environmentReadElsewhere(project: string): string | undefined {
  const environment = environmentFolder();
  return environment !== undefined &&
    realFolder(environment) !== realFolder(project)
    ? environment
    : undefined;
}
