/**
 * Move a site's local uploads between the folder it used to keep them in
 * (`public/uploads`) and the one it keeps them in now (`.nextly/uploads`),
 * without losing a file or changing an address. `nextly media move-uploads`
 * runs it; `--back` runs it the other way.
 *
 * Every stored address keeps answering throughout: local storage reads a
 * file from either folder, and the address (`/uploads/<key>`) names the key,
 * not the folder. So a move can stop at any point and be run again.
 *
 * Each file is:
 * 1. copied to a temporary name beside its new place, flushed to disk;
 * 2. checked: the copy's SHA-256 must equal the original's;
 * 3. given the original's modification time, so the validator the uploads
 *    route sends (from size and time) and every copy a browser or CDN holds
 *    stay valid;
 * 4. put in place without replacing anything there;
 * 5. recorded in the journal (`.nextly/uploads-move.ndjson`);
 * 6. and only then deleted from where it was, if it has not changed since.
 * A file already at its new place with the same bytes (a run that stopped
 * between steps 4 and 6) has its original deleted; one with other bytes is a
 * conflict: both are kept and named, and the run ends unfinished.
 *
 * Before anything moves, the location record (`local-uploads-location`) is
 * written, so a server running meanwhile writes new uploads to the folder
 * being moved to.
 *
 * @module storage/local-uploads-move
 * @experimental
 */
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, type Stats } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { pipeline } from "node:stream/promises";

import { NextlyError } from "../errors/nextly-error";

import { isWithin } from "./adapters/local-adapter";
import { writeUploadsLocation } from "./adapters/local-uploads-location";

/** Which way the files go: into the current folder, or back out of it. */
export type UploadsMoveDirection = "forward" | "back";

/** What a move works on. */
export interface UploadsMoveOptions {
  /** Where local storage keeps uploads now (`.nextly/uploads`). */
  currentFolder: string;
  /** Where it kept them before (`public/uploads`). */
  previousFolder: string;
  /** `forward` moves into `currentFolder`; `back` moves out of it. */
  direction: UploadsMoveDirection;
  /**
   * The app's root and the uploads' URL prefix, to find the route that
   * serves files once they are outside `public/` (a forward move only).
   */
  appRoot: string;
  baseUrl: string;
  /** Moves forward without finding that route, for an app serving it another way. */
  skipRouteCheck?: boolean;
  /**
   * The device a folder is on, for telling a mounted disk apart; the file
   * system's own answer unless a test gives one.
   */
  deviceOf?: (folder: string) => Promise<number>;
  /**
   * Called once a file's checked copy is in its new place, before the move
   * looks at the original again: where a delete running beside the move can
   * land, so a test can make it land there.
   */
  onCopied?: (storedPath: string) => Promise<void>;
}

/** A file a move would carry, by its stored path. */
export interface PlannedUpload {
  path: string;
  size: number;
}

/** What a move would do, and why it would refuse. */
export interface UploadsMovePlan {
  from: string;
  to: string;
  files: PlannedUpload[];
  bytes: number;
  /** Already at their new place with the same bytes: their originals go. */
  identical: string[];
  /** At their new place with other bytes: both kept, the run unfinished. */
  conflicts: string[];
  /** Left where they are: links and other entries that are not plain files. */
  leftInPlace: string[];
  refusals: string[];
}

/** What a move did. */
export interface UploadsMoveResult {
  moved: string[];
  identical: string[];
  conflicts: string[];
  leftInPlace: string[];
  /** Deleted by the site while the move ran: nothing left to move. */
  gone: string[];
}

/** How many times a move lists its source folder before it stops. */
const MOVE_PASSES = 4;

/** Whether `target`'s folder, links resolved, is inside `folder`'s real path. */
async function staysInside(folder: string, target: string): Promise<boolean> {
  const [realFolder, realParent] = await Promise.all([
    realPathOf(folder),
    realPathOf(path.dirname(target)),
  ]);
  return isWithin(realFolder, realParent);
}

