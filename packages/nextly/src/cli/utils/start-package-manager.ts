/**
 * Starts the project's package manager, the same way on every system.
 *
 * On Windows npm, pnpm and yarn are `.cmd` files: `cross-spawn` starts them
 * and hands each argument over whole, so a folder's path, a version or a range
 * means the same there as anywhere else. Every start of a package manager goes
 * through here, and none uses Node's `shell` option.
 *
 * @module cli/utils/start-package-manager
 */
// The package has no types of its own. Named here, so a package whose type check reads this
// source finds them too, not only this package's own.
// oxlint-disable-next-line typescript/triple-slash-reference
/// <reference path="./cross-spawn.d.ts" />
import type { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

import crossSpawn from "cross-spawn";

/**
 * The file of `name` in a folder of the PATH, on Windows. Beside Node, where
 * npm is installed with it, when no folder of the PATH has one.
 */
function installedManager(name: string): string {
  // The system's own variables, read as it runs: neither changes what is built.
  // oxlint-disable-next-line turbo/no-undeclared-env-vars
  const { PATH = "", PATHEXT = "" } = process.env;
  const extensions = (PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";");
  // An entry may stand in quotes, which are no part of the folder's name.
  for (const entry of PATH.split(";")) {
    const folder = entry.replace(/^"(.*)"$/, "$1");
    if (!isAbsolute(folder)) continue;
    const file = extensions
      .map(extension => join(folder, `${name}${extension}`))
      .find(existsSync);
    if (file !== undefined) return file;
  }
  return join(dirname(process.execPath), name);
}

/** `spawn`, for a package manager by its name: called as `node:child_process`'s own. */
export const startPackageManager = ((
  name: string,
  args: readonly string[],
  options: object
) =>
  crossSpawn(
    process.platform === "win32" ? installedManager(name) : name,
    args,
    options
  )) as typeof spawn;
