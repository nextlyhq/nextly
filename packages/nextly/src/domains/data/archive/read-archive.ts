/**
 * Reading a `.nextly` file: the manifest first, then every part and media
 * file, each checked before anything it holds is answered.
 *
 * A file is outside input, so nothing in it is trusted:
 *
 * - its first entry must be the manifest, which names the format and its
 *   version; an older version is brought up to this one step by step
 *   (`upgrade-steps.ts`), a newer one is refused;
 * - every other entry must be a part the manifest lists, once, or a media file
 *   named by a SHA-256; anything else (a link, a folder, a stray file) is
 *   refused, so nothing can be smuggled in beside the parts;
 * - each part's bytes are hashed as they are read and compared with the
 *   manifest's SHA-256 and size; a JSON part is compared before its value is
 *   answered, an NDJSON part when its last line has been read, so a reader
 *   acting on lines as they come keeps them provisional until the part ends;
 * - each value is checked against its part kind's schema after the upgrade
 *   steps, so what is answered is always this version's format;
 * - each media file's bytes must hash to its name;
 * - at the end, every part the manifest lists must have been there, the
 *   manifest's counts must be what its parts and files add up to, and the
 *   media files must be exactly those the media records name.
 *
 * Every refusal is a `NextlyError` whose message says what is wrong with the
 * file in words; paths and digests from the file go to the log, never into
 * the message.
 *
 * @module domains/data/archive/read-archive
 */
import { createHash, type Hash } from "node:crypto";
import { PassThrough, Transform, type Readable } from "node:stream";

import { dequal } from "dequal";
import { extract as tarExtract, type Headers } from "tar-stream";
import { z } from "zod";

import { NextlyError } from "../../../errors/nextly-error";

import {
  ARCHIVE_FORMAT,
  LINE_MAX_BYTES,
  MANIFEST_MAX_BYTES,
  MANIFEST_PATH,
  mediaFileHashOf,
} from "./format";
import { countsOf, PART_KINDS } from "./part-kinds";
import { partPathSchema, sha256Schema } from "./schemas/common";
import {
  archiveManifestSchema,
  pathListedTwice,
  type ArchiveManifest,
  type ArchivePart,
} from "./schemas/manifest";
import {
  ARCHIVE_UPGRADE_STEPS,
  upgradeFrom,
  type ArchiveUpgrade,
  type ArchiveUpgradeStep,
} from "./upgrade-steps";

/** A refusal of the file, with a fixed message and the detail for the log. */
function damaged(
  message: string,
  reason: string,
  context: Record<string, unknown> = {}
): NextlyError {
  return NextlyError.invalidInput({
    message,
    logContext: { reason, ...context },
  });
}

const NOT_AN_ARCHIVE = "This file is not a Nextly archive.";
const DAMAGED =
  "This archive is damaged: a part of it does not match what its manifest says.";

/**
 * What every format version's manifest keeps, so a part can be checked
 * against it before any upgrade step reads it: each part's kind, path,
 * SHA-256 and size.
 */
const writtenManifestSchema = z.looseObject({
  format: z.literal(ARCHIVE_FORMAT),
  formatVersion: z.int(),
  parts: z.array(
    z.looseObject({
      kind: z.string(),
      path: partPathSchema,
      sha256: sha256Schema,
      bytes: z.int().min(0),
      lines: z.int().min(0).optional(),
    })
  ),
});

/** A part as its own version's manifest lists it. */
type WrittenPart = z.infer<typeof writtenManifestSchema>["parts"][number];

/** One entry of the tar, and how to move past it. */
interface TarEntry {
  readonly header: Headers;
  readonly stream: Readable;
  /** Settles once the entry's bytes have all been read. */
  readonly ended: Promise<void>;
  readonly next: () => void;
}

/**
 * Why the tar stopped: the bytes were not a tar (a refusal of the file), or
 * the source failed (its own error).
 */
interface Failure {
  readonly failed: "tar" | "source";
  readonly error: Error;
}

/**
 * Settles when `stream` ends or closes, or fails with its error. Listened for
 * from the moment the stream is made, so an end that has already happened is
 * never waited for.
 */
