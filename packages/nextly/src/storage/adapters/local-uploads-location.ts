/**
 * Which of local storage's two folders new uploads are written to, while a
 * site moves its files from the folder it used to keep them in (`public/uploads`)
 * to the one it keeps them in now (`.nextly/uploads`).
 *
 * The answer is recorded in a small file inside the current folder, which no
 * address serves (its name starts with a `.`), so the server writing uploads
 * and the command moving them agree on it without talking to each other:
 * - `moved`: the move has started or finished; uploads go to the current folder;
 * - `moved-back`: the move was reversed; uploads go to the previous folder;
 * - no record: the previous folder still holding files means the site has
 *   not moved, so uploads keep going there and the site changes nothing on
 *   disk until its owner moves it; otherwise they go to the current folder,
 *   as on a new site.
 *
 * @module storage/adapters/local-uploads-location
 * @experimental
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";

/** The record's file name, inside the current folder. */
export const UPLOADS_LOCATION_FILE = ".location";

/** What the record says. */
export type UploadsLocationRecord = "moved" | "moved-back";

/** Where new uploads go: the current folder or the previous one. */
export type UploadsWriteFolder = "current" | "previous";

/**
 * The record in `currentFolder`, or null when there is none or it says
 * something this version does not know (read as no record).
 */
async function readUploadsLocation(
  currentFolder: string
): Promise<UploadsLocationRecord | null> {
  const text = await fs
    .readFile(path.join(currentFolder, UPLOADS_LOCATION_FILE), "utf8")
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
      throw error;
    });
  const value = text?.trim();
  return value === "moved" || value === "moved-back" ? value : null;
}

/**
 * Write the record, through a temporary name and a rename, so a server
 * reading it while it is written sees the old record or the new, never part
 * of one.
 */
export async function writeUploadsLocation(
  currentFolder: string,
  record: UploadsLocationRecord
): Promise<void> {
  await fs.mkdir(currentFolder, { recursive: true });
  const target = path.join(currentFolder, UPLOADS_LOCATION_FILE);
  const partial = `${target}.${process.pid}.partial`;
  await fs.writeFile(partial, `${record}\n`, "utf8");
  await fs.rename(partial, target);
}

/**
 * Whether `folder` holds anything but dot-files: a site's uploads, as opposed
 * to an empty folder or one holding only a `.gitignore`. A folder that is not
 * there holds nothing.
 */
async function holdsUploads(folder: string): Promise<boolean> {
  const entries = await fs
    .readdir(folder)
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
      throw error;
    });
  return entries.some(name => !name.startsWith("."));
}

/**
 * The folder new uploads go to, by the rules in this module's header. Asked
 * on each upload rather than once at start, so a move started while the
 * server runs takes effect at its next upload.
 */
export async function uploadsWriteFolder(
  currentFolder: string,
  previousFolder: string
): Promise<UploadsWriteFolder> {
  const record = await readUploadsLocation(currentFolder);
  if (record === "moved") return "current";
  if (record === "moved-back") return "previous";
  return (await holdsUploads(previousFolder)) ? "previous" : "current";
}

/**
 * Whether a site still keeps uploads in the previous folder without having
 * chosen to: the move was not reversed, and the previous folder holds files,
 * because no move has run or because one finished while an upload was still
 * landing there. A start says so, naming the command that moves them.
 */
export async function uploadsAwaitingMove(
  currentFolder: string,
  previousFolder: string
): Promise<boolean> {
  return (
    (await readUploadsLocation(currentFolder)) !== "moved-back" &&
    (await holdsUploads(previousFolder))
  );
}
