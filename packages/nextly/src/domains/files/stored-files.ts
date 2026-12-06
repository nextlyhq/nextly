/**
 * Files trusted server code keeps in a collection of private files: stored
 * from bytes it already holds, read back, and deleted, with no browser and no
 * caller to judge. A plugin reaches these through `ctx.files`, for its own
 * collections only (`plugins/plugin-files`).
 *
 * **Store** judges the bytes as an upload's confirm judges them, by the
 * collection's own policy: the name, the type the bytes claim (stated, or
 * from the name), the size, and then the bytes themselves against that type
 * (`judgeClaim`, `detectAndCompareMime`). Nothing is written before that.
 * The bytes are written first, under a key the store makes, then the entry
 * as `ready` with the file's own fields filled in by this trusted code; if
 * the entry cannot be written, the bytes are deleted again, so no file is
 * left that no entry names.
 *
 * **Read** answers a `ready` file's bytes, or `null` for any other entry or
 * none. **Delete** deletes the entry; its bytes go with it through the hook
 * that removes every deleted private file's bytes (`delete-stored-file`).
 *
 * Who may open a stored file through Nextly's routes is still only the
 * collection's `access`: the checked download serves these files as it
 * serves uploaded ones.
 *
 * @module domains/files/stored-files
 * @experimental
 */
import { createHash, randomUUID } from "node:crypto";

import { z } from "zod";

import { nextlyValidationFromZod } from "../../api/zod-to-nextly-error";
import { runAsPrincipal } from "../../auth/principal-scope";
import { unwrapServiceResult } from "../../dispatcher/helpers/service-envelope";
import { NextlyError } from "../../errors/nextly-error";
import { getNextlyLogger } from "../../observability";
import type { CollectionsHandler } from "../../services/collections-handler";
import { detectAndCompareMime } from "../../services/upload-validation/magic-bytes";
import { resolveClaimedMimeType } from "../../services/upload-validation/mime";
import {
  isStorageReadTooLarge,
  StorageReadTooLargeError,
} from "../../storage/read-errors";
import { getMediaStorage } from "../../storage/storage";

import type { FileUploader } from "./file-caller";
import {
  collections,
  fileEntry,
  filesCollection,
  judgeClaim,
} from "./file-uploads";

/**
 * A file for trusted code to store.
 *
 * @experimental
 */
export interface StoreFileInput {
  /** The file's bytes. */
  bytes: Uint8Array;
  /** The name it is kept and downloaded under. Never part of its storage key. */
  filename: string;
  /**
   * The type the file says it is, such as a browser reported it. Absent, it
   * is taken from the name's extension where Nextly knows it. Either way the
   * bytes are checked against it.
   */
  mimeType?: string;
  /** The collection's own fields for the entry, beside the file's. */
  data?: Record<string, unknown>;
}

/**
 * A stored file, as storing it answers. Never where it is kept.
 *
 * @experimental
 */
export interface StoredFileInfo {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
}

/**
 * A stored file with its bytes, as reading it answers.
 *
 * @experimental
 */
export interface StoredFileContent {
  filename: string;
  mimeType: string;
  size: number;
  bytes: Uint8Array;
}

