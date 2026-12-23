/**
 * `nextly media upload` and `nextly media delete`: the media library written as the person the
 * run acts as, through the Direct API's media calls, which check each write as REST's media routes
 * do (`create-media` to upload, `update-media` to edit, `delete-media` to delete).
 *
 * - `upload` reads a file on the person's machine, so it runs only on the local door: the site's
 *   door carries its input as JSON, with no way yet to carry a file's bytes. It stores the file
 *   with its folder and alt text in one write, as REST's upload does, then sets its caption and
 *   tags with the Direct API's update, as the admin does after an upload. An upload is work nobody
 *   else sees until it is used, so it is a `draft`.
 * - `delete` removes the item and its files for good: there is no media trash yet, so it is
 *   `critical`. Once a media trash exists, a delete into it is a `change`.
 *
 * @module operations/core/media/write
 * @experimental
 */
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";

import { z } from "zod";

import { NextlyError } from "../../../errors/nextly-error";
import { resolveClaimedMimeType } from "../../../services/upload-validation/mime";
import { defineOperation, type OperationPlanUnit } from "../../definition";

import {
  MEDIA_ADMIN_PATH,
  MEDIA_ID,
  MEDIA_ITEM,
  mediaItemById,
  mediaItemOf,
  mediaOf,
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
  })
  .strict();

type UploadInput = z.infer<typeof UPLOAD_INPUT>;

const UPLOAD_OUTPUT = MEDIA_ITEM.extend({
  /** Where the admin shows the media library, which lists the new item first. */
  adminPath: z.string(),
});

const DELETE_INPUT = z.object({ id: MEDIA_ID }).strict();

const DELETE_OUTPUT = z.object({
  id: z.string(),
  originalFilename: z.string(),
});

/** The tags `tags` names, each trimmed, the empty ones dropped. */
function tagsOf(tags: string | undefined): string[] | undefined {
  if (tags === undefined) return undefined;
  return tags
    .split(",")
    .map(tag => tag.trim())
    .filter(tag => tag.length > 0);
}

/** Whether the upload sets fields its upload write does not take. */
function setsAfterUpload(input: UploadInput): boolean {
  return input.caption !== undefined || input.tags !== undefined;
}

/** The file an upload names, read from this machine. */
interface LocalFile {
  readonly path: string;
  readonly name: string;
  readonly data: Buffer;
  /** The type it claims, from its name, as REST fills in a type no browser sent. */
  readonly mimeType: string;
}

/**
 * Reads the file at `given`, from the folder the command runs in where it is not absolute.
 * @throws NextlyError (`INVALID_INPUT`) where there is no file there.
 */
async function localFile(given: string): Promise<LocalFile> {
  const path = resolve(given);
  const found = await stat(path).catch(() => null);
  if (found === null || !found.isFile()) {
    throw NextlyError.invalidInput({
      message: `There is no file to upload at ${path}. Give the file's path, absolute or from the folder the command runs in.`,
      logContext: { reason: "media-upload-file-missing" },
    });
  }
  const data = await readFile(path);
  const name = basename(path);
  return {
    path,
    name,
    data,
    // The same filling-in REST's upload does, and the media service then checks the type against
    // the file's own bytes, as it checks every upload's.
    mimeType: resolveClaimedMimeType(name, "", data),
  };
}

/**
 * The refusal of an upload whose file was stored and whose caption or tags could not be set:
 * the original failure, naming the new item, so the person can find it and finish or remove it.
 */
function setAfterUploadFailed(id: string, error: unknown): NextlyError {
  const original =
    error instanceof NextlyError
      ? error
      : NextlyError.internal({
          logContext: { reason: "media-upload-set-after-failed" },
        });
  return new NextlyError({
    code: original.code,
    publicMessage: `The file was uploaded as ${id}, but its caption and tags were not set: ${original.publicMessage} Set them in the admin's media library, or delete ${id} and upload again.`,
    ...(original.publicData === undefined
      ? {}
      : { publicData: original.publicData }),
    cause: error instanceof Error ? error : original,
    logContext: { reason: "media-upload-set-after-failed", mediaId: id },
  });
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
    "Uploads a file from this machine to the media library, as you: needs create-media, and update-media to set a caption or tags. Takes the folder (an ID), alt text, caption and comma-separated tags. Answers the new item and where the admin shows it. Nobody else sees an upload until it is used, so it is a draft. Runs only on this machine: the file is read from its disk. Call media.list to find a folder's items.",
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
  plan: async (_context, input) => {
    const file = await localFile(input.file);
    const tags = tagsOf(input.tags);
    const steps = [
      `Upload ${file.name} (${String(file.data.length)} bytes, ${file.mimeType || "type not recognized"}) ${
        input.folder === undefined
          ? "into no folder"
          : `into folder ${input.folder}`
      }${input.alt === undefined ? "" : ", with its alt text"}.`,
    ];
    if (setsAfterUpload(input)) {
      steps.push(
        `Then set its ${[
          input.caption === undefined ? undefined : "caption",
          tags === undefined ? undefined : "tags",
        ]
          .filter(each => each !== undefined)
          .join(" and ")}.`
      );
    }
    return {
      steps,
      triggers: [],
      // The file's content as read now, so a run bound to this plan uploads the same file.
      target: {
        file: file.path,
        sha256: createHash("sha256").update(file.data).digest("hex"),
        size: file.data.length,
        mimeType: file.mimeType,
        folder: input.folder ?? null,
      },
      removesForGood: false,
      summary: {
        action: "Upload",
        count: 1,
        unit: MEDIA_UNIT,
        detail: file.name,
      },
    };
  },
  run: async (context, input) => {
    const media = mediaOf(context);
    const file = await localFile(input.file);
    const uploaded = await media.upload({
      file: {
        data: file.data,
        name: file.name,
        mimetype: file.mimeType,
        size: file.data.length,
      },
      ...(input.alt === undefined ? {} : { altText: input.alt }),
      ...(input.folder === undefined ? {} : { folder: input.folder }),
    });
    if (!setsAfterUpload(input)) {
      return { ...mediaItemOf(uploaded), adminPath: MEDIA_ADMIN_PATH };
    }
    const tags = tagsOf(input.tags);
    try {
      const updated = await media.update({
        id: String(uploaded.id),
        data: {
          ...(input.caption === undefined ? {} : { caption: input.caption }),
          ...(tags === undefined ? {} : { tags }),
        },
      });
      return { ...mediaItemOf(updated.item), adminPath: MEDIA_ADMIN_PATH };
    } catch (error) {
      throw setAfterUploadFailed(String(uploaded.id), error);
    }
  },
  text: item => [
    `Uploaded ${item.originalFilename} as ${item.id}.`,
    `See it in the admin's media library: ${item.adminPath}`,
  ],
});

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
    const file = await mediaItemById(context, input.id);
    return {
      steps: [
        `Delete ${file.originalFilename} (${input.id}) and its files in storage, for good: there is no media trash to restore it from.`,
      ],
      triggers: [],
      target: {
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
        detail: file.originalFilename,
      },
    };
  },
  run: async (context, input) => {
    const file = await mediaItemById(context, input.id);
    await mediaOf(context).delete({ id: input.id });
    return { id: input.id, originalFilename: file.originalFilename };
  },
  text: deleted => [
    `Deleted ${deleted.originalFilename} (${deleted.id}) and its files.`,
  ],
});

export const MEDIA_WRITE_OPERATIONS = [
  mediaUploadOperation,
  mediaDeleteOperation,
];
