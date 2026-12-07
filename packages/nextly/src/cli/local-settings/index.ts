/**
 * The person's own Nextly settings folder on this machine, and the one way a
 * file there that only the person may read is read and written.
 *
 * The folder is the one the usage-data consent file already lives in, found
 * by `@nextlyhq/telemetry/settings-folder`, so the product keeps one Nextly
 * folder per person and computes where it is in one place. It is never the
 * project folder: what is kept here belongs to the person, not to a project
 * a team shares.
 *
 * A private file is readable and writable by the person alone (mode 0600 in
 * a folder of mode 0700 on systems with those modes), written whole to a new
 * file beside it and renamed over, so a stop mid-write leaves the previous
 * file and never half of one. One found readable by anyone else is tightened
 * before it is read.
 *
 * @module cli/local-settings
 */
import {
  chmod,
  mkdir,
  readFile,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname } from "node:path";

import { nextlySettingsFolder } from "@nextlyhq/telemetry/settings-folder";

/** Whether the system has POSIX file modes; Windows keeps its own rights. */
const hasModes = process.platform !== "win32";

/** The person's Nextly settings folder. Computed only; not created. */
export function settingsFolder(): string {
  return nextlySettingsFolder();
}

/**
 * A private file's contents, or null when there is none. A file that anyone
 * but the person could read is made private first.
 */
export async function readPrivateFile(path: string): Promise<string | null> {
  try {
    if (hasModes && ((await stat(path)).mode & 0o077) !== 0) {
      await chmod(path, 0o600);
    }
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Write a private file whole, making its folder if needed and making that
 * folder private too.
 */
export async function writePrivateFile(
  path: string,
  contents: string
): Promise<void> {
  const folder = dirname(path);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  if (hasModes) await chmod(folder, 0o700);
  const next = `${path}.${process.pid}.next`;
  await writeFile(next, contents, { mode: 0o600, flag: "w" });
  // `mode` applies only when the file is created; one left behind by a
  // write that stopped keeps its own, so set it before it replaces the file.
  if (hasModes) await chmod(next, 0o600);
  await rename(next, path);
}
