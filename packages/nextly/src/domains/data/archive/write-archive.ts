/**
 * Putting a `.nextly` file together: the manifest first, then every part in
 * the manifest's order, then each media file once, as one tar stream.
 *
 * The parts come from the spool they were written into, byte for byte, so
 * their SHA-256 is the one the manifest lists. Media files are read again from
 * the site's storage, and each is hashed as it streams into the file: a file
 * that changed since its SHA-256 was taken (replaced while the archive was
 * being made) stops the file with an error rather than going in under a name
 * its bytes no longer match.
 *
 * Every entry is a plain file with the same owner, mode and time (the
 * manifest's `madeAt`), so the same parts always make the same bytes.
 *
 * @module domains/data/archive/write-archive
 */
import { createHash } from "node:crypto";
import { PassThrough, Readable, Transform, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { pack as tarPack, type Headers } from "tar-stream";

import { NextlyError } from "../../../errors/nextly-error";

import { MANIFEST_PATH, mediaFilePath } from "./format";
import {
  archiveManifestSchema,
  type ArchiveManifest,
} from "./schemas/manifest";
import type { ArchiveSpool } from "./spool";

/** A media file the archive holds, read from the site's storage when its turn comes. */
export interface ArchiveMediaFile {
  /** The SHA-256 of its bytes, which names it in the archive. */
  readonly sha256: string;
  /** Its length in bytes, as read when its SHA-256 was taken. */
  readonly size: number;
  /** Its bytes, read again; `null` when storage no longer holds it. */
  open(): Promise<Readable | null>;
}

/** What one `.nextly` file is put together from. */
export interface ArchiveContents {
  readonly manifest: ArchiveManifest;
  /** Where the manifest's parts were written. */
  readonly spool: ArchiveSpool;
  /** Each media file once; none when files were left out. */
  readonly mediaFiles: readonly ArchiveMediaFile[];
}

/** The tar header of a plain file of `size` bytes at `name`. */
function fileHeader(name: string, size: number, mtime: Date): Headers {
  return {
    name,
    size,
    mtime,
    mode: 0o644,
    uid: 0,
    gid: 0,
    uname: "",
    gname: "",
    type: "file",
  };
}

/** Write one entry from a stream of its bytes, waiting until the tar has it. */
async function streamEntry(
  tar: ReturnType<typeof tarPack>,
  header: Headers,
  source: Readable,
  signal: AbortSignal,
  through?: Transform
): Promise<void> {
  const entry: Writable = tar.entry(header);
  // The signal ends the copy, and closes `source`, when the file's reader
  // stops reading it.
  await (through
    ? pipeline(source, through, entry, { signal })
    : pipeline(source, entry, { signal }));
}

/** A pass-through that refuses, at its end, bytes whose SHA-256 is not `sha256`. */
function hashedAs(sha256: string): Transform {
  const hash = createHash("sha256");
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk);
      done(null, chunk);
    },
    flush(done) {
      const actual = hash.digest("hex");
      done(
        actual === sha256
          ? null
          : NextlyError.conflict({
              message:
                "A media file changed while the archive was being made. Make the archive again.",
              logContext: {
                reason: "archive-media-file-changed",
                expected: sha256,
                actual,
              },
            })
      );
    },
  });
}

/** The refusal of a media file storage no longer holds. */
function mediaFileGone(sha256: string): NextlyError {
  return NextlyError.conflict({
    message:
      "A media file was removed while the archive was being made. Make the archive again.",
    logContext: { reason: "archive-media-file-gone", sha256 },
  });
}

/** Write every entry in order, ending the tar when the last is in. */
async function writeEntries(
  tar: ReturnType<typeof tarPack>,
  contents: ArchiveContents,
  signal: AbortSignal
): Promise<void> {
  const { manifest, spool } = contents;
  const mtime = new Date(manifest.madeAt);
  const manifestBytes = Buffer.from(JSON.stringify(manifest), "utf8");
  await streamEntry(
    tar,
    fileHeader(MANIFEST_PATH, manifestBytes.length, mtime),
    Readable.from([manifestBytes]),
    signal
  );
  for (const part of manifest.parts) {
    await streamEntry(
      tar,
      fileHeader(part.path, part.bytes, mtime),
      spool.read(part.path),
      signal
    );
  }
  for (const file of contents.mediaFiles) {
    signal.throwIfAborted();
    const source = await file.open();
    if (source === null) throw mediaFileGone(file.sha256);
    await streamEntry(
      tar,
      fileHeader(mediaFilePath(file.sha256), file.size, mtime),
      source,
      signal,
      hashedAs(file.sha256)
    );
  }
  tar.finalize();
}

/**
 * The `.nextly` file as a stream. The manifest is checked against its schema
 * before a byte is written. Reading the stream drives the writing; an error
 * on the way (a part the spool lost, a media file that changed) ends it with
 * that error.
 */
export function writeArchive(contents: ArchiveContents): Readable {
  const checked = archiveManifestSchema.safeParse(contents.manifest);
  if (!checked.success) {
    throw NextlyError.internal({
      logContext: {
        reason: "archive-manifest-does-not-match-its-schema",
        issues: checked.error.issues.slice(0, 5),
      },
    });
  }
  const tar = tarPack();
  // Handed out through a pass-through so an error while writing reaches the
  // reader of the stream, which tar-stream's own stream would not carry.
  const out = new PassThrough();
  tar.pipe(out);
  // A reader that stops before the end (a closed download, a cancelled run)
  // stops the writing too, and with it the file being read from storage,
  // rather than leaving both waiting for a reader that is gone.
  const stop = new AbortController();
  let written = false;
  out.once("close", () => {
    if (!written) stop.abort();
  });
  writeEntries(tar, { ...contents, manifest: checked.data }, stop.signal)
    .then(() => {
      written = true;
    })
    .catch((error: unknown) => {
      const failure = error instanceof Error ? error : NextlyError.internal({});
      // The reader of the file is told; the tar is only stopped. tar-stream
      // emits an error handed to `destroy` at once, and with nothing
      // listening on the tar that would throw here instead.
      out.destroy(failure);
      tar.unpipe(out);
      tar.destroy();
    });
  return out;
}
