/**
 * A notification's files, as the email queue takes them.
 *
 * A file answer names a private file of the plugin's visitors' files
 * (`form-files`), or, in a submission from before those were private, a
 * media item. The notification model and the `form-builder.beforeEmail`
 * filter name both alike, as `{ mediaId }`: the filter's shape is a promise
 * to site code. Each is told apart here, as the email is queued, by the
 * visitors' files themselves, read in the queueing transaction: an id that is
 * one of them is attached as a private file (`{ file: { collection, id } }`),
 * so the email service reads its bytes from private storage when it sends;
 * any other id stays a media item, as a filter may name one of the site's
 * own. The files are read rather than the upload records, since one file may
 * have several records (a trusted write shares it between submissions), and
 * each file has one entry.
 *
 * Which files a submission's emails may name at all is decided first, by the
 * upload records (`filesSentWith`), before the filter sees the emails: those
 * uploaded with that submission, in a file field its form has now. What the
 * site's own filter adds is the site's to choose.
 *
 * @module handlers/notification-files
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";

import { fileIdsOf } from "../utils/upload-rules";

import { everyPage } from "./send-views";
import { fileFieldNamesOf } from "./upload-claims";

/** The attachments a queued template email takes. */
export type QueuedAttachments = NonNullable<
  NonNullable<
    Parameters<PluginContext["services"]["email"]["queueWithTemplate"]>[3]
  >["attachments"]
>;

/** A file as the notification model and the filter name it. */
export interface NamedFile {
  mediaId: string;
  filename?: string;
}

/** Turns the files a notification names into what the queue takes. */
export type AttachmentResolver = (
  files: readonly NamedFile[]
) => Promise<QueuedAttachments>;

/** The transaction an in-transaction read of the plugin's records takes. */
type ReadTransaction = Parameters<
  PluginContext["services"]["ownCollections"]["listEntriesInTransaction"]
>[0];

/** What telling the files apart reads with. */
export interface NotificationFilesDeps {
  own: PluginContext["services"]["ownCollections"];
  filesSlug: string;
  uploadsSlug: string;
}

/** A submission's files by file field, as its emails may attach them. */
export type SentFiles = Readonly<Record<string, readonly string[]>>;

/** The submission whose files are asked for, with its form as it is now. */
export interface FilesAskedFor {
  submissionId: string;
  formId: string;
  /** The form's fields now. */
  fields: unknown;
  answers: Readonly<Record<string, unknown>>;
  /**
   * Whether the site's own code is storing answers of its own at this
   * moment, no visitor's: an item of the site's library they name goes along.
   */
  storedBySite?: boolean;
}

/**
 * How long after its file an upload's record is written at most: the upload
 * route writes both, one after the other. A record made later was not made by
 * the upload: a submission was recorded beside the one that holds the file.
 */
const RECORDED_WITH_FILE_MS = 60_000;

/** An upload's record, as an email's files are judged by it. */
interface UploadRecord {
  file?: unknown;
  media?: unknown;
  form?: unknown;
  field?: unknown;
  submission?: unknown;
  releasedAt?: unknown;
  createdAt?: unknown;
}

/** When a row was made, in milliseconds; not a number where it does not say. */
function madeAt(row: { createdAt?: unknown }): number {
  const at = row.createdAt;
  return at instanceof Date || typeof at === "string" || typeof at === "number"
    ? new Date(at).getTime()
    : Number.NaN;
}

/**
 * Whether `own`, the submission's record of a file, is the one its upload
 * made: every other record of the file is later, and it was made with the
 * file itself (`fileMadeAt`, for a private one).
 */
function madeByUpload(
  own: UploadRecord,
  records: readonly UploadRecord[],
  fileMadeAt: number | undefined
): boolean {
  const at = madeAt(own);
  return (
    records.every(record => record === own || madeAt(record) > at) &&
    (fileMadeAt === undefined || at <= fileMadeAt + RECORDED_WITH_FILE_MS)
  );
}

/**
 * The files a submission's emails may attach, by field: each its answers name
 * in a file field its form has now, where a live record joins that file, that
 * submission, that form and that field, and the upload made the record. Read
 * in `tx`, with the submission's own claims made.
 */
export async function filesSentWith(
  deps: NotificationFilesDeps,
  tx: ReadTransaction,
  asked: FilesAskedFor
): Promise<SentFiles> {
  const named = fileFieldNamesOf(asked.fields).map(
    field => [field, fileIdsOf(asked.answers[field])] as const
  );
  const ids = [...new Set(named.flatMap(([, files]) => files))];
  if (ids.length === 0) return {};
  const records = (await everyPage((page, limit) =>
    deps.own.listEntriesInTransaction(
      tx,
      deps.uploadsSlug,
      {
        where: { or: [{ file: { in: ids } }, { media: { in: ids } }] },
        sort: { field: "id", direction: "asc" },
        pagination: { limit, page },
        depth: 0,
      },
      { lock: "none" }
    )
  )) as UploadRecord[];
  const madeAtOf = await privateFilesAmong(deps, tx, ids);

  const goesWithIt = (field: string, id: string): boolean => {
    const ofFile = records.filter(({ file, media }) =>
      [file, media].includes(id)
    );
    const own = ofFile.find(
      record =>
        !record.releasedAt &&
        record.submission === asked.submissionId &&
        record.form === asked.formId &&
        record.field === field
    );
    if (own) return madeByUpload(own, ofFile, madeAtOf.get(id));
    return (
      asked.storedBySite === true && ofFile.length === 0 && !madeAtOf.has(id)
    );
  };
  return Object.fromEntries(
    named.map(([field, files]) => [
      field,
      files.filter(id => goesWithIt(field, id)),
    ])
  );
}

/** Those of `ids` that are visitors' private files, and when each was made. */
async function privateFilesAmong(
  deps: NotificationFilesDeps,
  tx: ReadTransaction,
  ids: readonly string[]
): Promise<Map<string, number>> {
  const { data } = await deps.own.listEntriesInTransaction(
    tx,
    deps.filesSlug,
    {
      where: { id: { in: [...ids] } },
      pagination: { limit: ids.length },
      depth: 0,
    },
    { lock: "none" }
  );
  return new Map(
    (data as Array<{ id?: unknown; createdAt?: unknown }>).map(row => [
      String(row.id),
      madeAt(row),
    ])
  );
}

/** Each file as a media item, as before visitors' files were private. */
export const asMediaAttachments: AttachmentResolver = files =>
  Promise.resolve(
    files.map(file => ({
      mediaId: file.mediaId,
      ...(file.filename !== undefined ? { filename: file.filename } : {}),
    }))
  );

/**
 * A resolver reading the visitors' files in `tx`, the transaction the emails
 * are queued in.
 */
export function privateFileAttachments(
  deps: NotificationFilesDeps,
  tx: ReadTransaction
): AttachmentResolver {
  return async files => {
    const ids = [...new Set(files.map(file => file.mediaId))];
    if (ids.length === 0) return [];
    const privateIds = await privateFilesAmong(deps, tx, ids);
    return files.map(file => {
      const named =
        file.filename !== undefined ? { filename: file.filename } : {};
      return privateIds.has(file.mediaId)
        ? { file: { collection: deps.filesSlug, id: file.mediaId }, ...named }
        : { mediaId: file.mediaId, ...named };
    });
  };
}