function endOf(stream: Readable): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.once("end", resolve);
    stream.once("close", resolve);
    stream.once("error", reject);
  });
}

/**
 * The tar's entries one at a time, each handed on once the one before it has
 * been read to its end (or drained, when its reader stopped early).
 */
async function* tarEntries(source: Readable): AsyncGenerator<TarEntry> {
  const extract = tarExtract();
  const queue: Array<TarEntry | Failure | null> = [];
  let wake: (() => void) | undefined;
  const push = (item: TarEntry | Failure | null) => {
    queue.push(item);
    wake?.();
    wake = undefined;
  };
  // The entry being read, which a failure of the tar or its source must end:
  // its reader would otherwise wait for bytes that never come.
  let current: Readable | undefined;
  const fail = (failure: Failure) => {
    push(failure);
    current?.destroy(failure.error);
  };
  extract.on("entry", (header: Headers, entry: Readable, next: () => void) => {
    // Read through a stream of Node's own: tar-stream's entries are streams of
    // the `readable-stream` package, which neither end nor fail an iteration
    // when the tar stops part-way, so a reader of one would wait for ever.
    const stream = entry.pipe(new PassThrough());
    current = stream;
    entry.once("end", () => {
      if (current === stream) current = undefined;
    });
    const ended = endOf(stream);
    // Settled on its own as well, so a stream that fails is not an
    // unhandled rejection before anything awaits it.
    ended.catch(() => undefined);
    push({ header, stream, ended, next });
  });
  extract.on("finish", () => push(null));
  extract.on("error", (error: Error) =>
    fail({
      failed: "tar",
      error: damaged(NOT_AN_ARCHIVE, "archive-not-a-tar", {
        cause: error.message,
      }),
    })
  );
  let sourceEnded = false;
  let sourceFailed = false;
  source.once("end", () => {
    sourceEnded = true;
  });
  source.on("error", (error: Error) => {
    sourceFailed = true;
    fail({ failed: "source", error });
    extract.destroy();
  });
  // A source closed before its end, with no error to say why (a stream its
  // owner destroyed), would otherwise leave the read waiting for bytes.
  source.once("close", () => {
    if (sourceEnded || sourceFailed) return;
    fail({
      failed: "source",
      error: damaged(
        "This archive's source closed before the archive ended.",
        "archive-source-closed"
      ),
    });
    extract.destroy();
  });
  source.pipe(extract);
  try {
    for (;;) {
      if (queue.length === 0) {
        await new Promise<void>(resolve => {
          wake = resolve;
        });
      }
      const item = queue.shift();
      if (item === null || item === undefined) return;
      // A file that is not a tar is the file's fault; a source that could
      // not be read (a lost connection, a missing file) is not, and its own
      // error says what happened.
      if ("failed" in item) throw item.error;
      yield item;
      item.stream.resume();
      await item.ended;
      item.next();
    }
  } finally {
    source.unpipe(extract);
    extract.destroy();
  }
}

/** Every byte of a stream, refusing past `max`. */
async function bytesOf(stream: Readable, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > max) {
      throw damaged(
        "This archive holds a part larger than Nextly reads.",
        "archive-part-too-large",
        { max }
      );
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

/** JSON text parsed, or a refusal. */
function parsedJson(text: string, path: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw damaged(DAMAGED, "archive-json-unreadable", { path });
  }
}

/** One part's bytes being counted and hashed as they are read. */
class PartCheck {
  private readonly hash: Hash = createHash("sha256");
  private bytes = 0;
  private lines = 0;
  private verdict: boolean | undefined;

  constructor(private readonly written: WrittenPart) {}

  update(chunk: Buffer): void {
    this.hash.update(chunk);
    this.bytes += chunk.length;
    // Every line ends with a newline, so newlines are lines, counted here
    // whether the reader reads the lines or passes over them.
    for (
      let at = chunk.indexOf(0x0a);
      at !== -1;
      at = chunk.indexOf(0x0a, at + 1)
    ) {
      this.lines += 1;
    }
  }

