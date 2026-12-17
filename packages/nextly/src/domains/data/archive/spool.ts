/**
 * Where an archive's parts are kept between being written and being put into
 * the file.
 *
 * The manifest comes first in the file and lists every part's SHA-256, so no
 * part can go into the file before every part has been written and hashed.
 * The parts are therefore written here first, and the file is put together
 * from here once the manifest is known (`write-archive.ts`). Media files are
 * not kept here: the file is put together by reading each one from the site's
 * storage again.
 *
 * The spool given here keeps parts in a temporary folder of its own and
 * removes it when disposed, so a site of any size is written without holding
 * its content in memory. A caller that keeps parts elsewhere (a site's private
 * storage, between the steps of a long run) gives its own.
 *
 * @module domains/data/archive/spool
 */
import { createReadStream } from "node:fs";
import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";

/** Where an archive's parts are kept until the file is put together. */
export interface ArchiveSpool {
  /** Add bytes to the end of the part at `path`, making it if it is new. */
  append(path: string, bytes: Uint8Array): Promise<void>;
  /** The part's bytes, from the start. */
  read(path: string): Readable;
  /** Remove every part kept. */
  dispose(): Promise<void>;
}

/**
 * A spool in a new temporary folder. Paths are the archive's own part paths,
 * which `partPathSchema` keeps inside the folder.
 */
export async function createTempDirSpool(): Promise<ArchiveSpool> {
  const root = await mkdtemp(join(tmpdir(), "nextly-archive-"));
  const made = new Set<string>();
  return {
    async append(path, bytes) {
      const file = join(root, path);
      const folder = dirname(file);
      if (!made.has(folder)) {
        await mkdir(folder, { recursive: true });
        made.add(folder);
      }
      await appendFile(file, bytes);
    },
    read(path) {
      return createReadStream(join(root, path));
    },
    async dispose() {
      await rm(root, { recursive: true, force: true });
    },
  };
}