/** The journal and the lock, beside the current folder in `.nextly/`. */
function movePaths(currentFolder: string): { journal: string; lock: string } {
  const home = path.dirname(currentFolder);
  return {
    journal: path.join(home, "uploads-move.ndjson"),
    lock: path.join(home, "uploads-move.lock"),
  };
}

/** The folders a move reads from and writes to, by its direction. */
function endsOf(options: UploadsMoveOptions): { from: string; to: string } {
  const current = path.resolve(options.currentFolder);
  const previous = path.resolve(options.previousFolder);
  return options.direction === "forward"
    ? { from: previous, to: current }
    : { from: current, to: previous };
}

/** Whether `error` says a path is not there. */
function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** `fs.lstat`, or null for a path that is not there. */
async function statOrNull(file: string): Promise<Stats | null> {
  return fs.lstat(file).catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });
}

/** The hex SHA-256 of a file's bytes, read as a stream. */
async function sha256Of(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/**
 * Every entry below `folder` a move considers, by its stored path: plain
 * files to carry, and the rest to leave. A name with a segment starting with
 * `.` is the storage's own (a `.gitignore`, the location record, a partial
 * write), never an upload, and is not considered at all.
 */
async function entriesBelow(
  folder: string
): Promise<{ files: PlannedUpload[]; others: string[] }> {
  const entries = await fs
    .readdir(folder, { recursive: true, withFileTypes: true })
    .catch((error: unknown) => {
      if (isMissing(error)) return [];
      throw error;
    });
  const files: PlannedUpload[] = [];
  const others: string[] = [];
  for (const entry of entries) {
    const full = path.join(entry.parentPath, entry.name);
    const stored = path.relative(folder, full).split(path.sep).join("/");
    if (stored.split("/").some(part => part.startsWith("."))) continue;
    if (entry.isDirectory()) continue;
    if (!entry.isFile()) {
      others.push(stored);
      continue;
    }
    const stats = await statOrNull(full);
    if (stats) files.push({ path: stored, size: stats.size });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, others: others.sort() };
}

/**
 * `folder`'s real path, links resolved, through its nearest existing folder
 * when it is not there yet.
 */
async function realPathOf(folder: string): Promise<string> {
  const existing = await existingAncestor(folder);
  return path.join(
    await fs.realpath(existing),
    path.relative(existing, folder)
  );
}

/** The nearest folder at or above `folder` that exists. */
async function existingAncestor(folder: string): Promise<string> {
  let candidate = folder;
  while (!(await statOrNull(candidate))) {
    const parent = path.dirname(candidate);
    if (parent === candidate) break;
    candidate = parent;
  }
  return candidate;
}

/** The route files that serve `baseUrl`'s files, where Next.js would find them. */
function routeCandidates(appRoot: string, baseUrl: string): string[] {
  const segments = baseUrl.split("/").filter(Boolean);
  return ["app", "src/app"].flatMap(dir =>
    ["ts", "tsx", "js", "jsx", "mjs"].map(ext =>
      path.join(appRoot, dir, ...segments, "[...path]", `route.${ext}`)
    )
  );
}

/**
 * Why a move may not run: each reason as the person running it should read
 * it, with what to do. Empty when it may.
 */
async function refusalsFor(
  options: UploadsMoveOptions,
  from: string,
  to: string,
  bytes: number
): Promise<string[]> {
  const found = await Promise.all([
    aliasRefusal(from, to),
    routeRefusal(options),
    mountRefusal(options, from, to),
    spaceRefusal(to, bytes),
    lockRefusal(options),
  ]);
  return found.filter((reason): reason is string => reason !== null);
}

/**
 * Two names for one folder (one a link to the other, or one inside the
 * other): every file would be compared with itself and its only copy
 * deleted, so the move refuses before reading a file.
 */
async function aliasRefusal(from: string, to: string): Promise<string | null> {
  const [realFrom, realTo] = await Promise.all([
    realPathOf(from),
    realPathOf(to),
  ]);
  return isWithin(realFrom, realTo) || isWithin(realTo, realFrom)
    ? `${from} and ${to} are the same folder, or one is inside the other (${realFrom}, ${realTo}). Point them at two separate folders.`
    : null;
}

/** A forward move needs the route that serves files outside `public/`. */
async function routeRefusal(
  options: UploadsMoveOptions
): Promise<string | null> {
  if (options.direction !== "forward" || options.skipRouteCheck === true) {
    return null;
  }
  const candidates = routeCandidates(options.appRoot, options.baseUrl);
  const found = await Promise.all(candidates.map(statOrNull));
  if (found.some(Boolean)) return null;
  const route = [
    "src/app",
    ...options.baseUrl.split("/").filter(Boolean),
    "[...path]",
    "route.ts",
  ].join("/");
  return `No route serves ${options.baseUrl}/ from outside public/. Add ${route} (app/... in an app without a src/ folder) exporting GET and HEAD from createUploadsHandlers (nextly/api/uploads), then run this again. If your app serves ${options.baseUrl}/ another way, pass --skip-route-check.`;
}

/**
 * A folder on a disk of its own (a mounted volume) keeps its files when the
 * server is replaced; moved off it, they would be lost with the server.
 */
async function mountRefusal(
  options: UploadsMoveOptions,
  from: string,
  to: string
): Promise<string | null> {
  if (!(await statOrNull(from))) return null;
  const deviceOf =
    options.deviceOf ?? (async (folder: string) => (await fs.stat(folder)).dev);
  const [own, parent] = await Promise.all([
    deviceOf(from),
    deviceOf(path.dirname(from)),
  ]);
  return own !== parent
    ? `${from} is a mounted disk of its own. Files moved off it are no longer on that disk. Mount it at ${to} instead (or copy its files there), or keep this folder by setting the local storage's basePath to it.`
    : null;
}

/** The destination must have room for every file the move copies. */
async function spaceRefusal(to: string, bytes: number): Promise<string | null> {
  const free = await fs.statfs(await existingAncestor(to));
  const available = free.bavail * free.bsize;
  return available < bytes
    ? `${to} has ${String(available)} bytes free; the files to copy need ${String(bytes)}.`
    : null;
}

/** One move at a time. */
async function lockRefusal(
  options: UploadsMoveOptions
): Promise<string | null> {
  const { lock } = movePaths(options.currentFolder);
  return (await statOrNull(lock))
    ? `Another move is running (${lock} exists). If none is, delete that file and run this again.`
    : null;
}

/**
 * What a move would do, changing nothing: the files it would carry, those
 * already in place, the conflicts it would leave, and any reason it would
 * refuse to start.
 */
export async function planUploadsMove(
  options: UploadsMoveOptions
): Promise<UploadsMovePlan> {
  const { from, to } = endsOf(options);
  const { files, others } = await entriesBelow(from);
  const toCarry: PlannedUpload[] = [];
  const identical: string[] = [];
  const conflicts: string[] = [];
  for (const file of files) {
    const there = await statOrNull(path.join(to, file.path));
    if (!there) {
      toCarry.push(file);
    } else if (
      there.isFile() &&
      (await sha256Of(path.join(to, file.path))) ===
        (await sha256Of(path.join(from, file.path)))
    ) {
      identical.push(file.path);
    } else {
      conflicts.push(file.path);
    }
  }
  const bytes = toCarry.reduce((sum, file) => sum + file.size, 0);
  return {
    from,
    to,
    files: toCarry,
    bytes,
    identical,
    conflicts,
    leftInPlace: others,
    refusals: await refusalsFor(options, from, to, bytes),
  };
}

/** One journal line, appended as each file's move is settled. */
async function journal(
  file: string,
  entry: Record<string, string | number>
): Promise<void> {
  await fs.appendFile(
    file,
    `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`,
    "utf8"
  );
}

/**
 * Copy `source` to `target` through a temporary name, refusing to replace
 * anything at `target`, and answer the copy's checksum once it is checked
 * against the original's: "conflict" when `target` appeared meanwhile.
 */
async function copyVerified(
  source: string,
  target: string,
  sourceStats: Stats
): Promise<{ sha256: string } | "conflict"> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const partial = path.join(path.dirname(target), `.${randomUUID()}.partial`);
  try {
    await fs.copyFile(source, partial, fs.constants.COPYFILE_EXCL);
    // Flushed before it is trusted, so a crash cannot leave a copy that was
    // checked in memory but never reached the disk.
    const handle = await fs.open(partial, "r+");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    const [original, copy] = await Promise.all([
      sha256Of(source),
      sha256Of(partial),
    ]);
    if (original !== copy) {
      throw NextlyError.internal({
        logContext: { reason: "uploads-move-copy-mismatch", source },
      });
    }
    // The original's times, so the address's validator is unchanged. Given
    // in seconds from the exact milliseconds: a Date can round its last one.
    await fs.utimes(
      partial,
      sourceStats.atimeMs / 1000,
      sourceStats.mtimeMs / 1000
    );
    try {
      // A link fails rather than replace a file that appeared at the target.
      await fs.link(partial, target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") return "conflict";
      // A file system without links: checked, then renamed into place.
      if (await statOrNull(target)) return "conflict";
      await fs.rename(partial, target);
    }
    return { sha256: original };
  } finally {
    await fs.rm(partial, { force: true });
  }
}

/** Remove the empty folders below `folder`, deepest first, keeping `folder`. */
async function removeEmptyFolders(folder: string): Promise<void> {
  const entries = await fs
    .readdir(folder, { recursive: true, withFileTypes: true })
    .catch((error: unknown) => {
      if (isMissing(error)) return [];
      throw error;
    });
  const folders = entries
    .filter(entry => entry.isDirectory())
    .map(entry => path.join(entry.parentPath, entry.name))
    .sort((a, b) => b.length - a.length);
  for (const dir of folders) {
    await fs.rmdir(dir).catch(() => undefined);
  }
}

/**
 * A file already at its new place: "identical" when it holds the original's
 * bytes as a file of its own (a move that stopped after copying), so the
 * original may go; otherwise a "conflict", both kept. The same file under
 * two names is no copy: deleting the "original" would delete the only one.
 */
async function settleCopied(
  source: string,
  target: string,
  sourceStats: Stats,
  targetStats: Stats
): Promise<"identical" | "conflict"> {
  // Only a plain file is a copy: a link there reads the original's bytes
  // through itself, and deleting the original would leave it pointing at
  // nothing.
  if (
    !targetStats.isFile() ||
    (targetStats.dev === sourceStats.dev && targetStats.ino === sourceStats.ino)
  ) {
    return "conflict";
  }
  return (await sha256Of(target)) === (await sha256Of(source))
    ? "identical"
    : "conflict";
}

/**
 * Move one file: copy, check, record, then delete the original if it is
 * unchanged since it was copied.
 */
async function moveOne(
  stored: string,
  from: string,
  to: string,
  journalFile: string,
  result: UploadsMoveResult,
  onCopied?: (storedPath: string) => Promise<void>
): Promise<void> {
  const source = path.join(from, stored);
  const target = path.join(to, stored);
  const before = await statOrNull(source);
  if (!before) {
    result.gone.push(stored);
    return;
  }
  // The new place must sit inside the destination by its real path: a
  // folder on the way there that is a link elsewhere would take the copy
  // out of reach of the route that serves it, and the original with it.
  if (!(await staysInside(to, target))) {
    result.conflicts.push(stored);
    return;
  }
  const there = await statOrNull(target);
  if (there) {
    const settled = await settleCopied(source, target, before, there);
    if (settled === "identical") {
      await journal(journalFile, { step: "identical", path: stored });
      await fs.unlink(source);
    }
    result[settled === "identical" ? "identical" : "conflicts"].push(stored);
    return;
  }
  const copied = await copyVerified(source, target, before);
  if (copied === "conflict") {
    result.conflicts.push(stored);
    return;
  }
  await onCopied?.(stored);
  // Deleted by the site while it was copied: a delete removes the original
  // first and its new place second, so an original gone now means the
  // delete may have looked at the new place before the copy was there. The
  // copy is taken back, so a deleted file never comes back.
  if (!(await statOrNull(source))) {
    await fs.rm(target, { force: true });
    await journal(journalFile, { step: "gone", path: stored });
    result.gone.push(stored);
    return;
  }
  await journal(journalFile, {
    step: "moved",
    path: stored,
    sha256: copied.sha256,
    size: before.size,
  });
  // Written to since it was copied (an edit made in place): the original is
  // kept, as the newer bytes, and named, so nothing written is lost.
  const after = await statOrNull(source);
  if (
    after &&
    (after.size !== before.size || after.mtimeMs !== before.mtimeMs)
  ) {
    result.conflicts.push(stored);
    return;
  }
  await fs.unlink(source).catch((error: unknown) => {
    if (!isMissing(error)) throw error;
  });
  result.moved.push(stored);
}

/**
 * Run a move, refusing when {@link planUploadsMove} names a reason. Holds a
 * lock file for its whole run, so two moves never interleave.
 */
export async function runUploadsMove(
  options: UploadsMoveOptions
): Promise<UploadsMoveResult> {
  const plan = await planUploadsMove(options);
  if (plan.refusals.length > 0) {
    throw NextlyError.configuration({
      logMessage: plan.refusals.join(" "),
      logContext: { reason: "uploads-move-refused" },
    });
  }
  const { from, to } = plan;
  const { journal: journalFile, lock } = movePaths(options.currentFolder);
  await fs.mkdir(path.dirname(lock), { recursive: true });
  // `wx` fails when the lock exists: a second move started since the plan.
  const held = await fs.open(lock, "wx");
  try {
    await held.writeFile(`${String(process.pid)}\n`);
    await held.close();
    // First, so a running server's next upload goes where the files go.
    await fs.mkdir(to, { recursive: true });
    await writeUploadsLocation(
      options.currentFolder,
      options.direction === "forward" ? "moved" : "moved-back"
    );
    await journal(journalFile, {
      step: "start",
      direction: options.direction,
      from,
      to,
    });
    const result: UploadsMoveResult = {
      moved: [],
      identical: [],
      conflicts: [],
      leftInPlace: plan.leftInPlace,
      gone: [],
    };
    // Every file in `from` now, not only those planned: one uploaded since
    // the plan is moved too.
    // Listed again after each pass, until one finds nothing new: an upload
    // that chose the old folder just before the location record changed
    // lands there after the first listing. A run that still leaves one (an
    // upload finishing after the move) is said at the next start, and the
    // move run again takes it.
    const settled = new Set<string>();
    for (let pass = 0; pass < MOVE_PASSES; pass++) {
      const { files } = await entriesBelow(from);
      const fresh = files.filter(file => !settled.has(file.path));
      if (fresh.length === 0) break;
      for (const file of fresh) {
        settled.add(file.path);
        await moveOne(
          file.path,
          from,
          to,
          journalFile,
          result,
          options.onCopied
        );
      }
    }
    await removeEmptyFolders(from);
    await journal(journalFile, {
      step: "finish",
      moved: result.moved.length,
      identical: result.identical.length,
      conflicts: result.conflicts.length,
    });
    return result;
  } finally {
    await fs.rm(lock, { force: true });
  }
}
