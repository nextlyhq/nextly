/**
 * `nextly media upload` and `nextly media delete`: the media library written as the person the
 * run acts as, through the Direct API's media calls, which check each write as REST's media routes
 * do (`create-media` to upload, `delete-media` to delete).
 *
 * - `upload` reads a file on the person's machine, so it runs only on the local door: the site's
 *   door carries its input as JSON, with no way yet to carry a file's bytes. It stores the file
 *   with its folder, alt text, caption and tags in one write, under the upload's one permission.
 *   An upload is work nobody else sees until it is used, so it is a `draft`.
 * - `delete` removes the item and its files for good: there is no media trash yet, so it is
 *   `critical`. Once a media trash exists, a delete into it is a `change`.
 *
 * @module operations/core/media/write
 * @experimental
 */
import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { basename, resolve } from "node:path";

import { z } from "zod";

import type { InternalDeleteMediaArgs } from "../../../direct-api/namespaces/media";
import type { MediaFile } from "../../../domains/media/types";
import { NextlyError } from "../../../errors/nextly-error";
import { defineOperation, type OperationPlanUnit } from "../../definition";

import {
  MEDIA_ADMIN_PATH,
  MEDIA_ID,
  MEDIA_ITEM,
  mediaItemById,
  mediaItemOf,
  mediaOf,
  printable,
} from "./item";

/** What a plan counts, as one and as several. */
const MEDIA_UNIT: OperationPlanUnit = {
  one: "media item",
  other: "media items",
};

const UPLOAD_INPUT = z
  .object({
    /** The file on this machine, absolute or from the folder the command runs in. */
    file: z.string().min(1).max(4096),
    /** The folder to put it in, by its ID; left out, it goes in no folder. */
    folder: z.string().min(1).max(200).optional(),
    alt: z.string().max(1000).optional(),
    caption: z.string().max(5000).optional(),
    /** Tags, separated by commas: `menu, spring`. */
    tags: z.string().max(1000).optional(),
    /**
     * The file's type, where its name does not tell it: `text/csv` for a format the site allows
     * beyond the default ones. Claimed as a browser claims it, and checked by the site as every
     * upload's type is.
     */
    mimeType: z
      .string()
      .regex(/^[\w.+-]+\/[\w.+-]+$/, "is not a type such as text/csv")
      .max(200)
      .optional(),
  })
  .strict();

const UPLOAD_OUTPUT = MEDIA_ITEM.extend({
  /** Where the admin shows the media library, which lists the new item first. */
  adminPath: z.string(),
});

const DELETE_INPUT = z.object({ id: MEDIA_ID }).strict();

const DELETE_OUTPUT = z.object({
  id: z.string(),
  /** Its file's name, or null where the person may delete media but not read it. */
  originalFilename: z.string().nullable(),
});

/** The most bytes one read of a file can hold: what Node reads into one buffer, 2 GiB less one. */
const MOST_READABLE = 2 ** 31 - 1;

/**
 * The most bytes a file may hold to be uploaded: the site's own upload limit, read from the one
 * upload policy every upload door and the media service read it from, and never more than one
 * read can hold. Checked before any of the file is read, so a file too large is refused by name
 * rather than read whole and then refused. The policy is loaded here, by an upload alone: this
 * module loads with the command line, so it imports only what declaring its commands takes.
 */
async function mostBytes(): Promise<number> {
  const { resolveUploadPolicy } = await import(
    "../../../services/upload-validation/upload-policy"
  );
  return Math.min(resolveUploadPolicy().maxSize, MOST_READABLE);
}

/** The refusal of a file larger than `most`, its path printable: a file's name is anyone's text. */
function tooLarge(path: string, size: number, most: number): NextlyError {
  return NextlyError.invalidInput({
    message: `The file at ${printable(path)} is larger than this site accepts for an upload (${String(size)} bytes; at most ${String(most)}).`,
    logContext: { reason: "media-upload-file-too-large" },
  });
}