  /**
   * Throws when the part's bytes are not those its manifest lists, or it
   * holds another number of lines than the manifest says: the counts are
   * worked out from those numbers, so they must be the part's own.
   */
  done(): void {
    this.verdict ??=
      this.bytes === this.written.bytes &&
      (this.written.lines === undefined || this.lines === this.written.lines) &&
      this.hash.digest("hex") === this.written.sha256;
    if (!this.verdict) {
      throw damaged(DAMAGED, "archive-part-checksum-mismatch", {
        path: this.written.path,
      });
    }
  }
}

/** A JSON part, checked, then its value as this version reads it. */
export interface JsonPartEntry {
  readonly type: "json";
  readonly part: ArchivePart;
  readonly value: unknown;
}

/**
 * An NDJSON part: its lines as this version reads them. The part's checksum
 * is compared once the last line is read, and a mismatch ends the lines with
 * an error, so lines are provisional until the part ends. Lines the reader
 * does not read (it passes over the part, or stops part-way) are read and
 * checked all the same when it asks for the next entry.
 */
export interface LinesPartEntry {
  readonly type: "lines";
  readonly part: ArchivePart;
  readonly lines: AsyncIterable<unknown>;
}

/**
 * A media file: its bytes, which end with an error when they do not hash to
 * the SHA-256 that names the file. Read them to their end, or not at all:
 * bytes left unread once part-way are not counted.
 */
export interface MediaFileEntry {
  readonly type: "media-file";
  readonly sha256: string;
  readonly stream: Readable;
}

export type ArchiveEntry = JsonPartEntry | LinesPartEntry | MediaFileEntry;

/** An archive whose manifest has been read and checked. */
export interface OpenedArchive {
  /** The manifest as this format version writes it. */
  readonly manifest: ArchiveManifest;
  /** The format version the file was written in. */
  readonly writtenIn: number;
  /**
   * Every part and media file after the manifest, in the file's order. Read
   * once; each entry's lines or bytes are read before asking for the next,
   * or are passed over (still checked) when the next is asked for.
   */
  entries(): AsyncGenerator<ArchiveEntry>;
}

/** What `openArchive` can be handed besides the file. */
export interface OpenArchiveOptions {
  /** The upgrade steps; the real ones unless a test hands its own. */
  readonly steps?: readonly ArchiveUpgradeStep[];
  /**
   * The longest line, or JSON part, read: `LINE_MAX_BYTES` unless a caller
   * that reads smaller archives asks for less.
   */
  readonly maxLineBytes?: number;
}

/** The first entry, which must be the manifest, as written and as this version reads it. */
async function readManifest(
  entry: TarEntry | undefined,
  steps: readonly ArchiveUpgradeStep[]
): Promise<{
  written: z.infer<typeof writtenManifestSchema>;
  upgrade: ArchiveUpgrade;
  manifest: ArchiveManifest;
}> {
  if (entry?.header.name !== MANIFEST_PATH || entry.header.type !== "file") {
    throw damaged(NOT_AN_ARCHIVE, "archive-manifest-not-first");
  }
  const raw = parsedJson(
    (await bytesOf(entry.stream, MANIFEST_MAX_BYTES)).toString("utf8"),
    MANIFEST_PATH
  );
  const written = writtenManifestSchema.safeParse(raw);
  if (!written.success) {
    throw damaged(NOT_AN_ARCHIVE, "archive-manifest-unreadable", {
      issues: written.error.issues.slice(0, 5),
    });
  }
  // A part listed twice is read once but counted twice, so the file would
  // pass as holding more than it does; the parts are looked up by path below.
  const twice = pathListedTwice(written.data.parts);
  if (twice !== undefined) {
    throw damaged(DAMAGED, "archive-part-listed-twice", { path: twice });
  }
  const upgrade = upgradeFrom(written.data.formatVersion, steps);
  const manifest = archiveManifestSchema.safeParse(
    upgrade.manifest(written.data)
  );
  if (!manifest.success) {
    throw damaged(
      "This archive's manifest is not one Nextly can read.",
      "archive-manifest-invalid",
      { issues: manifest.error.issues.slice(0, 5) }
    );
  }
  if (manifest.data.profile === "backup") {
    throw damaged(
      "This file is an encrypted backup, which this release of Nextly cannot open.",
      "archive-backup-not-supported"
    );
  }
  return { written: written.data, upgrade, manifest: manifest.data };
}

