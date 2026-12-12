/**
 * Attachment Resolver
 *
 * Converts caller-facing `EmailAttachmentInput[]` into `ResolvedAttachment[]`
 * (bytes in memory, ready to forward to a provider adapter).
 *
 * Validation runs in order, fails fast — failures throw `NextlyError`:
 * 1. Count ≤ `limits.maxCount` (else `VALIDATION_ERROR` w/
 *    `errors[0].code = EMAIL_ATTACHMENT_COUNT_EXCEEDED`)
 * 2. Each `mediaId` resolves to a record, and each private file
 *    (`{ file: { collection, id } }`) to a ready file the send may attach
 *    (else `VALIDATION_ERROR` w/
 *    `errors[0].code = EMAIL_ATTACHMENT_MEDIA_NOT_FOUND`, or
 *    `EMAIL_ATTACHMENT_NOT_ALLOWED` for a collection the send may not
 *    attach from)
 * 3. Each file reads cleanly from storage (else `INTERNAL_ERROR` w/
 *    `logContext.emailAttachmentCode = EMAIL_ATTACHMENT_STORAGE_READ_FAILED`)
 * 4. Total bytes ≤ `limits.maxTotalBytes` (else `VALIDATION_ERROR` w/
 *    `errors[0].code = EMAIL_ATTACHMENT_SIZE_EXCEEDED`)
 *
 * Injected `findMedia` and `readBytes` keep the resolver agnostic of
 * the concrete `MediaService` / `IStorageAdapter` shapes — easy to mock
 * in tests and easy to swap if either dependency is refactored.
 *
 * @module domains/email/services/attachment-resolver
 */

import { NextlyError } from "../../../errors";
import { EmailErrorCode } from "../errors";
import {
  isFileAttachment,
  type EmailAttachmentInput,
  type EmailFileAttachmentInput,
  type EmailSendAttachmentInput,
  type ResolvedAttachment,
} from "../types";

import type { AttachmentLimits } from "./attachment-limits";

/**
 * Minimal media record needed to resolve an attachment. Subset of
 * `MediaFile` so the resolver doesn't need the full type surface.
 */
export interface AttachmentMediaRecord {
  /** Storage path/key — what `readBytes` expects. */
  filename: string;
  /** User-facing filename; used when the input doesn't override. */
  originalFilename: string;
  /** MIME type forwarded to the provider. */
  mimeType: string;
}

export interface ResolveAttachmentsDeps {
  limits: AttachmentLimits;
  /**
   * Look up a media record by ID. Returns `null` for not-found (the resolver
   * surfaces that as `NextlyError.validation` with
   * `errors[0].code = EMAIL_ATTACHMENT_MEDIA_NOT_FOUND`).
   */
  findMedia: (mediaId: string) => Promise<AttachmentMediaRecord | null>;
  /**
   * Read raw bytes from storage. Should throw on any failure — the resolver
   * wraps into `NextlyError.internal` with
   * `logContext.emailAttachmentCode = EMAIL_ATTACHMENT_STORAGE_READ_FAILED`.
   */
  readBytes: (storagePath: string) => Promise<Buffer>;
  /**
   * @experimental Read a collection's ready private file with its bytes, or
   * `null` when there is none. Absent, a private file attachment is refused
   * as not found.
   */
  readFile?: (file: {
    collection: string;
    id: string;
  }) => Promise<AttachmentFileContent | null>;
  /**
   * @experimental The collections a private file may be attached from, or
   * `undefined` for any: a plugin's send names only its own.
   */
  fileCollections?: ReadonlySet<string>;
}

/** A private file, read to be attached. */
export interface AttachmentFileContent {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
}

/** The refusal of an attachment naming a file that cannot be read. */
function notFound(logContext: Record<string, unknown>): NextlyError {
  return NextlyError.validation({
    errors: [
      {
        path: "attachments",
        code: EmailErrorCode.ATTACHMENT_MEDIA_NOT_FOUND,
        message: "Attachment file not found.",
      },
    ],
    logContext: {
      emailAttachmentCode: EmailErrorCode.ATTACHMENT_MEDIA_NOT_FOUND,
      ...logContext,
    },
  });
}

/**
 * Refuse private file attachments from a collection the send may not attach
 * from, before any file is read: a plugin names only its own collections.
 */