/**
 * The type `name` is uploaded as: the one given, or filled in from its name and first bytes, as
 * REST's upload does. Loaded by an upload alone, as the policy above.
 */
async function claimedType(
  name: string,
  given: string | undefined,
  data: Buffer
): Promise<string> {
  const { resolveClaimedMimeType } = await import(
    "../../../services/upload-validation/mime"
  );
  return resolveClaimedMimeType(name, given ?? "", data);
}

/** How much of the file's start the plan reads to claim its type: enough for any signature. */
const HEAD_BYTES = 4096;

/** The tags `tags` names, each trimmed, the empty ones dropped. */
function tagsOf(tags: string | undefined): string[] | undefined {
  if (tags === undefined) return undefined;
  return tags
    .split(",")
    .map(tag => tag.trim())
    .filter(tag => tag.length > 0);
}

/** The refusal of a path that names no file this machine can read, the path printable. */
function noFileAt(path: string): NextlyError {
  return NextlyError.invalidInput({
    message: `There is no file to upload at ${printable(path)}. Give the file's path, absolute or from the folder the command runs in.`,
    logContext: { reason: "media-upload-file-missing" },
  });
}

/**
 * Opens the file at `given` (from the folder the command runs in where it is not absolute) once,
 * and runs `use` on that one handle, so what is checked is what is read. Opened without blocking,
 * so a pipe or a device answers at once and is refused, never waited on; a link is followed to
 * the file it names, which the person can read anyway.
 * @throws NextlyError (`INVALID_INPUT`) where there is no regular file there, or it is too large.
 */
async function withLocalFile<T>(
  given: string,
  use: (file: {
    name: string;
    /** Reads it, refusing it once more than the site accepts has been read. */
    chunks: () => AsyncIterable<Buffer>;
  }) => Promise<T>
): Promise<T> {
  const path = resolve(given);
  const opened = await open(
    path,
    fsConstants.O_RDONLY | fsConstants.O_NONBLOCK
  ).catch(() => null);
  if (opened === null) throw noFileAt(path);
  // Held as its own constant, so the reader below keeps the narrowing to an open handle.
  const handle: FileHandle = opened;
  try {
    const found = await handle.stat();
    if (!found.isFile()) throw noFileAt(path);
    const most = await mostBytes();
    if (found.size > most) throw tooLarge(path, found.size, most);
    // Counted as read too: a file that reports no size (some virtual files do) is held to the
    // same limit by what it turns out to hold.
    async function* chunks(): AsyncIterable<Buffer> {
      let read = 0;
      for await (const chunk of handle.createReadStream({
        start: 0,
        autoClose: false,
      })) {
        const bytes = chunk as Buffer;
        read += bytes.length;
        if (read > most) throw tooLarge(path, read, most);
        yield bytes;
      }
    }
    return await use({ name: basename(path), chunks });
  } finally {
    await handle.close();
  }
}

/**
 * What a plan says of the file `chunks` reads, all of it from that one read: how many bytes, their
 * SHA-256, and the first of them for its type claim. Never the size the file system gives, which a
 * virtual file can get wrong, and never the whole file at once.
 */
async function readForPlan(
  chunks: AsyncIterable<Buffer>
): Promise<{ size: number; sha256: string; head: Buffer }> {
  const hash = createHash("sha256");
  let size = 0;
  let head: Buffer = Buffer.alloc(0);
  for await (const chunk of chunks) {
    hash.update(chunk);
    size += chunk.length;
    if (head.length < HEAD_BYTES) {
      head = Buffer.concat([head, chunk.subarray(0, HEAD_BYTES - head.length)]);
    }
  }
  return { size, sha256: hash.digest("hex"), head };
}

/** All of what `chunks` reads, in one buffer, for the upload. */
async function wholeFile(chunks: AsyncIterable<Buffer>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of chunks) parts.push(chunk);
  return Buffer.concat(parts);
}

/**
 * The plan's steps for an upload: the file, its folder, and the fields stored with it. The file's
 * name is printable, since the plan is shown on the terminal; the file is still read by its own.
 */
