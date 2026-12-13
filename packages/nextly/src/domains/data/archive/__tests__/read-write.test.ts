/**
 * The file as the writer puts it together, and what the reader refuses.
 *
 * Each refusal is shown against an archive the reader otherwise takes whole
 * (the first test), altered in exactly one way, so the refusal can only come
 * from the check that alteration meets.
 */
import { Readable } from "node:stream";

import { describe, expect, it } from "vitest";

import {
  ARCHIVE_FORMAT_VERSION,
  SCHEMA_PATH,
  contentPartPath,
  MANIFEST_PATH,
  mediaFilePath,
  PART_MAX_LINES,
} from "../format";
import { openArchive, type ArchiveEntry } from "../read-archive";
import { countsOf } from "../part-kinds";
import { PartWriter } from "../part-writer";
import { createTempDirSpool } from "../spool";
import { writeArchive, type ArchiveMediaFile } from "../write-archive";

import {
  bytesOf,
  entry,
  fixtureArchive,
  fixtureParts,
  mediaRecord,
  sha256Of,
  tarFiles,
  tarOf,
  type TarFile,
} from "./helpers/fixture-archive";

const PNG = Buffer.from("png");

/** Every entry an archive answers, with each part's lines and each file's bytes read. */
async function readAll(
  bytes: Buffer
): Promise<Array<{ entry: ArchiveEntry; lines?: unknown[]; body?: Buffer }>> {
  const opened = await openArchive(Readable.from([bytes]));
  const out: Array<{ entry: ArchiveEntry; lines?: unknown[]; body?: Buffer }> =
    [];
  for await (const each of opened.entries()) {
    if (each.type === "lines") {
      const lines: unknown[] = [];
      for await (const line of each.lines) lines.push(line);
      out.push({ entry: each, lines });
    } else if (each.type === "media-file") {
      const chunks: Buffer[] = [];
      for await (const chunk of each.stream) chunks.push(Buffer.from(chunk));
      out.push({ entry: each, body: Buffer.concat(chunks) });
    } else {
      out.push({ entry: each });
    }
  }
  return out;
}

/** The archive with one of its entries changed, or removed when `change` answers null. */
async function altered(
  bytes: Buffer,
  change: (file: TarFile) => TarFile | null
): Promise<Buffer> {
  const files = (await tarFiles(bytes))
    .map(change)
    .filter((file): file is TarFile => file !== null);
  return tarOf(files);
}

/** The archive with its manifest rewritten. */
function withManifest(
  bytes: Buffer,
  rewrite: (manifest: Record<string, unknown>) => Record<string, unknown>
): Promise<Buffer> {
  return altered(bytes, file =>
    file.name === MANIFEST_PATH
      ? {
          ...file,
          body: Buffer.from(
            JSON.stringify(rewrite(JSON.parse(file.body.toString("utf8"))))
          ),
        }
      : file
  );
}

describe("writing an archive", () => {
  it("puts the manifest first, then the parts in its order, then each media file once", async () => {
    const { manifest, bytes } = await fixtureArchive({
      files: [PNG],
      mediaRecords: [
        mediaRecord("m1", sha256Of(PNG)),
        mediaRecord("m2", sha256Of(PNG)),
      ],
    });
    const names = (await tarFiles(bytes)).map(file => file.name);
    expect(names).toEqual([
      MANIFEST_PATH,
      ...manifest.parts.map(part => part.path),
      mediaFilePath(sha256Of(PNG)),
    ]);
  });

  it("lists every part with the SHA-256 and length of the bytes it stored", async () => {
    const { manifest, bytes } = await fixtureArchive();
    const files = await tarFiles(bytes);
    for (const part of manifest.parts) {
      const file = files.find(each => each.name === part.path);
      expect(file, part.path).toBeDefined();
      expect(part.sha256).toBe(sha256Of(file!.body));
      expect(part.bytes).toBe(file!.body.length);
    }
  });

  it("starts a new part once one holds PART_MAX_LINES lines", async () => {
    const entries = Array.from({ length: PART_MAX_LINES + 1 }, (_, i) =>
      entry(`p${i}`, `Post ${i}`)
    );
    const { manifest } = await fixtureArchive({ entries });
    const content = manifest.parts.filter(part => part.kind === "content");
    expect(
      content.map(part => [part.path, "lines" in part && part.lines])
    ).toEqual([
      [contentPartPath("posts", 1), PART_MAX_LINES],
      [contentPartPath("posts", 2), 1],
    ]);
    expect(manifest.counts.entries).toEqual({ posts: PART_MAX_LINES + 1 });
  });
});