/** A value as this version reads it, checked against its part kind's schema. */
function valueOf(
  upgrade: ArchiveUpgrade,
  written: WrittenPart,
  part: ArchivePart,
  raw: unknown
): unknown {
  const parsed = PART_KINDS[part.kind].schema.safeParse(
    upgrade.value(written.kind, raw)
  );
  if (!parsed.success) {
    throw damaged(
      "This archive holds a value Nextly cannot read.",
      "archive-value-invalid",
      { path: part.path, issues: parsed.error.issues.slice(0, 5) }
    );
  }
  return parsed.data;
}

/**
 * `from` piped into `to`, with a failure of `from` (the tar cut off, its
 * source lost) failing `to` too: a pipe alone would leave `to` open, and its
 * reader waiting.
 */
function piped<T extends Transform>(from: Readable, to: T): T {
  from.once("error", error => to.destroy(error));
  return from.pipe(to);
}

/** A pass-through that counts and hashes what goes through it into `check`. */
function checking(check: PartCheck): Transform {
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      check.update(chunk);
      done(null, chunk);
    },
  });
}

/** The refusal of a line longer than the reader takes. */
function lineTooLong(path: string): NextlyError {
  return damaged(
    "This archive holds a line longer than Nextly reads.",
    "archive-line-too-long",
    { path }
  );
}

/** The lines of an NDJSON part, each read, upgraded and checked. */
async function* linesOf(
  stream: Readable,
  check: PartCheck,
  decode: (raw: unknown) => unknown,
  path: string,
  maxLineBytes: number
): AsyncGenerator<unknown> {
  let carry = Buffer.alloc(0);
  // Not destroyed when the reader stops part-way: the rest is then drained
  // through the count, so the part is still checked whole.
  for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    carry = carry.length === 0 ? buffer : Buffer.concat([carry, buffer]);
    let newline = carry.indexOf(0x0a);
    while (newline !== -1) {
      // Each whole line is held to the bound before it is decoded, however
      // the stream happened to split it.
      if (newline > maxLineBytes) throw lineTooLong(path);
      const line = carry.subarray(0, newline).toString("utf8");
      carry = carry.subarray(newline + 1);
      yield decode(parsedJson(line, path));
      newline = carry.indexOf(0x0a);
    }
    // A line not yet ended is held to it too, so it cannot grow without end.
    if (carry.length > maxLineBytes) throw lineTooLong(path);
  }
  // Every line the writer writes ends with a newline, so bytes left over
  // are a cut-off line: the checksum below says so, but say it first.
  if (carry.length > 0) {
    throw damaged(DAMAGED, "archive-part-cut-off", { path });
  }
  check.done();
}

/** What the reader has met so far, for the checks at the end. */
interface Seen {
  readonly parts: Set<string>;
  /** The media files met, by SHA-256: each may be there once. */
  readonly files: Set<string>;
  fileBytes: number;
  /** The SHA-256 of every file the media records name. */
  readonly named: Set<string>;
}

/**
 * Note the file a media record names. A record names its file by SHA-256, or
 * names none (`null`) where the site's storage held no file for it.
 */
function noteNamedFile(value: unknown, seen: Seen): void {
  if (
    typeof value === "object" &&
    value !== null &&
    "sha256" in value &&
    typeof value.sha256 === "string"
  ) {
    seen.named.add(value.sha256);
  }
}

/**
 * An entry as it is answered, with what the reader drains and checks once it
 * moves on: the stream the answer reads from, and the part's check.
 */
interface Opened {
  readonly entry: ArchiveEntry;
  /** A media file's bytes, drained through their check. */
  readonly rest?: { readonly stream: Readable; readonly ended: Promise<void> };
  /** An NDJSON part's lines, read to their end through every check. */
  readonly lines?: AsyncGenerator<unknown>;
}