function uploadSteps(
  input: z.infer<typeof UPLOAD_INPUT>,
  file: { name: string; size: number; mimeType: string }
): string[] {
  const fields = [
    input.alt === undefined ? undefined : "alt text",
    input.caption === undefined ? undefined : "caption",
    input.tags === undefined ? undefined : "tags",
  ].filter(each => each !== undefined);
  const into =
    input.folder === undefined
      ? "into no folder"
      : `into folder ${input.folder}`;
  const withFields =
    fields.length === 0 ? "" : `, with its ${fields.join(", ")}`;
  return [
    `Upload ${printable(file.name)} (${String(file.size)} bytes, ${file.mimeType || "type not recognized"}) ${into}${withFields}.`,
  ];
}

const mediaUploadOperation = defineOperation({
  id: "media.upload",
  version: 1,
  command: ["media", "upload"],
  // The file is the word after the command: `nextly media upload ./photo.jpg`.
  positional: ["file"],
  aliases: [],
  summary: "Upload a file to the media library",
  description:
    "Uploads a file from this machine to the media library, as you: needs create-media. Takes the folder (an ID), alt text, caption and comma-separated tags, all stored with the file in one write. Answers the new item and where the admin shows it. Nobody else sees an upload until it is used, so it is a draft. Runs only on this machine: the file is read from its disk. Call media.list to find a folder's items.",
  input: UPLOAD_INPUT,
  output: UPLOAD_OUTPUT,
  level: "draft",
  // A stored upload sends the media event that webhooks subscribed to media receive.
  effects: {
    destroys: false,
    idempotent: false,
    outside: true,
    spendsAi: false,
  },
  doors: ["local"],
  permission: { kind: "permission", name: "create-media" },
  dryRun: true,
  long: false,
  examples: [
    {
      summary: "Upload a photo with its alt text",
      input: { file: "./photo.jpg", alt: "The terrace in spring" },
    },
    {
      summary: "Upload into a folder with a caption and tags",
      input: {
        file: "./menu.pdf",
        folder: "0193c2b4-7c1e-7a10-9d3f-2b8c4e6a1f20",
        caption: "Served from March",
        tags: "menu, spring",
      },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: async (_context, input) =>
    withLocalFile(input.file, async ({ name, chunks }) => {
      const { size, sha256, head } = await readForPlan(chunks());
      // The same filling-in REST's upload does; the media service then checks the type against
      // the file's own bytes, as it checks every upload's.
      const mimeType = await claimedType(name, input.mimeType, head);
      return {
        steps: uploadSteps(input, { name, size, mimeType }),
        triggers: [],
        // The file's content as read now, by its name and never its path on this machine, so a
        // run bound to this plan uploads the same bytes.
        target: {
          file: name,
          sha256,
          size,
          mimeType,
          folder: input.folder ?? null,
        },
        removesForGood: false,
        summary: {
          action: "Upload",
          count: 1,
          unit: MEDIA_UNIT,
          detail: printable(name),
        },
      };
    }),
  run: async (context, input) =>
    withLocalFile(input.file, async ({ name, chunks }) => {
      // Every write is planned first, so a run with no planned file is a fault of the run path,
      // and is refused rather than uploading what was never checked.
      const planned = context.plan?.target.sha256;
      if (typeof planned !== "string") {
        throw NextlyError.internal({
          logContext: { reason: "media-upload-without-planned-file" },
        });
      }
      const data = await wholeFile(chunks());
      // Read once here, and held to the plan the run went ahead on: a file changed since is not
      // the one that was planned, or approved. The refusal names it printable, as the plan does.
      if (createHash("sha256").update(data).digest("hex") !== planned) {
        throw NextlyError.conflict({
          reason: "state",
          message: `${printable(name)} changed since its upload was planned. Run the command again to plan the file as it is now.`,
        });
      }
      const tags = tagsOf(input.tags);
      const uploaded = await mediaOf(context).upload({
        file: {
          data,
          name,
          mimetype: await claimedType(name, input.mimeType, data),
          size: data.length,
        },
        ...(input.alt === undefined ? {} : { altText: input.alt }),
        ...(input.caption === undefined ? {} : { caption: input.caption }),
        ...(tags === undefined ? {} : { tags }),
        ...(input.folder === undefined ? {} : { folder: input.folder }),
      });
      return { ...mediaItemOf(uploaded), adminPath: MEDIA_ADMIN_PATH };
    }),
  text: item => [
    `Uploaded ${printable(item.originalFilename)} as ${item.id}.`,
    `See it in the admin's media library: ${item.adminPath}`,
  ],
});

/**
 * The item a delete names, read as the person, or null where they may delete media but not read
 * it: deleting asks only `delete-media`, as REST's delete does, so a refused read never stops a
 * delete. Any other answer (no such item among them) is kept.
 */
async function readableItem(
  context: Parameters<typeof mediaItemById>[0],
  id: string
): Promise<MediaFile | null> {
  try {
    return await mediaItemById(context, id);
  } catch (error) {
    if (error instanceof NextlyError && error.code === "FORBIDDEN") return null;
    throw error;
  }
}

const mediaDeleteOperation = defineOperation({
  id: "media.delete",
  version: 1,
  command: ["media", "delete"],
  // The item's ID is the word after the command: `nextly media delete <id>`.
  positional: ["id"],
  aliases: [],
  summary: "Delete a media item and its files, for good",
  description:
    "Deletes one media library item by its id, with its file and resized copies in storage, as you: needs delete-media. There is no media trash yet, so a delete cannot be undone; run it with dry-run first to see what it removes. Content that used the item no longer shows it. Call media.get to check the item first.",
  input: DELETE_INPUT,
  output: DELETE_OUTPUT,
  level: "critical",
  // Removes the row and its files; a stored delete sends the media event webhooks receive.
  effects: { destroys: true, idempotent: true, outside: true, spendsAi: false },
  doors: ["local", "site"],
  permission: { kind: "permission", name: "delete-media" },
  dryRun: true,
  long: false,
  examples: [
    {
      summary: "Delete an item",
      input: { id: "0193c2b4-7c1e-7a10-9d3f-2b8c4e6a1f20" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: async (context, input) => {
    const file = await readableItem(context, input.id);
    const named =
      file === null
        ? `media item ${input.id}`
        : `${printable(file.originalFilename)} (${input.id})`;
    return {
      steps: [
        `Delete ${named} and its files in storage, for good: there is no media trash to restore it from.`,
      ],
      triggers: [],
      // As read now; where the person may not read the item, only which item it is.
      target:
        file === null
          ? { id: input.id }
          : {
              id: String(file.id),
              filename: file.filename,
              size: file.size,
              updatedAt: mediaItemOf(file).updatedAt,
            },
      removesForGood: true,
      summary: {
        action: "Delete",
        count: 1,
        unit: MEDIA_UNIT,
        // Printable, as the step above: the plan is shown on the terminal before the run.
        detail: file === null ? input.id : printable(file.originalFilename),
      },
    };
  },
  run: async (context, input) => {
    const file = await readableItem(context, input.id);
    // Durably: a file storage would not remove now is kept on record with the delete, and tried
    // again until it is gone, since no later run of this command could find the item. Not one of
    // the published arguments, so it is given as the Direct API's internal ones.
    const args: InternalDeleteMediaArgs = { id: input.id, durable: true };
    await mediaOf(context).delete(args);
    return { id: input.id, originalFilename: file?.originalFilename ?? null };
  },
  // The stored file name printable, as in the plan.
  text: deleted => [
    `Deleted ${deleted.originalFilename === null ? "media item" : printable(deleted.originalFilename)} (${deleted.id}).`,
    "Its files are removed from storage with it; the site tries again with one that can't be removed now.",
  ],
});

export const MEDIA_WRITE_OPERATIONS = [
  mediaUploadOperation,
  mediaDeleteOperation,
];