describe("a file whose reader stops early", () => {
  it("stops reading the media file it was copying", async () => {
    const { manifest, spool } = await fixtureParts({
      files: [PNG],
      mediaRecords: [mediaRecord("m1", sha256Of(PNG))],
    });
    // A file long enough that the reader stops while it is still being copied.
    const big = Buffer.alloc(4 * 1024 * 1024, 7);
    let source: Readable | undefined;
    const out = writeArchive({
      manifest: {
        ...manifest,
        counts: {
          ...manifest.counts,
          media: { ...manifest.counts.media, fileBytes: big.length },
        },
      },
      spool,
      mediaFiles: [
        {
          sha256: sha256Of(big),
          size: big.length,
          open: () => {
            source = Readable.from(
              (function* () {
                for (let at = 0; at < big.length; at += 16 * 1024) {
                  yield big.subarray(at, at + 16 * 1024);
                }
              })()
            );
            return Promise.resolve(source);
          },
        },
      ],
    });
    try {
      for await (const chunk of out) {
        void chunk;
        if (source !== undefined) break;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(source?.destroyed).toBe(true);
    } finally {
      await spool.dispose();
    }
  });
});

describe("a media file read again as the file is put together", () => {
  /** The fixture archive's manifest and spool, put together with `file` in place of its one media file. */
  async function assembled(file: ArchiveMediaFile): Promise<Buffer> {
    const { manifest, spool } = await fixtureParts({
      files: [PNG],
      mediaRecords: [mediaRecord("m1", sha256Of(PNG))],
    });
    try {
      return await bytesOf(
        writeArchive({ manifest, spool, mediaFiles: [file] })
      );
    } finally {
      await spool.dispose();
    }
  }

  it("stops the file when its bytes no longer hash to the name they were stored under", async () => {
    const changed = Buffer.from("pnh");
    await expect(
      assembled({
        sha256: sha256Of(PNG),
        size: PNG.length,
        open: () => Promise.resolve(Readable.from([changed])),
      })
    ).rejects.toMatchObject({
      logContext: expect.objectContaining({
        reason: "archive-media-file-changed",
      }),
    });
  });

  it("stops the file when storage no longer holds it", async () => {
    await expect(
      assembled({
        sha256: sha256Of(PNG),
        size: PNG.length,
        open: () => Promise.resolve(null),
      })
    ).rejects.toMatchObject({
      logContext: expect.objectContaining({
        reason: "archive-media-file-gone",
      }),
    });
  });

  it("writes it when its bytes are the ones hashed", async () => {
    const bytes = await assembled({
      sha256: sha256Of(PNG),
      size: PNG.length,
      open: () => Promise.resolve(Readable.from([Buffer.from(PNG)])),
    });
    const file = (await tarFiles(bytes)).find(
      each => each.name === mediaFilePath(sha256Of(PNG))
    );
    expect(file?.body).toEqual(PNG);
  });
});

describe("the writer's bound", () => {
  it("refuses a JSON part or a line longer than a reader takes, rather than writing a file it cannot open", async () => {
    const spool = await createTempDirSpool();
    try {
      const writer = new PartWriter(spool, { maxLineBytes: 50 });
      await expect(
        writer.json({ kind: "schema" }, SCHEMA_PATH, {
          collections: [],
          singles: [],
          fieldGroups: [
            {
              slug: "x".repeat(60),
              schemaHash: null,
              localized: false,
              status: false,
              versions: false,
              fields: [],
            },
          ],
        })
      ).rejects.toMatchObject({
        logContext: expect.objectContaining({
          reason: "archive-value-too-long-to-read",
        }),
      });
      const lines = writer.lines({
        description: { kind: "content", collection: "posts" },
        pathOf: n => contentPartPath("posts", n),
      });
      await expect(
        lines.add(entry("p1", "x".repeat(60)))
      ).rejects.toMatchObject({
        logContext: expect.objectContaining({
          reason: "archive-value-too-long-to-read",
        }),
      });
    } finally {
      await spool.dispose();
    }
  });
});

describe("counting what an archive holds", () => {
  it("counts a name such as __proto__ like any other, and changes no shared object", () => {
    const counts = countsOf(
      [
        {
          kind: "plugin",
          plugin: "__proto__",
          table: "polluted",
          path: "plugins/a/b/1.ndjson",
          sha256: "a".repeat(64),
          bytes: 1,
          lines: 2,
        },
        {
          kind: "content",
          collection: "constructor",
          path: "content/constructor/1.ndjson",
          sha256: "b".repeat(64),
          bytes: 1,
          lines: 3,
        },
      ],
      { files: 0, fileBytes: 0 }
    );
    expect(Object.getOwnPropertyNames(counts.pluginRows)).toEqual([
      "__proto__",
    ]);
    expect(
      Object.getOwnPropertyDescriptor(counts.pluginRows, "__proto__")?.value
    ).toEqual({ polluted: 2 });
    expect(counts.entries.constructor).toBe(3);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("reading an archive", () => {
  it("answers the manifest, each part's values and each media file", async () => {
    const { manifest, bytes } = await fixtureArchive({
      files: [PNG],
      mediaRecords: [mediaRecord("m1", sha256Of(PNG))],
    });
    const opened = await openArchive(Readable.from([bytes]));
    expect(opened.manifest).toEqual(manifest);
    expect(opened.writtenIn).toBe(ARCHIVE_FORMAT_VERSION);
    const read = await readAll(bytes);
    const content = read.find(
      each => each.entry.type === "lines" && each.entry.part.kind === "content"
    );
    expect(content?.lines).toEqual([entry("p1", "Hello")]);
    const file = read.find(each => each.entry.type === "media-file");
    expect(file?.body).toEqual(PNG);
  });

  it("refuses a part whose bytes are not those its manifest lists", async () => {
    const { bytes } = await fixtureArchive();
    const damaged = await altered(bytes, file =>
      file.name === contentPartPath("posts", 1)
        ? {
            ...file,
            body: Buffer.from(
              file.body.toString("utf8").replace("Hello", "Hellp")
            ),
          }
        : file
    );
    await expect(readAll(damaged)).rejects.toMatchObject({
      logContext: expect.objectContaining({
        reason: "archive-part-checksum-mismatch",
      }),
    });
  });

  it("checks a part whose lines the reader passed over", async () => {
    const { bytes } = await fixtureArchive();
    const damaged = await altered(bytes, file =>
      file.name === contentPartPath("posts", 1)
        ? {
            ...file,
            body: Buffer.from(
              file.body.toString("utf8").replace("Hello", "Hellp")
            ),
          }
        : file
    );
    const opened = await openArchive(Readable.from([damaged]));
    const passOver = async () => {
      // Every entry asked for, none of its lines read.
      for await (const each of opened.entries()) void each;
    };
    await expect(passOver()).rejects.toMatchObject({
      logContext: expect.objectContaining({
        reason: "archive-part-checksum-mismatch",
      }),
    });
  });

  it("refuses a file whose first entry is not the manifest", async () => {
    const { bytes } = await fixtureArchive();
    const files = await tarFiles(bytes);
    const reordered = await tarOf([files[1], files[0], ...files.slice(2)]);
    await expect(openArchive(Readable.from([reordered]))).rejects.toMatchObject(
      {
        logContext: expect.objectContaining({
          reason: "archive-manifest-not-first",
        }),
      }
    );
  });

  it("passes on the error of a source that fails, rather than calling the file damaged", async () => {
    const { bytes } = await fixtureArchive();
    const lost = new Error("connection reset");
    const source = new Readable({
      read() {
        this.push(bytes.subarray(0, 512));
        this.destroy(lost);
      },
    });
    await expect(openArchive(source)).rejects.toBe(lost);
  });

  it("refuses a file cut off part-way through a part, rather than waiting for the rest", async () => {
    const { bytes } = await fixtureArchive({
      entries: Array.from({ length: 50 }, (_, i) =>
        entry(`p${i}`, `Post ${i}`)
      ),
    });
    await expect(
      readAll(bytes.subarray(0, Math.floor(bytes.length / 2)))
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("lets go of its source when it refuses the manifest", async () => {
    const { bytes } = await fixtureArchive({
      entries: Array.from({ length: 200 }, (_, i) =>
        entry(`p${i}`, `Post ${i}`)
      ),
    });
    const newer = await withManifest(bytes, manifest => ({
      ...manifest,
      formatVersion: ARCHIVE_FORMAT_VERSION + 1,
    }));
    // Handed out a block at a time, so the source is still being read when
    // the manifest is refused.
    const blocks = Array.from(
      { length: Math.ceil(newer.length / 512) },
      (_, i) => newer.subarray(i * 512, (i + 1) * 512)
    );
    const source = Readable.from(blocks);
    await expect(openArchive(source)).rejects.toMatchObject({
      logContext: expect.objectContaining({ reason: "archive-version-newer" }),
    });
    expect(source.listenerCount("data")).toBe(0);
  });

  it("holds every line to the bound, however the stream splits it", async () => {
    const { bytes } = await fixtureArchive();
    // The whole part arrives in one chunk, newline and all.
    await expect(
      (async () => {
        const opened = await openArchive(Readable.from([bytes]), {
          maxLineBytes: 100,
        });
        for await (const each of opened.entries()) {
          if (each.type === "lines")
            for await (const line of each.lines) void line;
        }
      })()
    ).rejects.toMatchObject({
      logContext: expect.objectContaining({ reason: "archive-line-too-long" }),
    });
  });

  it("refuses a media file that is there twice, standing in for another", async () => {
    const one = Buffer.from("one");
    const two = Buffer.from("two");
    const { bytes } = await fixtureArchive({
      files: [one, two],
      mediaRecords: [
        mediaRecord("m1", sha256Of(one)),
        mediaRecord("m2", sha256Of(two)),
      ],
    });
    const doubled = await altered(bytes, file =>
      file.name === mediaFilePath(sha256Of(two))
        ? { ...file, name: mediaFilePath(sha256Of(one)), body: one }
        : file
    );
    await expect(readAll(doubled)).rejects.toMatchObject({
      logContext: expect.objectContaining({
        reason: "archive-media-file-twice",
      }),
    });
  });

  it("refuses an archive whose source closes before its end, with no error to say why", async () => {
    const { bytes } = await fixtureArchive();
    const source = new Readable({
      read() {
        this.push(bytes.subarray(0, 600));
        this.destroy();
      },
    });
    await expect(openArchive(source)).rejects.toMatchObject({
      logContext: expect.objectContaining({ reason: "archive-source-closed" }),
    });
  });

  it("refuses a part holding another number of lines than its manifest says", async () => {
    const { bytes } = await fixtureArchive();
    const path = contentPartPath("posts", 1);
    const claimed = await withManifest(bytes, manifest => ({
      ...manifest,
      parts: (manifest.parts as Array<Record<string, unknown>>).map(part =>
        part.path === path ? { ...part, lines: 2 } : part
      ),
      counts: {
        ...(manifest.counts as Record<string, unknown>),
        entries: { posts: 2 },
      },
    }));
    await expect(readAll(claimed)).rejects.toMatchObject({
      logContext: expect.objectContaining({
        reason: "archive-part-checksum-mismatch",
      }),
    });
  });

  it("checks the lines of a part the reader passes over against their schema", async () => {
    const { bytes } = await fixtureArchive();
    const path = contentPartPath("posts", 1);
    const body = Buffer.from(
      `${JSON.stringify({ ...entry("p1", "Hello"), createdAt: "yesterday" })}\n`
    );
    const rewritten = await withManifest(
      await altered(bytes, file =>
        file.name === path ? { ...file, body } : file
      ),
      manifest => ({
        ...manifest,
        parts: (manifest.parts as Array<Record<string, unknown>>).map(part =>
          part.path === path
            ? { ...part, sha256: sha256Of(body), bytes: body.length }
            : part
        ),
      })
    );
    const opened = await openArchive(Readable.from([rewritten]));
    const passOver = async () => {
      for await (const each of opened.entries()) void each;
    };
    await expect(passOver()).rejects.toMatchObject({
      logContext: expect.objectContaining({ reason: "archive-value-invalid" }),
    });
  });

  it("refuses a file that is not a tar", async () => {
    await expect(
      openArchive(Readable.from([Buffer.from("not a tar".repeat(200))]))
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("refuses an archive made by a newer format version", async () => {
    const { bytes } = await fixtureArchive();
    const newer = await withManifest(bytes, manifest => ({
      ...manifest,
      formatVersion: ARCHIVE_FORMAT_VERSION + 1,
    }));
    await expect(openArchive(Readable.from([newer]))).rejects.toMatchObject({
      logContext: expect.objectContaining({ reason: "archive-version-newer" }),
    });
  });

  it("refuses an encrypted backup it cannot open", async () => {
    const { bytes } = await fixtureArchive();
    const backup = await withManifest(bytes, manifest => ({
      ...manifest,
      profile: "backup",
      encryption: { algorithm: "aes-256-gcm", keyFingerprint: sha256Of("key") },
    }));
    await expect(openArchive(Readable.from([backup]))).rejects.toMatchObject({
      logContext: expect.objectContaining({
        reason: "archive-backup-not-supported",
      }),
    });
  });

  it("refuses an entry its manifest does not list", async () => {
    const { bytes } = await fixtureArchive();
    const files = await tarFiles(bytes);
    const smuggled = await tarOf([
      ...files,
      {
        name: "content/posts/9.ndjson",
        type: "file",
        body: Buffer.from("{}\n"),
      },
    ]);
    await expect(readAll(smuggled)).rejects.toMatchObject({
      logContext: expect.objectContaining({ reason: "archive-entry-unlisted" }),
    });
  });

  it("refuses an entry that is not a plain file", async () => {
    const { bytes } = await fixtureArchive();
    const files = await tarFiles(bytes);
    const linked = await tarOf([
      ...files,
      { name: "content/link", type: "symlink", body: Buffer.alloc(0) },
    ]);
    await expect(readAll(linked)).rejects.toMatchObject({
      logContext: expect.objectContaining({
        reason: "archive-entry-not-a-file",
      }),
    });
  });

  it("refuses an archive missing a part its manifest lists", async () => {
    const { bytes } = await fixtureArchive();
    const cut = await altered(bytes, file =>
      file.name === contentPartPath("posts", 1) ? null : file
    );
    await expect(readAll(cut)).rejects.toMatchObject({
      logContext: expect.objectContaining({ reason: "archive-part-missing" }),
    });
  });

  it("refuses a media file whose bytes do not hash to its name", async () => {
    const { bytes } = await fixtureArchive({
      files: [PNG],
      mediaRecords: [mediaRecord("m1", sha256Of(PNG))],
    });
    const swapped = await altered(bytes, file =>
      file.name === mediaFilePath(sha256Of(PNG))
        ? { ...file, body: Buffer.from("gif") }
        : file
    );
    await expect(readAll(swapped)).rejects.toMatchObject({
      logContext: expect.objectContaining({
        reason: "archive-media-file-mismatch",
      }),
    });
  });

  it("refuses an archive holding fewer media files than its manifest counts", async () => {
    const { bytes } = await fixtureArchive({
      files: [PNG],
      mediaRecords: [mediaRecord("m1", sha256Of(PNG))],
    });
    const lost = await altered(bytes, file =>
      file.name === mediaFilePath(sha256Of(PNG)) ? null : file
    );
    await expect(readAll(lost)).rejects.toMatchObject({
      logContext: expect.objectContaining({ reason: "archive-counts-differ" }),
    });
  });

  it("refuses an archive whose media file is not the one its record names, though every count adds up", async () => {
    // Two files of one length: the stand-in hashes to its own name, and the
    // file count and bytes are those the manifest lists.
    const named = Buffer.from("one");
    const standIn = Buffer.from("two");
    const { bytes } = await fixtureArchive({
      files: [named],
      mediaRecords: [mediaRecord("m1", sha256Of(named))],
    });
    const swapped = await altered(bytes, file =>
      file.name === mediaFilePath(sha256Of(named))
        ? { ...file, name: mediaFilePath(sha256Of(standIn)), body: standIn }
        : file
    );
    await expect(readAll(swapped)).rejects.toMatchObject({
      logContext: expect.objectContaining({
        reason: "archive-media-file-missing",
        sha256: sha256Of(named),
      }),
    });
  });

  it("refuses an archive holding a media file no record names", async () => {
    const named = Buffer.from("one");
    const stray = Buffer.from("stray");
    const { bytes } = await fixtureArchive({
      files: [named, stray],
      mediaRecords: [mediaRecord("m1", sha256Of(named))],
    });
    await expect(readAll(bytes)).rejects.toMatchObject({
      logContext: expect.objectContaining({
        reason: "archive-media-file-unindexed",
        sha256: sha256Of(stray),
      }),
    });
  });

  it("refuses a manifest listing one part twice, whose counts count it twice", async () => {
    const { bytes } = await fixtureArchive();
    const path = contentPartPath("posts", 1);
    const doubled = await withManifest(bytes, manifest => {
      const parts = manifest.parts as Array<Record<string, unknown>>;
      const counts = manifest.counts as { entries: Record<string, number> };
      return {
        ...manifest,
        counts: { ...counts, entries: { posts: counts.entries.posts * 2 } },
        parts: [...parts, ...parts.filter(part => part.path === path)],
      };
    });
    await expect(readAll(doubled)).rejects.toMatchObject({
      logContext: expect.objectContaining({
        reason: "archive-part-listed-twice",
        path,
      }),
    });
  });

  it("refuses a value its part kind's schema does not take, even with a matching checksum", async () => {
    const { bytes } = await fixtureArchive();
    const path = contentPartPath("posts", 1);
    const body = Buffer.from(
      `${JSON.stringify({ ...entry("p1", "Hello"), createdAt: "yesterday" })}\n`
    );
    const rewritten = await withManifest(
      await altered(bytes, file =>
        file.name === path ? { ...file, body } : file
      ),
      manifest => ({
        ...manifest,
        parts: (manifest.parts as Array<Record<string, unknown>>).map(part =>
          part.path === path
            ? { ...part, sha256: sha256Of(body), bytes: body.length }
            : part
        ),
      })
    );
    await expect(readAll(rewritten)).rejects.toMatchObject({
      logContext: expect.objectContaining({ reason: "archive-value-invalid" }),
    });
  });
});

describe("the writer's own checks", () => {
  it("refuses to write a value its part kind's schema does not take", async () => {
    await expect(
      fixtureArchive({
        entries: [{ ...entry("p1", "Hello"), createdAt: "yesterday" }],
      })
    ).rejects.toMatchObject({
      logContext: expect.objectContaining({
        reason: "archive-part-does-not-match-its-schema",
      }),
    });
  });

  it("refuses to write a manifest listing one part twice", async () => {
    const { manifest, spool, files } = await fixtureParts();
    try {
      const doubled = {
        ...manifest,
        parts: [...manifest.parts, manifest.parts[1]],
      };
      expect(() =>
        writeArchive({ manifest: doubled, spool, mediaFiles: files })
      ).toThrow(
        expect.objectContaining({
          logContext: expect.objectContaining({
            reason: "archive-manifest-does-not-match-its-schema",
          }),
        })
      );
    } finally {
      await spool.dispose();
    }
  });
});