export function assertAttachableFiles(
  inputs: readonly EmailSendAttachmentInput[] | undefined,
  fileCollections: ReadonlySet<string> | undefined
): void {
  if (fileCollections === undefined) return;
  for (const input of inputs ?? []) {
    if (!isFileAttachment(input)) continue;
    if (fileCollections.has(input.file.collection)) continue;
    throw NextlyError.validation({
      errors: [
        {
          path: "attachments",
          code: EmailErrorCode.ATTACHMENT_NOT_ALLOWED,
          message: "This file cannot be attached.",
        },
      ],
      logContext: {
        emailAttachmentCode: EmailErrorCode.ATTACHMENT_NOT_ALLOWED,
        collection: input.file.collection,
      },
    });
  }
}

/**
 * A private file attachment, read: its name and type from its entry, its
 * bytes from its collection's storage. A storage failure is the opaque
 * read failure a media file's is.
 */
async function resolveFile(
  input: EmailFileAttachmentInput,
  deps: ResolveAttachmentsDeps
): Promise<ResolvedAttachment> {
  const where = { collection: input.file.collection, fileId: input.file.id };
  if (deps.readFile === undefined) throw notFound(where);
  let file: AttachmentFileContent | null;
  try {
    file = await deps.readFile(input.file);
  } catch (err) {
    // Over the email's size limit: the author can act on that, as for a
    // media file. Any other refusal reads as a file that is not there.
    if (NextlyError.is(err) && err.code === "VALIDATION_ERROR") throw err;
    if (NextlyError.is(err) && err.statusCode < 500) throw notFound(where);
    throw NextlyError.internal({
      cause: err instanceof Error ? err : undefined,
      logContext: {
        emailAttachmentCode: EmailErrorCode.ATTACHMENT_STORAGE_READ_FAILED,
        ...where,
      },
    });
  }
  if (file === null) throw notFound(where);
  return {
    filename: input.filename ?? file.filename,
    mimeType: file.mimeType,
    content: Buffer.from(
      file.bytes.buffer,
      file.bytes.byteOffset,
      file.bytes.byteLength
    ),
  };
}

/** A media library attachment, read: its record, then its stored bytes. */
async function resolveMedia(
  input: EmailAttachmentInput,
  deps: ResolveAttachmentsDeps
): Promise<ResolvedAttachment> {
  const media = await deps.findMedia(input.mediaId);
  if (!media) throw notFound({ mediaId: input.mediaId });

  let content: Buffer;
  try {
    content = await deps.readBytes(media.filename);
  } catch (err) {
    // Pass through only the precise validation error a URL-backed fetch raises
    // when the object is over the limit (size-exceeded). Everything else —
    // including SSRF/timeout errors, whose messages (e.g. "Resolved to
    // non-public IP") must not reach the caller, and a missing-file relative
    // URL — is wrapped as an opaque storage-read failure.
    if (NextlyError.is(err) && err.code === "VALIDATION_ERROR") throw err;
    throw NextlyError.internal({
      cause: err instanceof Error ? err : undefined,
      logContext: {
        emailAttachmentCode: EmailErrorCode.ATTACHMENT_STORAGE_READ_FAILED,
        mediaId: input.mediaId,
        ...(err instanceof Error ? {} : { causeValue: String(err) }),
      },
    });
  }

  return {
    filename: input.filename ?? media.originalFilename,
    mimeType: media.mimeType,
    content,
  };
}

export async function resolveAttachments(
  inputs: readonly EmailSendAttachmentInput[],
  deps: ResolveAttachmentsDeps
): Promise<ResolvedAttachment[]> {
  if (inputs.length > deps.limits.maxCount) {
    throw NextlyError.validation({
      errors: [
        {
          path: "attachments",
          code: EmailErrorCode.ATTACHMENT_COUNT_EXCEEDED,
          message: "Too many attachments.",
        },
      ],
      logContext: {
        emailAttachmentCode: EmailErrorCode.ATTACHMENT_COUNT_EXCEEDED,
        given: inputs.length,
        max: deps.limits.maxCount,
      },
    });
  }

  assertAttachableFiles(inputs, deps.fileCollections);

  const resolved: ResolvedAttachment[] = [];
  for (const input of inputs) {
    resolved.push(
      isFileAttachment(input)
        ? await resolveFile(input, deps)
        : await resolveMedia(input, deps)
    );
  }

  const totalBytes = resolved.reduce((sum, a) => sum + a.content.length, 0);
  if (totalBytes > deps.limits.maxTotalBytes) {
    throw NextlyError.validation({
      errors: [
        {
          path: "attachments",
          code: EmailErrorCode.ATTACHMENT_SIZE_EXCEEDED,
          message: "Total attachment size exceeds the limit.",
        },
      ],
      logContext: {
        emailAttachmentCode: EmailErrorCode.ATTACHMENT_SIZE_EXCEEDED,
        totalBytes,
        max: deps.limits.maxTotalBytes,
      },
    });
  }

  return resolved;
}
