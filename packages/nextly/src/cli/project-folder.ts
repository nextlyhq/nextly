/**
 * Whether a run given `--cwd` names another project than the folder it was
 * run in.
 *
 * The run's database settings were read in the folder it was run in, so a
 * run that reads another project's configuration would work on this
 * folder's database. A command that reads or changes the site's data is
 * refused then, before anything is read: the run path's commands and the
 * trash commands ask this one question.
 *
 * @module cli/project-folder
 */
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

/** `folder` as the file system names it, through any link; as given where it can't be read. */
function realFolder(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    return resolve(folder);
  }
}

/**
 * The project `cwd` names and the folder the run was run in, both as the file
 * system names them, where they differ; undefined where `--cwd` was not given
 * or names the same folder.
 */
export function projectOutsideRun(
  cwd: string | undefined
): { project: string; ranIn: string } | undefined {
  if (cwd === undefined) return undefined;
  const ranIn = realFolder(process.cwd());
  const project = realFolder(cwd);
  return project === ranIn ? undefined : { project, ranIn };
}