/**
 * The lines as a reader iterates them. Breaking out of the iteration does not
 * end them: the rest are read through every check when the reader moves on,
 * so a part whose lines were passed over is held to its schema too.
 */
function linesForReader(
  lines: AsyncGenerator<unknown>
): AsyncIterable<unknown> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => lines.next(),
      return: () => Promise.resolve({ done: true as const, value: undefined }),
    }),
  };
}

/** A stream the reader drains once it moves on, with its end listened for from now. */
function drained(stream: Readable): Opened["rest"] {
  const ended = endOf(stream);
  ended.catch(() => undefined);
  return { stream, ended };
}

/** The entry a tar entry is, or a refusal of one that has no place in an archive. */
function entryFor(
  item: TarEntry,
  context: {
    readonly written: ReadonlyMap<string, WrittenPart>;
    readonly current: ReadonlyMap<string, ArchivePart>;
    readonly upgrade: ArchiveUpgrade;
    readonly manifest: ArchiveManifest;
    readonly seen: Seen;
    readonly maxLineBytes: number;
  }
): Promise<Opened> | Opened {
  const { header } = item;
  if (header.type !== "file") {
    throw damaged(NOT_AN_ARCHIVE, "archive-entry-not-a-file", {
      type: header.type,
    });
  }
  const name = header.name;
  const writtenPart = context.written.get(name);
  if (writtenPart !== undefined) {
    if (context.seen.parts.has(name)) {
      throw damaged(DAMAGED, "archive-part-twice", { path: name });
    }
    context.seen.parts.add(name);
    const part = context.current.get(name);
    if (part === undefined) {
      throw damaged(DAMAGED, "archive-part-lost-in-upgrade", { path: name });
    }
    return partEntry(item.stream, writtenPart, part, context);
  }
  const sha256 = mediaFileHashOf(name);
  if (sha256 === undefined || !context.manifest.options.mediaFiles) {
    throw damaged(
      "This archive holds a file its manifest does not list.",
      "archive-entry-unlisted",
      { path: name }
    );
  }
  return mediaEntry(item.stream, sha256, context.seen);
}

/** A part's entry: a JSON part read and checked whole, or its lines. */
async function partEntry(
  stream: Readable,
  written: WrittenPart,
  part: ArchivePart,
  context: {
    readonly upgrade: ArchiveUpgrade;
    readonly maxLineBytes: number;
    readonly seen: Seen;
  }
): Promise<Opened> {
  const check = new PartCheck(written);
  if (PART_KINDS[part.kind].layout === "json") {
    const bytes = await bytesOf(stream, context.maxLineBytes);
    check.update(bytes);
    check.done();
    const raw = parsedJson(bytes.toString("utf8"), part.path);
    return {
      entry: {
        type: "json",
        part,
        value: valueOf(context.upgrade, written, part, raw),
      },
    };
  }
  // Counted on its way to the lines, which are read to their end whether the
  // reader reads them or not, so the part is checked whole either way.
  const counted = piped(stream, checking(check));
  const decode = (raw: unknown) => {
    const value = valueOf(context.upgrade, written, part, raw);
    if (part.kind === "media-index") noteNamedFile(value, context.seen);
    return value;
  };
  const lines = linesOf(
    counted,
    check,
    decode,
    part.path,
    context.maxLineBytes
  );
  return {
    entry: { type: "lines", part, lines: linesForReader(lines) },
    lines,
  };
}

/** A media file's entry: its bytes, refused at their end unless they hash to its name. */
function mediaEntry(stream: Readable, sha256: string, seen: Seen): Opened {
  // A second copy of one file could stand in for another file of the same
  // length, and every count would still add up.
  if (seen.files.has(sha256)) {
    throw damaged(DAMAGED, "archive-media-file-twice", { sha256 });
  }
  seen.files.add(sha256);
  const hash = createHash("sha256");
  const checked = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk);
      seen.fileBytes += chunk.length;
      done(null, chunk);
    },
    flush(done) {
      done(
        hash.digest("hex") === sha256
          ? null
          : damaged(DAMAGED, "archive-media-file-mismatch", { sha256 })
      );
    },
  });
  const bytes = piped(stream, checked);
  return {
    entry: { type: "media-file", sha256, stream: bytes },
    rest: drained(bytes),
  };
}

