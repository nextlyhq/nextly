/**
 * A fixture run kind for the runs suite: it copies a made-up site, writing
 * entries into a collection's table and media files into a folder.
 *
 * Built to keep the step contract the way a real kind must, so the suite
 * can show the runner's guarantees on it:
 *
 * - Entries go through the step's `write`, so they commit with the position.
 *   Their ids are their numbers, so an entry written twice would collide on
 *   the primary key and fail the run, rather than pass unnoticed.
 * - Files are work outside the database, so each is named by its number: a
 *   step redone after a crash overwrites the same file.
 * - Every file's bytes come from a seed and its number, so a test can check
 *   each file it finds against what it should hold, without fixtures in git.
 *
 * @module domains/data/runs/__tests__/helpers/fixture-run-kind
 */
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

import { defineRunKind, type RunStepContext } from "../../run-kinds";

export const FIXTURE_KIND = "test:fixture-copy";

/** What a fixture run copies, and how much of it per step. */
export type FixtureInput = {
  /** The collection table entries are written to. */
  table: string;
  /** The folder files are written to. */
  dir: string;
  entries: number;
  files: number;
  fileBytes: number;
  entriesPerStep: number;
  filesPerStep: number;
  seed: string;
};

export type FixturePosition = { entry: number; file: number };

const CHUNK = 1024 * 1024;

/** One file's bytes, chunk by chunk: a seeded block marked with its place. */
export function* fileChunks(
  seed: string,
  file: number,
  bytes: number
): Generator<Buffer> {
  const block = Buffer.alloc(CHUNK);
  // A block that differs per file, filled from repeated hashes of the seed.
  let fill = createHash("sha256").update(`${seed}:${file}`).digest();
  for (let at = 0; at < CHUNK; at += fill.length) {
    fill.copy(block, at);
    fill = createHash("sha256").update(fill).digest();
  }
  for (let written = 0, chunk = 0; written < bytes; chunk += 1) {
    const size = Math.min(CHUNK, bytes - written);
    const out = Buffer.from(block.subarray(0, size));
    // Each chunk carries its own number, so chunks out of order differ.
    out.write(`${file}:${chunk}:`, 0, "latin1");
    yield out;
    written += size;
  }
}

/** What a file should hash to. */
export function expectedFileHash(
  seed: string,
  file: number,
  bytes: number
): string {
  const hash = createHash("sha256");
  for (const chunk of fileChunks(seed, file, bytes)) hash.update(chunk);
  return hash.digest("hex");
}

/** What a file on disk hashes to. */
export async function fileHash(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

export const filePath = (dir: string, file: number) =>
  join(dir, `${String(file).padStart(5, "0")}.bin`);

export const entryId = (n: number) => `entry-${String(n).padStart(6, "0")}`;

function counts(input: FixtureInput, position: FixturePosition) {
  return {
    entries: { done: position.entry, total: input.entries },
    media: { done: position.file, total: input.files },
  };
}

/**
 * The fixture kind. `onStep` runs inside every step before its work, with
 * the step's context: the suite uses it to advance a test clock, to read the
 * record mid-step, or to ask for a cancel.
 */
export function fixtureRunKind(
  onStep?: (
    context: RunStepContext<FixtureInput, FixturePosition>
  ) => void | Promise<void>
) {
  return defineRunKind<FixtureInput, FixturePosition>({
    kind: FIXTURE_KIND,
    start: async input => {
      await mkdir(input.dir, { recursive: true });
      const position = { entry: 0, file: 0 };
      return { position, stage: "copying", counts: counts(input, position) };
    },
    step: async context => {
      await onStep?.(context);
      const { input, position } = context;

      const lastEntry = Math.min(
        position.entry + input.entriesPerStep,
        input.entries
      );
      const rows: Array<{ id: string; title: string; slug: string }> = [];
      for (let n = position.entry; n < lastEntry; n += 1) {
        rows.push({ id: entryId(n), title: `Entry ${n}`, slug: entryId(n) });
      }

      const lastFile = Math.min(
        position.file + input.filesPerStep,
        input.files
      );
      for (let file = position.file; file < lastFile; file += 1) {
        await pipeline(
          fileChunks(input.seed, file, input.fileBytes),
          createWriteStream(filePath(input.dir, file))
        );
      }

      const next = { entry: lastEntry, file: lastFile };
      const finished =
        next.entry === input.entries && next.file === input.files;
      return {
        position: next,
        stage: finished ? "done" : "copying",
        counts: counts(input, next),
        ...(rows.length === 0
          ? {}
          : {
              write: async tx => {
                await tx.insertMany(input.table, rows);
              },
            }),
        ...(finished
          ? {
              finished: {
                result: { entries: input.entries, files: input.files },
              },
            }
          : {}),
      };
    },
  });
}
