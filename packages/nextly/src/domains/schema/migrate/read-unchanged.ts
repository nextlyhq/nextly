/**
 * What the migration files read so far say, kept while each file stays as it
 * was.
 *
 * A Schema Builder save reads the project's migration history whole, several
 * times: the history checks `nextly migrate` makes, the line its snapshots
 * form, the translation tables its files make. Each new migration adds a file
 * and a snapshot of the whole schema to that history, so read again every
 * time, each save grew slower with every migration written. A file is written
 * once and not edited, so what a reader takes from it is kept and handed back
 * while the file is the same file, unchanged and under the same name: the same
 * device and inode, size, modification time to the nanosecond, and name. A file edited or replaced reads
 * anew, and so does one modified within the last {@link SETTLED_MS}, whose
 * time a second write in the same tick of a coarse file system clock would not
 * move. A save's preview links the history into its scratch folder, so the
 * links are the same files and are answered from what was read of the folder.
 *
 * Kept on `globalThis`, as the HMR listener keeps its state: `next dev`
 * evaluates a module again whenever it rebuilds a route, which a module
 * variable would not survive.
 *
 * @module domains/schema/migrate/read-unchanged
 */
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";

/** What one reader kept of each file, by `device:inode:size:modification time:name`. */
type Kept<T> = Map<string, T>;

/**
 * How long ago a file must have been modified for what was read of it to be
 * kept: a file system whose clock ticks coarsely gives two writes in one tick
 * the same modification time, so a file read within a tick of its last write
 * may yet be written again without its time moving.
 */
const SETTLED_MS = 2_000;

/** At most this many files per reader: each new migration adds one, so a long session is bounded. */
const MOST_KEPT = 20_000;

const processWide = globalThis as {
  __nextly_readUnchanged?: Map<string, Kept<unknown>>;
};

/** The process's kept answers of the reader `reader`, read from `globalThis` on each use. */
function keptBy<T>(reader: string): Kept<T> {
  const all = (processWide.__nextly_readUnchanged ??= new Map());
  let kept = all.get(reader);
  if (kept === undefined) {
    kept = new Map();
    all.set(reader, kept);
  }
  return kept as Kept<T>;
}

/**
 * What `read` takes from the text of the file at `path`, read from disk only
 * when it is not the same unchanged file a read by `reader` was made of.
 * `read` must answer from the text alone: what it is handed back is shared by
 * every later read of the same file.
 */
export async function readUnchanged<T>(
  reader: string,
  path: string,
  read: (text: string) => T
): Promise<T> {
  const { dev, ino, size, mtimeNs, mtimeMs } = await stat(path, {
    bigint: true,
  });
  // With the file's name: a reader may take the migration's name from it, and a file renamed in
  // place keeps its inode, size and time.
  const key = `${dev}:${ino}:${size}:${mtimeNs}:${basename(path)}`;
  const kept = keptBy<T>(reader);
  if (kept.has(key)) return kept.get(key) as T;
  const value = read(await readFile(path, "utf-8"));
  if (Date.now() - Number(mtimeMs) < SETTLED_MS) return value;
  if (kept.size >= MOST_KEPT) {
    // The oldest go first: a Map iterates in the order its keys were set.
    const oldest = kept.keys().next();
    if (!oldest.done) kept.delete(oldest.value);
  }
  kept.set(key, value);
  return value;
}