/**
 * With media files in the archive, the files are exactly those the records
 * name: a file standing in for a named one could hash to its own name and
 * match the count and bytes it replaced.
 */
function mediaFilesNamed(seen: Seen): void {
  for (const sha256 of seen.named) {
    if (!seen.files.has(sha256)) {
      throw damaged(
        "This archive is incomplete: a media file its records name is missing.",
        "archive-media-file-missing",
        { sha256 }
      );
    }
  }
  for (const sha256 of seen.files) {
    if (!seen.named.has(sha256)) {
      throw damaged(
        "This archive holds a media file none of its records name.",
        "archive-media-file-unindexed",
        { sha256 }
      );
    }
  }
}

/**
 * The checks at the end: every listed part was there, the counts add up, and
 * the media files are those the records name.
 */
function finalChecks(
  manifest: ArchiveManifest,
  written: ReadonlyMap<string, WrittenPart>,
  seen: Seen
): void {
  for (const path of written.keys()) {
    if (!seen.parts.has(path)) {
      throw damaged(
        "This archive is incomplete: a part its manifest lists is missing.",
        "archive-part-missing",
        { path }
      );
    }
  }
  const counts = countsOf(manifest.parts, {
    files: seen.files.size,
    fileBytes: seen.fileBytes,
  });
  if (!dequal(counts, manifest.counts)) {
    throw damaged(
      "This archive is incomplete: it holds a different number of items than its manifest says.",
      "archive-counts-differ",
      { counted: counts, listed: manifest.counts }
    );
  }
  if (manifest.options.mediaFiles) mediaFilesNamed(seen);
}

/**
 * Open a `.nextly` file: read its manifest, check it, and bring it up to this
 * format version. The parts follow through `entries()`.
 *
 * @throws {NextlyError} `INVALID_INPUT`, saying what is wrong with the file:
 *   not an archive, made by a newer Nextly, an encrypted backup, damaged.
 */
export async function openArchive(
  source: Readable,
  options: OpenArchiveOptions = {}
): Promise<OpenedArchive> {
  const tar = tarEntries(source);
  let opened: Awaited<ReturnType<typeof readManifest>>;
  try {
    const first = await tar.next();
    opened = await readManifest(
      first.done === true ? undefined : first.value,
      options.steps ?? ARCHIVE_UPGRADE_STEPS
    );
  } catch (error) {
    // A file refused at its manifest is let go: the tar stops reading the
    // source, which the caller still owns.
    await tar.return(undefined);
    throw error;
  }
  const { written, upgrade, manifest } = opened;
  const maxLineBytes = options.maxLineBytes ?? LINE_MAX_BYTES;
  const writtenParts = new Map(written.parts.map(part => [part.path, part]));
  const currentParts = new Map(manifest.parts.map(part => [part.path, part]));
  let started = false;
  return {
    manifest,
    writtenIn: written.formatVersion,
    entries: async function* () {
      if (started) {
        throw NextlyError.internal({
          logContext: { reason: "archive-entries-read-twice" },
        });
      }
      started = true;
      const seen: Seen = {
        parts: new Set(),
        files: new Set(),
        fileBytes: 0,
        named: new Set(),
      };
      const context = {
        written: writtenParts,
        current: currentParts,
        upgrade,
        manifest,
        seen,
        maxLineBytes,
      };
      for await (const item of tar) {
        const opened = await entryFor(item, context);
        yield opened.entry;
        // The lines or bytes may have been left part-way: drain the rest
        // through the count, then check the whole before the next entry.
        if (opened.lines) {
          while (!(await opened.lines.next()).done) {
            // Each line is read, upgraded and checked; nothing is kept.
          }
        }
        if (opened.rest) {
          opened.rest.stream.resume();
          await opened.rest.ended;
        }
      }
      finalChecks(manifest, writtenParts, seen);
    },
  };
}
