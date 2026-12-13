/**
 * Writing an archive's parts into a spool, each checked against its schema
 * and hashed as it is written.
 *
 * Every value is parsed with its part kind's schema (`part-kinds.ts`) before
 * it is written, so the writer can never put into a file what the published
 * format, and so the reader, would refuse; what is written is what the schema
 * answers, in the schema's key order, so the same site writes the same bytes.
 * Each part's SHA-256, size and line count are taken from the bytes as they
 * are appended, never worked out a second time.
 *
 * NDJSON parts are split once a part reaches `PART_MAX_LINES` lines or
 * `PART_MAX_BYTES` bytes, so one part is a bounded piece of work, except a
 * part the layout keeps whole (the media index).
 *
 * @module domains/data/archive/part-writer
 */
import { createHash, type Hash } from "node:crypto";

import type { z } from "zod";

import { NextlyError } from "../../../errors/nextly-error";

import { LINE_MAX_BYTES, PART_MAX_BYTES, PART_MAX_LINES } from "./format";
import { PART_KINDS } from "./part-kinds";
import { archivePartSchema, type ArchivePart } from "./schemas/manifest";
import type { ArchiveSpool } from "./spool";

/** What a part says about itself beyond its bytes, by kind. */
type Described<P> = P extends ArchivePart
  ? Omit<P, "path" | "sha256" | "bytes" | "lines">
  : never;

/** A part's own description, without what its bytes decide. */
export type PartDescription = Described<ArchivePart>;

/** How many bytes are gathered before they are appended to the spool. */
const APPEND_BYTES = 1024 * 1024;

/** The value as its schema answers it, or a refusal naming where it was going. */
function checked<S extends z.ZodType>(
  schema: S,
  value: unknown,
  path: string
): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    // The writer's own output not matching the format is a defect in the
    // writer, not in anything a caller sent: the detail is for the log.
    throw NextlyError.internal({
      logContext: {
        reason: "archive-part-does-not-match-its-schema",
        path,
        issues: parsed.error.issues.slice(0, 5),
      },
    });
  }
  return parsed.data;
}

/** A part's description with what its bytes decide, checked as the manifest will be. */
function described(
  description: PartDescription,
  path: string,
  measured: { sha256: string; bytes: number; lines?: number }
): ArchivePart {
  return checked(
    archivePartSchema,
    { ...description, path, ...measured },
    path
  );
}

/** The schema of a kind laid out as `layout`, or a refusal. */
function schemaOf(
  description: PartDescription,
  layout: "json" | "lines"
): z.ZodType {
  const kind = PART_KINDS[description.kind];
  if (kind.layout !== layout) {
    throw NextlyError.internal({
      logContext: {
        reason: "archive-part-written-in-the-wrong-layout",
        kind: description.kind,
        layout,
      },
    });
  }
  return kind.schema;
}

/** One NDJSON part being written: its bytes so far, and their hash. */
interface OpenPart {
  readonly path: string;
  readonly hash: Hash;
  bytes: number;
  lines: number;
  pending: Buffer[];
  pendingBytes: number;
}

/** Where the lines of one part kind go. */
export interface LineSink {
  /** Check and write one line; answers it as written. */
  add(value: unknown): Promise<unknown>;
  /** Finish the last part. */
  end(): Promise<void>;
}

/**
 * The refusal of a JSON part or a line longer than a reader takes: written,
 * it would make a file this release cannot open.
 */
function tooLongToRead(path: string, bytes: number): NextlyError {
  return NextlyError.internal({
    logContext: { reason: "archive-value-too-long-to-read", path, bytes },
  });
}

/**
 * A value checked against its schema and spelled as one NDJSON line, refused
 * when the line is longer than a reader takes.
 */
function lineFor(
  schema: z.ZodType,
  value: unknown,
  path: string,
  maxLineBytes: number
): { out: unknown; line: Buffer } {
  const out = checked(schema, value, path);
  const line = Buffer.from(`${JSON.stringify(out)}\n`, "utf8");
  // The newline is not part of the line a reader holds to its bound.
  if (line.length - 1 > maxLineBytes) {
    throw tooLongToRead(path, line.length - 1);
  }
  return { out, line };
}

/** A part started at `path`, holding nothing yet. */
function startedAt(path: string): OpenPart {
  return {
    path,
    hash: createHash("sha256"),
    bytes: 0,
    lines: 0,
    pending: [],
    pendingBytes: 0,
  };
}

/** A line taken into an open part: hashed, counted, and held to be appended. */
function take(part: OpenPart, line: Buffer): void {
  part.hash.update(line);
  part.bytes += line.length;
  part.lines += 1;
  part.pending.push(line);
  part.pendingBytes += line.length;
}

/** Writes parts into a spool and keeps the list the manifest is made from. */
export class PartWriter {
  private readonly written: ArchivePart[] = [];
  private readonly maxLineBytes: number;

  constructor(
    private readonly spool: ArchiveSpool,
    /** The longest JSON part or line: the reader's bound unless a test lowers it. */
    options: { readonly maxLineBytes?: number } = {}
  ) {
    this.maxLineBytes = options.maxLineBytes ?? LINE_MAX_BYTES;
  }

  /** Every part written so far, in the order it was written. */
  parts(): readonly ArchivePart[] {
    return this.written;
  }

  /** Write one JSON part at `path`, checked against its kind's schema. */
  async json(
    description: PartDescription,
    path: string,
    value: unknown
  ): Promise<unknown> {
    const out = checked(schemaOf(description, "json"), value, path);
    const bytes = Buffer.from(JSON.stringify(out), "utf8");
    if (bytes.length > this.maxLineBytes)
      throw tooLongToRead(path, bytes.length);
    await this.spool.append(path, bytes);
    this.written.push(
      described(description, path, {
        sha256: createHash("sha256").update(bytes).digest("hex"),
        bytes: bytes.length,
      })
    );
    return out;
  }

  /**
   * A sink for one NDJSON part kind: each value added is one line. A part is
   * started at `pathOf(n)`, counting from 1, whenever the one before is full;
   * `whole` keeps every line in the one part `pathOf(1)`. A sink that is given
   * no line writes no part.
   */
  lines(args: {
    description: PartDescription;
    pathOf: (n: number) => string;
    whole?: boolean;
  }): LineSink {
    const schema = schemaOf(args.description, "lines");
    const maxLineBytes = this.maxLineBytes;
    let open: OpenPart | undefined;
    let n = 0;
    const flush = async (part: OpenPart) => {
      if (part.pendingBytes === 0) return;
      await this.spool.append(part.path, Buffer.concat(part.pending));
      part.pending = [];
      part.pendingBytes = 0;
    };
    const close = async () => {
      if (open === undefined) return;
      const part = open;
      open = undefined;
      await flush(part);
      this.written.push(
        described(args.description, part.path, {
          sha256: part.hash.digest("hex"),
          bytes: part.bytes,
          lines: part.lines,
        })
      );
    };
    const full = (part: OpenPart, adding: number) =>
      args.whole !== true &&
      (part.lines >= PART_MAX_LINES || part.bytes + adding > PART_MAX_BYTES);
    return {
      add: async value => {
        const { out, line } = lineFor(
          schema,
          value,
          open?.path ?? args.pathOf(n + 1),
          maxLineBytes
        );
        if (open !== undefined && full(open, line.length)) await close();
        if (open === undefined) {
          n += 1;
          open = startedAt(args.pathOf(n));
        }
        take(open, line);
        if (open.pendingBytes >= APPEND_BYTES) await flush(open);
        return out;
      },
      end: close,
    };
  }
}
