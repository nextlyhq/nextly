/**
 * Small archives written from fixed values, and the tools the tests use to
 * take one apart and put it together altered.
 */
import { createHash } from "node:crypto";
import { Readable } from "node:stream";

import { extract as tarExtract, pack as tarPack } from "tar-stream";

import {
  ARCHIVE_FORMAT,
  ARCHIVE_FORMAT_VERSION,
  contentPartPath,
  MEDIA_INDEX_PATH,
  SCHEMA_PATH,
} from "../../format";
import { countsOf } from "../../part-kinds";
import { PartWriter } from "../../part-writer";
import type { ArchiveManifest } from "../../schemas/manifest";
import { createTempDirSpool, type ArchiveSpool } from "../../spool";
import { writeArchive, type ArchiveMediaFile } from "../../write-archive";

export const MADE_AT = "2026-12-01T09:30:00.000Z";

export function sha256Of(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** A whole stream's bytes. */
export async function bytesOf(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** A media file held in memory. */
export function memoryFile(bytes: Buffer): ArchiveMediaFile {
  return {
    sha256: sha256Of(bytes),
    size: bytes.length,
    open: () => Promise.resolve(Readable.from([bytes])),
  };
}

/** One entry line of the fixture. */
export function entry(id: string, title: string): Record<string, unknown> {
  return {
    id,
    status: "published",
    createdAt: MADE_AT,
    updatedAt: MADE_AT,
    firstPublishedAt: MADE_AT,
    createdBy: null,
    values: { title },
    languages: {},
    workingDrafts: [],
  };
}

/** A media record line naming a file by its SHA-256. */
export function mediaRecord(id: string, sha256: string | null) {
  return {
    id,
    sha256,
    filename: `${id}.png`,
    originalFilename: `${id}.png`,
    mimeType: "image/png",
    size: 3,
    width: null,
    height: null,
    duration: null,
    url: `/uploads/${id}.png`,
    thumbnailUrl: null,
    thumbnail96Url: null,
    thumbnail320Url: null,
    focalX: null,
    focalY: null,
    altText: null,
    caption: null,
    tags: null,
    folderId: null,
    uploadedBy: null,
    uploadedAt: MADE_AT,
    updatedAt: MADE_AT,
    mainColor: null,
  };
}

/** What a fixture archive holds. */
export interface FixtureContents {
  readonly entries?: ReadonlyArray<Record<string, unknown>>;
  readonly files?: readonly Buffer[];
  readonly mediaRecords?: ReadonlyArray<Record<string, unknown>>;
}

/** A fixture archive's manifest, and the spool its parts are in: the caller disposes of it. */
export async function fixtureParts(contents: FixtureContents = {}): Promise<{
  manifest: ArchiveManifest;
  spool: ArchiveSpool;
  files: ArchiveMediaFile[];
}> {
  const spool = await createTempDirSpool();
  const writer = new PartWriter(spool);
  await writer.json({ kind: "schema" }, SCHEMA_PATH, {
    collections: [],
    singles: [],
    fieldGroups: [],
  });
  const lines = writer.lines({
    description: { kind: "content", collection: "posts" },
    pathOf: n => contentPartPath("posts", n),
  });
  for (const line of contents.entries ?? [entry("p1", "Hello")]) {
    await lines.add(line);
  }
  await lines.end();
  const records = writer.lines({
    description: { kind: "media-index" },
    pathOf: () => MEDIA_INDEX_PATH,
    whole: true,
  });
  for (const record of contents.mediaRecords ?? []) await records.add(record);
  await records.end();
  const files = (contents.files ?? []).map(memoryFile);
  const parts = writer.parts();
  const manifest: ArchiveManifest = {
    format: ARCHIVE_FORMAT,
    formatVersion: ARCHIVE_FORMAT_VERSION,
    profile: "export",
    encryption: null,
    nextlyVersion: "0.0.0-test",
    madeAt: MADE_AT,
    madeBy: { kind: "person", id: "u1", name: "Sara" },
    madeFor: null,
    source: { database: "sqlite", siteId: null, environment: "local" },
    schemaHash: parts[0].sha256,
    languages: null,
    plugins: [],
    notIncluded: [],
    options: { history: false, mediaFiles: true },
    counts: countsOf(parts, {
      files: files.length,
      fileBytes: files.reduce((sum, file) => sum + file.size, 0),
    }),
    parts: [...parts],
  };
  return { manifest, spool, files };
}

/** A fixture archive's manifest and bytes. */
export async function fixtureArchive(
  contents: FixtureContents = {}
): Promise<{ manifest: ArchiveManifest; bytes: Buffer }> {
  const { manifest, spool, files } = await fixtureParts(contents);
  try {
    const bytes = await bytesOf(
      writeArchive({ manifest, spool, mediaFiles: files })
    );
    return { manifest, bytes };
  } finally {
    await spool.dispose();
  }
}

/** One tar entry, whole. */
export interface TarFile {
  name: string;
  type: string;
  body: Buffer;
}

/** Every entry of a tar, in order. */
export async function tarFiles(bytes: Buffer): Promise<TarFile[]> {
  const files: TarFile[] = [];
  const extract = tarExtract();
  const done = new Promise<void>((resolve, reject) => {
    extract.on("finish", resolve);
    extract.on("error", reject);
  });
  extract.on("entry", (header, stream, next) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("end", () => {
      files.push({
        name: header.name,
        type: header.type ?? "file",
        body: Buffer.concat(chunks),
      });
      next();
    });
  });
  Readable.from([bytes]).pipe(extract);
  await done;
  return files;
}

/** A tar of these entries, in order. */
export async function tarOf(files: readonly TarFile[]): Promise<Buffer> {
  const pack = tarPack();
  const out = bytesOf(pack);
  for (const file of files) {
    if (file.type === "directory") {
      pack.entry({ name: file.name, type: "directory" });
    } else if (file.type === "symlink") {
      pack.entry({ name: file.name, type: "symlink", linkname: "/etc/passwd" });
    } else {
      pack.entry({ name: file.name, size: file.body.length }, file.body);
    }
  }
  pack.finalize();
  return out;
}
