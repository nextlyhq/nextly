/**
 * A visitor's file for one file field of a form, judged and kept the one way
 * every door a file comes through judges and keeps it: the plugin's upload
 * route (`POST /api/forms/:slug/upload`, a script sending each file before
 * the form) and a plain form post through the page builder (the form
 * provider, the files arriving with the answers).
 *
 * A file is refused unless uploads are on for this install, it is not empty,
 * it is no larger than the field takes (`maxFileSize`, never above the
 * plugin's `uploads.maxFileSize`), and its name and claimed type match what
 * the field takes (`accept`, or the plugin's `uploads.allowedMimeTypes`).
 * It is then kept as a private file (`form-files`, through `ctx.files`),
 * never in the media library: Nextly judges it by the collection's types and
 * by what its bytes are. Its type is checked against the field again on what
 * was kept, and the upload is recorded (`form-uploads`) for its form and
 * field, so a submission may claim it (`upload-claims`). A file refused
 * after it was stored is deleted.
 *
 * Where the site cannot keep a private file (`visitor-file-store`), every
 * file is refused with `503` before anything is written.
 *
 * Every upload is counted against the visitor's limit for the form, in the
 * window submissions are, at {@link UPLOADS_PER_SUBMISSION} times their
 * number: a form may have several file fields, each taking several files.
 *
 * A plain form post's files are kept here before its submission is stored
 * (`keepSentFiles`), so the submission names them as a script's uploads: a
 * field takes one file, or up to {@link FILES_PER_FIELD} where it takes
 * several, and the first file refused refuses the post, taking back every
 * file kept for it so far.
 *
 * @module handlers/visitor-upload
 */
