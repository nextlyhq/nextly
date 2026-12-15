/**
 * A copy of the project files a run of `nextly plugins add` may change, taken
 * before it changes any, and the way back to it.
 *
 * Two kinds of path are kept. A file is kept as its bytes, or as "not there".
 * A folder, such as the one generated types go to, is kept as every file in
 * it, so a file the run adds there is removed again. Putting the copy back
 * writes every kept file whose bytes differ, removes every file the run added,
 * and then removes each folder the run made that is empty again.
 *
 * @module cli/commands/plugins-add/file-snapshot
 */
import {
  mkdir,
  readFile,
  readdir,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

/** What a snapshot holds of one file: its bytes, or null where there was none. */
type Kept = Buffer | null;

/** The paths to keep, each absolute or relative to the project. */
export interface SnapshotPaths {
  /** Files, each kept as its bytes or as missing. */
  files: readonly string[];
  /** Folders, each kept as every file under it, and as missing where it isn't there. */
  folders?: readonly string[];
}

/** A copy of the project's files as they were, and the way back to it. */
export interface FileSnapshot {
  /** Every file the copy holds, as a path from the project, in a stable order. */
  readonly paths: readonly string[];
  /**
   * The files whose content now differs from the copy, or which were added
   * or removed since it was taken, as paths from the project.
   */
  changed(): Promise<string[]>;
  /**
   * Puts every file back as it was: writes back the ones that differ,
   * removes the ones added, and removes the folders made since that are empty
   * again. Answers the files it put back, as paths from the project.
   */
  restore(): Promise<string[]>;
}

/** The bytes of `file`, or null where there is no file. */
async function bytesOf(file: string): Promise<Kept> {
  try {
    return await readFile(file);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** Whether `error` says the path is not there. */
function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** Every file under `dir`, as absolute paths; none where it is not there. */
async function filesUnder(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
  const found: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    // A link is not followed: what it points to is not the folder's own.
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) found.push(...(await filesUnder(path)));
    else found.push(path);
  }
  return found;
}

/** The folders from `path`'s parent up to `root`, not `root` itself, that are not there now. */
async function missingFolders(path: string, root: string): Promise<string[]> {
  const missing: string[] = [];
  let dir = dirname(path);
  while (dir !== root && dir.startsWith(root + sep)) {
    try {
      await stat(dir);
      break;
    } catch (error) {
      if (!isMissing(error)) throw error;
      missing.push(dir);
      dir = dirname(dir);
    }
  }
  return missing;
}

/** Whether two kept states are the same. */
function same(a: Kept, b: Kept): boolean {
  if (a === null || b === null) return a === b;
  return a.equals(b);
}

/**
 * Takes the copy: the bytes of every file `paths` names, and of every file in
 * each folder it names. A path outside `root` is kept too, as a workspace's
 * lockfile at its root is.
 */
export async function takeFileSnapshot(
  root: string,
  paths: SnapshotPaths
): Promise<FileSnapshot> {
  const project = resolve(root);
  const kept = new Map<string, Kept>();
  // Each folder that was not there, so one the run makes is removed again.
  const absentFolders = new Set<string>();
  const folders = (paths.folders ?? []).map(each => resolve(project, each));

  for (const file of paths.files) {
    const path = resolve(project, file);
    kept.set(path, await bytesOf(path));
    for (const dir of await missingFolders(path, project)) {
      absentFolders.add(dir);
    }
  }
  for (const folder of folders) {
    for (const file of await filesUnder(folder)) {
      kept.set(file, await bytesOf(file));
    }
    for (const dir of await missingFolders(join(folder, "."), project)) {
      absentFolders.add(dir);
    }
    try {
      await stat(folder);
    } catch (error) {
      if (!isMissing(error)) throw error;
      absentFolders.add(folder);
    }
  }

  const shown = (path: string) => relative(project, path).split(sep).join("/");

  /** Every path to compare now: those kept, and any file a kept folder holds now. */
  async function pathsNow(): Promise<string[]> {
    const now = new Set(kept.keys());
    for (const folder of folders) {
      for (const file of await filesUnder(folder)) now.add(file);
    }
    return [...now].sort();
  }

  return {
    paths: [...kept.keys()].map(shown).sort(),
    async changed() {
      const differ: string[] = [];
      for (const path of await pathsNow()) {
        if (!same(kept.get(path) ?? null, await bytesOf(path))) {
          differ.push(shown(path));
        }
      }
      return differ;
    },
    async restore() {
      const put: string[] = [];
      for (const path of await pathsNow()) {
        const was = kept.get(path) ?? null;
        if (same(was, await bytesOf(path))) continue;
        if (was === null) {
          await rm(path, { force: true });
        } else {
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, was);
        }
        put.push(shown(path));
      }
      // Deepest first, so a folder's own folders go before it.
      const made = [...absentFolders].sort((a, b) => b.length - a.length);
      for (const dir of made) {
        try {
          await rmdir(dir);
        } catch {
          // Not empty, or gone already: a folder that holds anything is left.
        }
      }
      return put;
    },
  };
}
