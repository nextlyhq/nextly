/**
 * A notification's files, as the email queue takes them.
 *
 * A file answer names a private file of the plugin's visitors' files
 * (`form-files`), or, in a submission from before those were private, a
 * media item. The notification model and the `form-builder.beforeEmail`
 * filter name both alike, as `{ mediaId }`: the filter's shape is a promise
 * to site code. Each is told apart here, as the email is queued, by the
 * upload records (`form-uploads`), read in the queueing transaction: an id
 * recorded as a private file is attached as one (`{ file: { collection, id
 * } }`), so the email service reads its bytes from private storage when it
 * sends; any other id stays a media item, as a filter may name one of the
 * site's own.
 *
 * @module handlers/notification-files
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";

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
  uploadsSlug: string;
  filesSlug: string;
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
 * A resolver reading the upload records in `tx`, the transaction the emails
 * are queued in, so a file uploaded and claimed in it is seen.
 */
export function privateFileAttachments(
  deps: NotificationFilesDeps,
  tx: ReadTransaction
): AttachmentResolver {
  return async files => {
    const ids = [...new Set(files.map(file => file.mediaId))];
    if (ids.length === 0) return [];
    const { data } = await deps.own.listEntriesInTransaction(
      tx,
      deps.uploadsSlug,
      {
        where: { file: { in: ids } },
        pagination: { limit: ids.length },
        depth: 0,
      },
      { lock: "none" }
    );
    const privateIds = new Set(
      (data as Array<{ file?: unknown }>).map(row => String(row.file))
    );
    return files.map(file => {
      const named =
        file.filename !== undefined ? { filename: file.filename } : {};
      return privateIds.has(file.mediaId)
        ? { file: { collection: deps.filesSlug, id: file.mediaId }, ...named }
        : { mediaId: file.mediaId, ...named };
    });
  };
}
