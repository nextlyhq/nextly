/**
 * Uploading a private file: start, then confirm.
 *
 * **Start** checks the caller may create an entry in the collection, by the
 * one access decision, as the caller; judges what the file claims to be
 * against the collection's own `files` policy; records the entry as pending
 * with the file's own fields; and answers a short link the browser sends the
 * bytes to, straight to storage. Nothing is written before the claim is
 * judged and the caller is recognised.
 *
 * **Confirm** is the only way a file becomes `ready`: only the caller who
 * started the upload may ask, within the collection's wait, and the bytes
 * storage holds are read back and checked, their size against the claim and
 * their content against the claimed type. Bytes that fail are deleted and the
 * entry is marked `rejected` with why. Confirming a ready file again answers
 * as the first confirm did.
 *
 * The routes and their answers are in `api/file-routes.ts`.
 *
 * @module domains/files/file-uploads
 * @experimental
 */
import { createHash, randomUUID } from "node:crypto";

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { z } from "zod";

import {
  resolveFilesPolicy,
  type CollectionFilesConfig,
  type FilesPolicy,
} from "../../collections/config/collection-files";
import { container } from "../../di/container";
import { unwrapServiceResult } from "../../dispatcher/helpers/service-envelope";
import { NextlyError } from "../../errors/nextly-error";
import type { CollectionsHandler } from "../../services/collections-handler";
import { isBlockedExtension } from "../../services/upload-validation/extensions";
import { validateFilename } from "../../services/upload-validation/filename";
import { detectAndCompareMime } from "../../services/upload-validation/magic-bytes";
import {
  canonicalMimeType,
  DEFAULT_ACCEPTED_FORMATS,
} from "../../services/upload-validation/mime";
import { withOnWritten, type OnWritten } from "../../shared/lib/on-written";
import type { PrivateFileStore } from "../../storage/private-files";
import { isStorageReadTooLarge } from "../../storage/read-errors";
import { getMediaStorage } from "../../storage/storage";

import {
  asFileCaller,
  fileCaller,
  isUploader,
  type FileCaller,
} from "./file-caller";
import { uploadRowWriter } from "./upload-row";

/** How long an upload link lasts, in seconds: the storage layer's own cap. */
export const UPLOAD_LINK_SECONDS = 300;