/** A store request, parsed at the boundary: trusted code's input is still input. */
const storeFileInput = z
  .object({
    bytes: z
      .instanceof(Uint8Array)
      .refine(bytes => bytes.byteLength > 0, "The file is empty."),
    filename: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(255).optional(),
    data: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

/** The input, or a validation refusal naming what is wrong with it. */
function parsedInput(input: StoreFileInput): StoreFileInput {
  const parsed = storeFileInput.safeParse(input);
  if (!parsed.success) throw nextlyValidationFromZod(parsed.error);
  return parsed.data;
}

/** The refusal of bytes that are not the type they claim. */
function contentMismatch(slug: string): never {
  throw NextlyError.validation({
    errors: [
      {
        path: "file",
        code: "FILE_CONTENT_MISMATCH",
        message: "The file's content is not the type it claimed.",
      },
    ],
    logContext: { reason: "stored-file-content-mismatch", collection: slug },
  });
}

/**
 * Store `input` in the collection of files `slug`, as `storer`, and answer
 * the new entry. Judged first, written second, as the module says.
 *
 * @experimental
 */
export async function storeFile(
  slug: string,
  input: StoreFileInput,
  storer: FileUploader
): Promise<StoredFileInfo> {
  const collection = filesCollection(slug);
  const parsed = parsedInput(input);
  const bytes = Buffer.from(
    parsed.bytes.buffer,
    parsed.bytes.byteOffset,
    parsed.bytes.byteLength
  );
  const claim = judgeClaim(
    {
      filename: parsed.filename,
      mimeType: resolveClaimedMimeType(
        parsed.filename,
        parsed.mimeType ?? "",
        bytes
      ),
      size: bytes.length,
    },
    collection
  );
  if (!(await detectAndCompareMime(bytes, claim.mimeType)).ok) {
    contentMismatch(slug);
  }

  const files = getMediaStorage().getPrivateFiles(slug);
  const key = files.newKey();
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await files.put(key, bytes, { mimeType: claim.mimeType });

  const data = parsed.data ?? {};
  let result: Awaited<ReturnType<CollectionsHandler["createEntry"]>>;
  try {
    // As the system, whatever person's frame the caller is in: trusted code
    // writes the file's own fields, which no caller may.
    result = await runAsPrincipal(null, async () =>
      collections().createEntry(
        {
          collectionName: slug,
          overrideAccess: true,
          depth: 0,
          // A private file has no public page whose cache a write expires.
          disableRevalidate: true,
        },
        {
          ...data,
          // An entry needs a title and an address of its own. Neither is
          // the storage key, which no caller ever learns.
          title: data.title ?? claim.filename,
          slug: data.slug ?? `file-${randomUUID()}`,
          // After the caller's data, so none of it stands for the file's.
          filename: claim.filename,
          mimeType: claim.mimeType,
          size: claim.size,
          sha256,
          storageKey: key,
          fileStatus: "ready",
          uploadedByKind: storer.kind,
          uploadedById: storer.id,
        }
      )
    );
  } catch (error) {
    // Whether the entry committed is unknown when the write throws, so the
    // bytes are kept: a stray file costs disk, a deleted one in use loses
    // the file. The key is logged for whoever clears it.
    getNextlyLogger().warn({
      kind: "stored-file-entry-unknown",
      collection: slug,
      key,
    });
    throw error;
  }
  if (!result.success && result.committed !== true) {
    // Nothing committed, so no entry names the bytes: removed, so none are
    // left behind. The entry's own failure is what the caller is told.
    await files.delete(key).catch(() => undefined);
  }
  // A failure that still committed (one met while preparing the answer after
  // the insert) leaves an entry naming the bytes: they stay, and the failure
  // is reported.
  const created = unwrapServiceResult<{ id: unknown }>(result, {
    reason: "stored-file-entry-not-created",
    collection: slug,
  });
  return {
    id: String(created.id),
    filename: claim.filename,
    mimeType: claim.mimeType,
    size: claim.size,
  };
}

/**
 * The ready file `id` of the collection of files `slug`, with its bytes, or
 * `null` when there is none: no such entry, one not ready, or bytes no
 * longer there.
 *
 * `maxBytes` is the most the reader can take, such as an email's attachment
 * limit, where it is less than the collection's own `maxSize`. A file larger
 * than it is refused with `STORAGE_READ_TOO_LARGE` before its bytes are read
 * (by the size its entry records), and the read itself is capped at it, so a
 * reader is never handed more than it asked to hold.
 *
 * @experimental
 */
export async function readStoredFile(
  slug: string,
  id: string,
  options: { readonly maxBytes?: number } = {}
): Promise<StoredFileContent | null> {
  const { policy } = filesCollection(slug);
  const entry = await fileEntry(slug, id);
  const key = entry?.storageKey;
  if (
    entry === null ||
    entry.fileStatus !== "ready" ||
    typeof key !== "string"
  ) {
    return null;
  }
  // The reader's cap binds only where it is tighter than the collection's.
  const readerCap =
    options.maxBytes !== undefined && options.maxBytes < policy.maxSize
      ? options.maxBytes
      : undefined;
  const recorded = Number(entry.size);
  if (readerCap !== undefined && recorded > readerCap) {
    throw new StorageReadTooLargeError(`${slug}/${id}`, readerCap, recorded);
  }
  let bytes: Buffer | null;
  try {
    bytes = await getMediaStorage()
      .getPrivateFiles(slug)
      .read(key, { maxBytes: readerCap ?? policy.maxSize });
  } catch (error) {
    // Over the reader's own cap (the bytes outgrew what the entry records):
    // the reader's refusal to answer. Over the collection's: not a file this
    // collection holds.
    if (isStorageReadTooLarge(error)) {
      if (readerCap !== undefined) throw error;
      return null;
    }
    throw error;
  }
  if (bytes === null) return null;
  return {
    filename: String(entry.filename),
    mimeType: String(entry.mimeType),
    size: Number(entry.size),
    bytes,
  };
}

/**
 * Delete the file `id` of the collection of files `slug`: its entry, and
 * with it its bytes. Deleting one that is not there is not an error.
 *
 * @experimental
 */
export async function deleteStoredFile(
  slug: string,
  id: string
): Promise<void> {
  filesCollection(slug);
  const result = await runAsPrincipal(null, () =>
    collections().deleteEntry({
      collectionName: slug,
      entryId: id,
      overrideAccess: true,
    })
  );
  if (!result.success && result.statusCode === 404) return;
  unwrapServiceResult(result, {
    reason: "stored-file-entry-not-deleted",
    collection: slug,
  });
}