import {
  NextlyError,
  trustedClientIp,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";
import type { FormPost } from "@nextlyhq/plugin-sdk/blocks";

import { FORM_UPLOADS_SLUG } from "../collections/uploads";
import type { ResolvedFormBuilderConfig } from "../types";
import {
  acceptPatternsOf,
  fileMatchesAccept,
  safeUploadName,
  tooLargeMessage,
  uploadLimitOf,
} from "../utils/upload-rules";
import type { VisitorWords } from "../utils/visitor-words";

import { countAgainstLimit } from "./spam-detection";
import {
  fileStoreProblem,
  fileStoreRefusal,
  fileStoreWarning,
  formFilesSlug,
  noteStoreOutcome,
} from "./visitor-file-store";

/** How many uploads a visitor may make per submission the limit allows. */
const UPLOADS_PER_SUBMISSION = 5;

/**
 * How many files a file field that takes several takes in one plain form
 * post: the page builder caps the post's size by it.
 */
export const FILES_PER_FIELD: number = UPLOADS_PER_SUBMISSION;

/** What a visitor is told about a file of a type the field does not take. */
const TYPE_REFUSED = "This type of file is not accepted here.";

/** What storing a visitor's file needs of the plugin's context. */
export type VisitorUploadContext = Pick<
  PluginContext,
  "services" | "self" | "logger" | "files"
>;

/** A file field of a form, as the form stores it. */
export interface FileField {
  type: "file";
  name: string;
  accept?: unknown;
  maxFileSize?: unknown;
  multiple?: unknown;
}

/** Why a file was refused, as the upload route reports it. */
export interface UploadRefusal {
  readonly ok: false;
  readonly code: "SIZE_EXCEEDED" | "INVALID_TYPE" | "INVALID" | "MISSING_FIELD";
  readonly message: string;
}

/** A file kept as a private file and recorded by the plugin. */
export interface StoredUpload {
  readonly ok: true;
  /** The private file's id, as a file answer names it. */
  readonly fileId: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly size: number;
}

/** Whether this install lets visitors upload files at all. */
export function uploadsEnabled(config: ResolvedFormBuilderConfig): boolean {
  return config.features.fileUploads !== false && config.fields.file !== false;
}

/** The form's file fields, as it stores them. */
export function fileFieldsOf(fields: unknown): FileField[] {
  const stored = Array.isArray(fields) ? (fields as unknown[]) : [];
  return stored.filter(
    (field): field is FileField =>
      typeof field === "object" &&
      field !== null &&
      (field as { type?: unknown }).type === "file" &&
      typeof (field as { name?: unknown }).name === "string"
  );
}

/**
 * Count one upload against the visitor's limit for the form, refusing one
 * over it. A visitor whose address cannot be trusted is not limited, as
 * their submissions are not: one shared window for every such visitor would
 * let the first bot lock out everyone behind an untrusted proxy.
 */
export async function holdUploadRate(
  req: Request,
  formId: string,
  config: ResolvedFormBuilderConfig
): Promise<void> {
  const limit = config.spamProtection.rateLimit;
  const ip = trustedClientIp(req);
  if (!limit || !ip) return;
  const result = await countAgainstLimit(
    `form-upload:${formId}:${ip}`,
    limit.maxSubmissions * UPLOADS_PER_SUBMISSION,
    limit.windowMs
  );
  if (result.allowed) return;
  throw NextlyError.rateLimited({
    retryAfterSeconds: Math.max(
      1,
      Math.ceil((result.resetAt.getTime() - Date.now()) / 1000)
    ),
    logContext: { formId, reason: "form-upload-rate" },
  });
}

/** The plugin's files, which every install that takes files has. */
function filesOf(
  ctx: VisitorUploadContext
): NonNullable<VisitorUploadContext["files"]> {
  if (!ctx.files) throw fileStoreRefusal({ kind: "not-private" });
  return ctx.files;
}

/** Delete a stored private file; one already gone is fine. */
async function deleteFile(
  ctx: VisitorUploadContext,
  fileId: string
): Promise<void> {
  try {
    await filesOf(ctx).delete(formFilesSlug(ctx), fileId);
  } catch (error) {
    if (!NextlyError.isNotFound(error)) throw error;
  }
}

/** The upload records' collection, under this site's name. */
function uploadsSlug(ctx: VisitorUploadContext): string {
  return ctx.self.collections[FORM_UPLOADS_SLUG] ?? FORM_UPLOADS_SLUG;
}

/**
 * Take back the uploads among `fileIds` no submission claimed: each file,
 * then its record, as the nightly pass frees one. For a plain form post
 * whose submission was refused, or turned away by the submission limit
 * while answered as sent, after its files were kept, so they are not left
 * for the day-old sweep. An upload a submission claimed is that
 * submission's and stays. A file that cannot be deleted now keeps its
 * record, unclaimed, so the nightly pass finds it and tries again.
 */
export async function discardUploads(
  ctx: VisitorUploadContext,
  fileIds: readonly string[]
): Promise<void> {
  if (fileIds.length === 0) return;
  const slug = uploadsSlug(ctx);
  const records = await ctx.services.ownCollections.listEntries(slug, {
    where: { file: { in: [...fileIds] }, submission: { exists: false } },
    pagination: { limit: fileIds.length },
  });
  for (const record of (records.data ?? []) as {
    id?: unknown;
    file?: unknown;
  }[]) {
    try {
      await deleteFile(ctx, String(record.file));
    } catch {
      continue;
    }
    await ctx.services.collections.deleteEntry(slug, String(record.id), {
      as: "system",
    });
  }
}

/**
 * Keep `bytes` as a private file of the form's field, or refuse it: with
 * `503` where the site cannot keep one, before anything is written, and
 * where storing fails for any reason but the file itself, its reason logged
 * and remembered for the admin. Nextly refusing the file (its bytes not the
 * type it claims, a type the collection does not take) is a validation
 * error, passed on as it is.
 */
async function keepPrivately(
  ctx: VisitorUploadContext,
  upload: { formId: string; field: FileField; file: File },
  bytes: Uint8Array
) {
  const problem = fileStoreProblem(ctx);
  if (problem !== undefined) {
    // Logged here, as a plain form post turns the refusal into its own
    // answer and the reason would otherwise reach no log.
    ctx.logger.error(fileStoreWarning(problem));
    throw fileStoreRefusal(problem);
  }
  try {
    const stored = await filesOf(ctx).store(formFilesSlug(ctx), {
      bytes,
      filename: safeUploadName(upload.file.name),
      ...(upload.file.type ? { mimeType: upload.file.type } : {}),
      data: { form: upload.formId, field: upload.field.name },
    });
    noteStoreOutcome(true);
    return stored;
  } catch (error) {
    if (NextlyError.isValidation(error)) throw error;
    noteStoreOutcome(false);
    ctx.logger.error("[form-builder] A visitor's file could not be stored.", {
      formId: upload.formId,
      error: error instanceof Error ? error.message : String(error),
    });
    throw fileStoreRefusal({ kind: "store-failed" }, error);
  }
}

/**
 * Judge, store and record one visitor's file for `field` of the form
 * `formId`. Refused files are never kept: one stored that the field then
 * refuses, or whose record cannot be written, is deleted. A file larger than
 * the field takes is refused in `words`, the page's (English where none).
 */
export async function storeVisitorFile(
  ctx: VisitorUploadContext,
  config: ResolvedFormBuilderConfig,
  upload: {
    formId: string;
    field: FileField;
    file: File;
    words?: Pick<VisitorWords, "fileTooLarge">;
  }
): Promise<StoredUpload | UploadRefusal> {
  const { formId, field, file } = upload;
  if (file.size === 0) {
    return { ok: false, code: "INVALID", message: "This file is empty." };
  }
  const limit = uploadLimitOf(field, config.uploads);
  if (file.size > limit) {
    return {
      ok: false,
      code: "SIZE_EXCEEDED",
      message: tooLargeMessage(limit, upload.words),
    };
  }
  const patterns = acceptPatternsOf(field, config.uploads);
  if (!fileMatchesAccept({ name: file.name, type: file.type }, patterns)) {
    return { ok: false, code: "INVALID_TYPE", message: TYPE_REFUSED };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const stored = await keepPrivately(ctx, upload, bytes);
  const kept = { name: stored.filename, type: stored.mimeType };
  if (!fileMatchesAccept(kept, patterns)) {
    await deleteFile(ctx, stored.id);
    return { ok: false, code: "INVALID_TYPE", message: TYPE_REFUSED };
  }
  try {
    // The plugin's own record of the file, written as the system: the
    // visitor uploading it may write nothing themselves, and the file was
    // already judged against the field above.
    await ctx.services.collections.createEntry(
      uploadsSlug(ctx),
      {
        file: stored.id,
        form: formId,
        field: field.name,
        submission: null,
      },
      { as: "system" }
    );
  } catch (error) {
    // The record could not be written, so no upload record tracks the file
    // and no cleanup pass will find it: it is deleted now, and where that
    // fails too, a warning names it, so it can be deleted by hand.
    await deleteFile(ctx, stored.id).catch(() => {
      ctx.logger.warn(
        "[form-builder] A visitor's file was stored but could not be recorded, and could not be deleted. Delete it from the form files collection.",
        { fileId: stored.id }
      );
    });
    throw error;
  }
  return {
    ok: true,
    fileId: stored.id,
    filename: stored.filename,
    mimeType: stored.mimeType,
    size: stored.size,
  };
}

/** One refused file, by the field it was sent for. */
interface FileIssue {
  readonly field: string;
  readonly message: string;
}

/** What became of a post's files. */
export type SentFiles =
  | {
      readonly kind: "kept";
      /** Each file field's answer: its file id, or ids where it takes several. */
      readonly answers: Record<string, string | string[]>;
      /** Every file kept, to take back if the submission is refused. */
      readonly fileIds: readonly string[];
    }
  | { readonly kind: "invalid"; readonly issues: readonly FileIssue[] }
  | { readonly kind: "failed" };

/** What keeping a post's files needs. */
export interface SentFilesInput {
  readonly ctx: VisitorUploadContext;
  readonly config: ResolvedFormBuilderConfig;
  readonly formId: string;
  /** The form's fields, as it stores them. */
  readonly fields: unknown;
  readonly files: FormPost["files"];
  /** The visitor's request, for their upload limit. */
  readonly request: Request;
  /** The page's words, which a file too large is refused in. */
  readonly words?: Pick<VisitorWords, "fileTooLarge">;
}

/** Why a field's files were refused before any was kept, or `undefined`. */
function countIssue(
  field: { name: string; multiple?: unknown },
  sent: number
): FileIssue | undefined {
  const most = field.multiple === true ? FILES_PER_FIELD : 1;
  if (sent <= most) return undefined;
  return {
    field: field.name,
    message:
      most === 1 ? "Choose one file." : `Choose no more than ${most} files.`,
  };
}

/** A post refused for its files, its answers untouched. */
type FilesRefused = Exclude<SentFiles, { kind: "kept" }>;

/**
 * Why a post's files are refused before any is kept: uploads switched off
 * for this install, or more files than a field takes. `undefined` where
 * they may be judged one by one.
 */
function refusedBeforeKeeping(
  fields: readonly FileField[],
  files: NonNullable<FormPost["files"]>,
  config: ResolvedFormBuilderConfig
): FilesRefused | undefined {
  if (!uploadsEnabled(config)) {
    return {
      kind: "invalid",
      issues: fields.map(field => ({
        field: field.name,
        message: "This form takes no files.",
      })),
    };
  }
  const tooMany = fields.flatMap(field => {
    const issue = countIssue(field, files.get(field.name)?.length ?? 0);
    return issue === undefined ? [] : [issue];
  });
  return tooMany.length > 0 ? { kind: "invalid", issues: tooMany } : undefined;
}

/**
 * Keep one field's files, each id added to `kept` as it is stored: their
 * ids, or why the field's file was refused. Nextly refusing a
 * file itself (its contents not the type it claims, a blocked type) is a
 * refused answer; anything else thrown, such as the visitor's upload limit,
 * is left to fail the post.
 */
async function keepFieldFiles(
  input: SentFilesInput,
  field: FileField,
  kept: string[]
): Promise<string[] | FilesRefused> {
  const { ctx, config, formId, request, words } = input;
  const ids: string[] = [];
  for (const file of input.files?.get(field.name) ?? []) {
    await holdUploadRate(request, formId, config);
    let stored: StoredUpload | UploadRefusal;
    try {
      stored = await storeVisitorFile(ctx, config, {
        formId,
        field,
        file,
        ...(words === undefined ? {} : { words }),
      });
    } catch (error) {
      if (!NextlyError.isValidation(error)) throw error;
      stored = {
        ok: false,
        code: "INVALID_TYPE",
        message: "This file was not accepted.",
      };
    }
    if (!stored.ok) {
      return {
        kind: "invalid",
        issues: [{ field: field.name, message: stored.message }],
      };
    }
    kept.push(stored.fileId);
    ids.push(stored.fileId);
  }
  return ids;
}

/**
 * Keep a post's files for the form's file fields, or say why they were
 * refused, having taken back any already kept: at once, or, where that
 * fails, by the nightly pass a day later, as an upload no submission claimed.
 */
export async function keepSentFiles(input: SentFilesInput): Promise<SentFiles> {
  const { files } = input;
  const fields = fileFieldsOf(input.fields).filter(
    field => (files?.get(field.name)?.length ?? 0) > 0
  );
  if (files === undefined || fields.length === 0) {
    return { kind: "kept", answers: {}, fileIds: [] };
  }
  // Every count checked before a file is kept, so none is kept for a post
  // that is refused for sending too many.
  const refused = refusedBeforeKeeping(fields, files, input.config);
  if (refused !== undefined) return refused;

  const kept: string[] = [];
  const answers: Record<string, string | string[]> = {};
  let outcome: string[] | FilesRefused = [];
  try {
    for (const field of fields) {
      outcome = await keepFieldFiles(input, field, kept);
      if (!Array.isArray(outcome)) break;
      answers[field.name] =
        field.multiple === true ? outcome : (outcome[0] ?? "");
    }
  } catch {
    outcome = { kind: "failed" };
  }
  if (Array.isArray(outcome)) return { kind: "kept", answers, fileIds: kept };
  await discardUploads(input.ctx, kept).catch(() => undefined);
  return outcome;
}