/** What a start request may carry. */
export const startUploadBody: z.ZodType<StartUploadBody> = z
  .object({
    filename: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(255),
    size: z.number().int().positive(),
    /** The app's own fields for the entry, judged by its field rules. */
    data: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

/** A start request, as {@link startUploadBody} accepts it. */
export interface StartUploadBody {
  filename: string;
  mimeType: string;
  size: number;
  data?: Record<string, unknown>;
}

/** The collection whose files are asked for, and its policy. */
export interface FilesCollection {
  slug: string;
  policy: FilesPolicy;
}

/**
 * The collection `slug` and its `files` policy, or "not found" for a slug
 * that names no collection with files: the same answer a missing file gets,
 * so the routes do not say which collections exist.
 */
export function filesCollection(slug: string): FilesCollection {
  const config = container.get<{
    collections?: ReadonlyArray<{
      slug: string;
      files?: CollectionFilesConfig;
    }>;
  }>("config");
  const found = (config.collections ?? []).find(
    collection => collection.slug === slug && collection.files !== undefined
  );
  if (found?.files === undefined) {
    throw NextlyError.notFound({
      logContext: { reason: "not-a-files-collection", collection: slug },
    });
  }
  return { slug, policy: resolveFilesPolicy(found.files) };
}

export function collections(): CollectionsHandler {
  return container.get<CollectionsHandler>("collectionsHandler");
}

/** A refusal of what an upload claims, naming what is wrong with it. */
function refuseClaim(code: string, message: string, collection: string): never {
  throw NextlyError.validation({
    errors: [{ path: "file", code, message }],
    logContext: { reason: "file-claim-refused", collection, code },
  });
}

/**
 * The claim, judged against the collection's policy before anything is
 * written: a plain file name with no blocked extension, a type the collection
 * accepts, and a size within its limit. Where the type is one Nextly knows
 * the extensions of, the name must carry one of them, so a file saved under
 * its name opens as what it was checked to be. Exported so a file trusted
 * code stores (`stored-files`) is judged by this same rule.
 */
export function judgeClaim(
  body: StartUploadBody,
  { slug, policy }: FilesCollection
): { filename: string; mimeType: string; size: number } {
  const filename = body.filename.trim();
  if (!validateFilename(filename).ok || isBlockedExtension(filename)) {
    refuseClaim("FILE_NAME_INVALID", "The file name is not allowed.", slug);
  }
  const mimeType = canonicalMimeType(body.mimeType);
  if (!policy.accept.includes(mimeType)) {
    refuseClaim(
      "FILE_TYPE_NOT_ACCEPTED",
      "This type of file is not accepted here.",
      slug
    );
  }
  const known = DEFAULT_ACCEPTED_FORMATS.find(
    format => format.mimeType === mimeType
  );
  const lower = filename.toLowerCase();
  if (known && !known.extensions.some(extension => lower.endsWith(extension))) {
    refuseClaim(
      "FILE_NAME_TYPE_MISMATCH",
      "The file name's extension does not match its type.",
      slug
    );
  }
  if (body.size > policy.maxSize) {
    refuseClaim("FILE_TOO_LARGE", "The file is larger than allowed.", slug);
  }
  return { filename, mimeType, size: body.size };
}

/** The services' options for a checked write or read made as `caller`. */
export function checkedAs(caller: FileCaller): {
  overrideAccess: false;
  user?: FileCallerUser;
  authenticatedScope?: FileCallerScope;
  actor?: FileCallerActor;
} {
  return caller.type === "staff"
    ? {
        overrideAccess: false,
        user: caller.read.user,
        ...(caller.read.authenticatedScope
          ? { authenticatedScope: caller.read.authenticatedScope }
          : {}),
        actor: caller.actor,
      }
    : { overrideAccess: false };
}

type StaffCaller = Extract<FileCaller, { type: "staff" }>;
type FileCallerUser = StaffCaller["read"]["user"];
type FileCallerScope = NonNullable<StaffCaller["read"]["authenticatedScope"]>;
type FileCallerActor = StaffCaller["actor"];

/**
 * A trusted write of a file's own fields, which no caller may make.
 * `onWritten` runs last in the write's own transaction, on each attempt of
 * it, told the entry as the write's row lock found it: what it throws fails
 * the write.
 */
export async function writeFileFields(
  slug: string,
  id: string,
  fields: Record<string, unknown>,
  onWritten?: OnWritten
): Promise<void> {
  unwrapServiceResult(
    await collections().updateEntry(
      withOnWritten(
        {
          collectionName: slug,
          entryId: id,
          overrideAccess: true,
          depth: 0,
          disableRevalidate: true,
        },
        onWritten
      ),
      { ...fields, _overwrite: true }
    ),
    { reason: "file-fields-not-written", collection: slug }
  );
}

/** What a start answers: the new entry's id and where to send the bytes. */
export interface StartedUpload {
  id: string;
  upload: {
    url: string;
    method: "PUT" | "POST";
    headers: Record<string, string>;
    expiresAt: string;
  };
}

/**
 * Start an upload to `slug` for the caller on `request`. The caller is
 * recognised and the claim judged first; the entry is then created as the
 * caller, by the collection's create rule and field rules, and given the
 * file's own fields by trusted code; the link last.
 */
export async function startUpload(
  request: Request,
  slug: string,
  body: StartUploadBody
): Promise<StartedUpload> {
  const collection = filesCollection(slug);
  const caller = await fileCaller(request, collection.policy.principals);
  const claim = judgeClaim(body, collection);
  const files = getMediaStorage().getPrivateFiles(slug);

  const data = body.data ?? {};
  const created = unwrapServiceResult<{ id: unknown }>(
    await asFileCaller(caller, () =>
      collections().createEntry(
        {
          request,
          collectionName: slug,
          depth: 0,
          // A private file has no public page whose cache a write expires.
          disableRevalidate: true,
          ...checkedAs(caller),
        },
        {
          ...data,
          // An entry needs a title and an address of its own. Neither is the
          // storage key, which no caller ever learns.
          title: data.title ?? claim.filename,
          slug: data.slug ?? `file-${randomUUID()}`,
        }
      )
    ),
    { reason: "file-entry-not-created", collection: slug }
  );
  const id = String(created.id);

  const key = files.newKey();
  await writeFileFields(slug, id, {
    filename: claim.filename,
    mimeType: claim.mimeType,
    size: claim.size,
    storageKey: key,
    // Kept after the file is confirmed or rejected, until the link expires:
    // bytes sent through it late land here, and are removed from here.
    uploadKey: key,
    fileStatus: "pending",
    uploadedByKind: caller.uploader.kind,
    uploadedById: caller.uploader.id,
  });
  const link = await files.uploadUrl(key, {
    mimeType: claim.mimeType,
    size: claim.size,
    expiresIn: UPLOAD_LINK_SECONDS,
  });
  return {
    id,
    upload: {
      url: link.uploadUrl,
      method: link.method,
      headers: link.headers ?? {},
      expiresAt: link.expiresAt.toISOString(),
    },
  };
}

/** An entry of a files collection, as trusted code reads it. */
export interface FileEntry {
  id: string;
  filename?: unknown;
  mimeType?: unknown;
  size?: unknown;
  storageKey?: unknown;
  uploadKey?: unknown;
  fileStatus?: unknown;
  uploadedByKind?: unknown;
  uploadedById?: unknown;
  createdAt?: unknown;
}

/**
 * The entry `id` of `slug` as trusted code reads it, or `null`. Bound to
 * `id`: a read a hook pointed at another entry is `null`, and the entry
 * carries its stored id, whatever id a read hook presents it under.
 */
export async function fileEntry(
  slug: string,
  id: string
): Promise<FileEntry | null> {
  const found = await collections().getEntry({
    collectionName: slug,
    entryId: id,
    overrideAccess: true,
    depth: 0,
  });
  if (!found.success) {
    if (found.statusCode === 404) return null;
    unwrapServiceResult(found, {
      reason: "file-entry-not-read",
      collection: slug,
    });
  }
  const data = found.data as FileEntry | null;
  if (data === null || found.resolvedEntryId !== id) return null;
  return { ...data, id };
}

/** The one refusal for an upload that is missing or not the caller's. */
function uploadNotFound(slug: string, reason: string): never {
  throw NextlyError.notFound({
    logContext: { reason, collection: slug },
  });
}

/**
 * The key a confirmed file is kept under, derived from its upload's key and
 * the checked bytes' own hash: in the collection's folder, so the store owns
 * it, and never the upload key, so the upload link cannot write it. Derived
 * rather than drawn at random, so a retried attempt of the write that
 * settles the upload stores the same object again rather than another; and
 * keyed by the bytes too, so bytes read after the link was used again never
 * land on a copy checked before. Only the write that settles the upload
 * stores it (`settleUpload`). The entry's key and hash are written together,
 * so they always name one copy.
 */
function confirmedKeyFor(
  files: PrivateFileStore,
  uploadKey: string,
  sha256: string
): string {
  const hex = createHash("sha256")
    .update(`${uploadKey}\n${sha256}`)
    .digest("hex");
  const id = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
  return `${files.prefix}${id}`;
}

/** What a confirm answers about a ready file. Never where it is stored. */
export interface ConfirmedUpload {
  id: string;
  fileStatus: "ready";
  filename: string;
  mimeType: string;
  size: number;
}

function confirmed(entry: FileEntry): ConfirmedUpload {
  return {
    id: entry.id,
    fileStatus: "ready",
    filename: String(entry.filename),
    mimeType: String(entry.mimeType),
    size: Number(entry.size),
  };
}

/** Why a file was refused, as its entry records it and the uploader is told. */
type RejectReason =
  | "abandoned"
  | "size-mismatch"
  | "type-mismatch"
  | "already-rejected";

const REJECTED_MESSAGE: Record<RejectReason, string> = {
  abandoned: "The upload was not confirmed in time.",
  "size-mismatch": "The file's size is not the size it claimed.",
  "type-mismatch": "The file's content is not the type it claimed.",
  "already-rejected": "The file was rejected.",
};

/** The refusal an uploader gets for a rejected file. */
function rejectedError(slug: string, reason: RejectReason): NextlyError {
  return NextlyError.validation({
    errors: [
      {
        path: "file",
        code: "FILE_REJECTED",
        message: REJECTED_MESSAGE[reason],
      },
    ],
    logContext: { reason: "file-rejected", collection: slug, why: reason },
  });
}

/** Whether an entry's `fileStatus` is still waiting for a confirm: unset counts. */
function isPending(fileStatus: unknown): boolean {
  return fileStatus === "pending" || fileStatus == null;
}

/** What an entry write that settles an upload makes of it. */
interface Settlement {
  /** The entry's fields as it is settled. */
  fields: Record<string, unknown>;
  /** The checked copy the entry is pointed at, stored by the settling write. */
  copy?: { key: string; bytes: Buffer; mimeType: string };
  /** The row the settling write records (`uploadRowWriter`), where it records one. */
  row?: (tx: TransactionContext) => Promise<void>;
}

/**
 * Settle upload `id` of `slug` as `settlement` says; or, where a confirm or
 * the sweep settled it first, nothing, answering the entry as that left it.
 *
 * One write settles an upload. The entry write takes its row's lock before
 * anything else, and its `onWritten` runs under that lock: it finds the
 * upload still pending, as the lock found it, before it stores the checked
 * copy and writes the row, or refuses and the write rolls back. A second
 * confirm of the same upload waits on the lock, then finds it settled. A
 * copy whose row then fails is removed under the same lock, before the write
 * rolls back, so no copy a committed entry or another confirm's write points
 * at is ever removed. One left by a write that fails after its `onWritten`
 * is only unused bytes, and stays.
 */
async function settleUpload(
  files: PrivateFileStore,
  slug: string,
  id: string,
  settlement: Settlement
): Promise<FileEntry | null> {
  try {
    await writeFileFields(slug, id, settlement.fields, async (tx, written) => {
      if (
        written.before === undefined ||
        !isPending(written.before.fileStatus)
      ) {
        throw NextlyError.conflict({
          reason: "state",
          logContext: { reason: "upload-settled-meanwhile", collection: slug },
        });
      }
      const { copy } = settlement;
      if (copy !== undefined) {
        await files.put(copy.key, copy.bytes, { mimeType: copy.mimeType });
      }
      try {
        await settlement.row?.(tx);
      } catch (error) {
        // The write's own failure is what the caller is told, whatever
        // becomes of the copy.
        if (copy !== undefined) {
          await files.delete(copy.key).catch(() => undefined);
        }
        throw error;
      }
    });
    return null;
  } catch (error) {
    // Settled meanwhile, by whichever got the lock first: answered as that
    // left it. Still pending, the write's own failure is the answer.
    const now = await fileEntry(slug, id).catch(() => null);
    if (now !== null && !isPending(now.fileStatus)) return now;
    throw error;
  }
}

/**
 * Reject the file: mark the entry `rejected` with why, then delete its
 * bytes, so a file is never left counted with bytes that failed, and a
 * write that fails leaves the upload pending with its bytes, to be confirmed
 * or swept again. Deleting bytes that are not there is not an error. Where a
 * confirm or the sweep settled the upload first, nothing is changed and the
 * entry is answered as that left it (`settleUpload`); otherwise null.
 */
export async function rejectFile(
  files: PrivateFileStore,
  slug: string,
  entry: FileEntry,
  reason: RejectReason,
  /**
   * Who confirmed the upload the rejection settles, whose `file.uploaded` row
   * is then written in the entry's own transaction; none for the site's own
   * sweep of abandoned uploads.
   */
  confirmedBy?: FileCaller
): Promise<FileEntry | null> {
  const settled = await settleUpload(files, slug, entry.id, {
    fields: { fileStatus: "rejected", rejectReason: reason },
    ...(confirmedBy === undefined
      ? {}
      : {
          row: uploadRowWriter(confirmedBy, slug, entry.id, {
            outcome: "rejected",
            reason,
          }),
        }),
  });
  if (settled !== null) return settled;
  if (typeof entry.storageKey === "string" && files.owns(entry.storageKey)) {
    await files.delete(entry.storageKey);
  }
  return null;
}

/** What a confirm answers for an upload another settled first. */
function answeredAsSettled(slug: string, now: FileEntry): ConfirmedUpload {
  if (now.fileStatus === "ready") return confirmed(now);
  throw rejectedError(slug, "already-rejected");
}

/**
 * Refuse the file for `reason`, confirmed by `caller`: the refusal, or the
 * answer for an upload another settled first.
 */
async function refused(
  files: PrivateFileStore,
  slug: string,
  entry: FileEntry,
  reason: RejectReason,
  caller: FileCaller
): Promise<ConfirmedUpload> {
  const settled = await rejectFile(files, slug, entry, reason, caller);
  if (settled !== null) return answeredAsSettled(slug, settled);
  throw rejectedError(slug, reason);
}

/** Whether an upload that started at `createdAt` has waited past `seconds`. */
function waitedTooLong(createdAt: unknown, seconds: number): boolean {
  const started = new Date(String(createdAt)).getTime();
  return !Number.isFinite(started) || Date.now() - started > seconds * 1000;
}

/** The bytes of `key`, read with the collection's own size as the limit. */
async function storedBytes(
  files: PrivateFileStore,
  key: string,
  maxSize: number
): Promise<Buffer | "too-large" | null> {
  try {
    return await files.read(key, { maxBytes: maxSize });
  } catch (error) {
    if (isStorageReadTooLarge(error)) return "too-large";
    throw error;
  }
}

/**
 * Confirm the upload `id` of `slug` for the caller on `request`. Only the
 * caller who started it may; anyone else, and an id with no upload, are
 * answered "not found" alike.
 */
export async function completeUpload(
  request: Request,
  slug: string,
  id: string
): Promise<ConfirmedUpload> {
  const collection = filesCollection(slug);
  const caller = await fileCaller(request, collection.policy.principals);
  const entry = await fileEntry(slug, id);
  if (
    entry === null ||
    !isUploader(caller, {
      kind: entry.uploadedByKind,
      id: entry.uploadedById,
    })
  ) {
    uploadNotFound(slug, "upload-not-found-for-caller");
  }

  if (entry.fileStatus === "ready") return confirmed(entry);
  if (entry.fileStatus === "rejected") {
    throw rejectedError(slug, "already-rejected");
  }

  const files = getMediaStorage().getPrivateFiles(slug);
  const key = String(entry.storageKey);
  if (waitedTooLong(entry.createdAt, collection.policy.pendingTimeout)) {
    return refused(files, slug, entry, "abandoned", caller);
  }

  const head = await files.head(key);
  if (head === null) return nothingArrived(slug, id);
  const claimedSize = Number(entry.size);
  if (head.size !== claimedSize) {
    return refused(files, slug, entry, "size-mismatch", caller);
  }
  const bytes = await storedBytes(files, key, collection.policy.maxSize);
  if (bytes === null) {
    // As above: another confirm of this upload finished first.
    const now = await fileEntry(slug, id);
    if (now?.fileStatus === "ready") return confirmed(now);
    uploadNotFound(slug, "upload-bytes-vanished");
  }
  if (bytes === "too-large" || bytes.length !== claimedSize) {
    return refused(files, slug, entry, "size-mismatch", caller);
  }
  const content = await detectAndCompareMime(bytes, String(entry.mimeType));
  if (!content.ok) {
    return refused(files, slug, entry, "type-mismatch", caller);
  }

  return keptAsReady(files, caller, slug, entry, bytes);
}

/**
 * What a confirm answers when the upload's key holds nothing: a confirm of
 * the same upload that finished meanwhile moved the bytes to the confirmed
 * key, and is answered as it was; otherwise nothing has arrived yet, and the
 * entry stays pending, so the browser may send the bytes and confirm again
 * within the wait.
 */
async function nothingArrived(
  slug: string,
  id: string
): Promise<ConfirmedUpload> {
  const now = await fileEntry(slug, id);
  if (now?.fileStatus === "ready") return confirmed(now);
  throw NextlyError.validation({
    errors: [
      {
        path: "file",
        code: "FILE_NOT_UPLOADED",
        message: "No file has been received for this upload yet.",
      },
    ],
    logContext: { reason: "file-not-uploaded", collection: slug },
  });
}

/**
 * Settle the upload `entry` as ready with its checked `bytes`, confirmed by
 * `caller`. The bytes are kept under a key of their own, which the upload
 * link cannot write: the link stays usable until it expires, and a second
 * PUT through it must never replace a file already confirmed. The entry is
 * pointed at the new key before the upload's own object is removed.
 */
async function keptAsReady(
  files: PrivateFileStore,
  caller: FileCaller,
  slug: string,
  entry: FileEntry,
  bytes: Buffer
): Promise<ConfirmedUpload> {
  const key = String(entry.storageKey);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const finalKey = confirmedKeyFor(files, key, sha256);
  const settled = await settleUpload(files, slug, entry.id, {
    fields: { fileStatus: "ready", sha256, storageKey: finalKey },
    copy: { key: finalKey, bytes, mimeType: String(entry.mimeType) },
    row: uploadRowWriter(caller, slug, entry.id, { outcome: "ready" }),
  });
  if (settled !== null) return answeredAsSettled(slug, settled);
  await files.delete(key);
  return confirmed(entry);
}
