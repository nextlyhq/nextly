/**
 * A media item as `nextly media` answers it, shared by `list`, `get`, `upload` and `delete`: the
 * Direct API's media file, with its times as ISO 8601 text, so `--json` holds the same shape on
 * every door and every dialect.
 *
 * @module operations/core/media/item
 * @experimental
 */
import { z } from "zod";

import type { MediaFile } from "../../../domains/media/types";
import { NextlyError } from "../../../errors/nextly-error";
import type { OperationContext } from "../../definition";

/** An item's fields up to its folder, and after it, each as `--fields` may name it. */
const FIELDS_TO_FOLDER = [
  "id",
  "filename",
  "originalFilename",
  "mimeType",
  "size",
  "width",
  "height",
  "url",
  "altText",
  "caption",
  "tags",
  "folderId",
] as const;
const FIELDS_AFTER_FOLDER = ["uploadedBy", "uploadedAt", "updatedAt"] as const;

const MEDIA_FIELDS = [...FIELDS_TO_FOLDER, ...FIELDS_AFTER_FOLDER] as const;

/** A listed item's fields: an item's own, with the name of its folder beside the folder's ID. */
const MEDIA_LIST_FIELDS = [
  ...FIELDS_TO_FOLDER,
  "folderName",
  ...FIELDS_AFTER_FOLDER,
] as const;

type MediaListField = (typeof MEDIA_LIST_FIELDS)[number];

/** A media item, as these operations answer it, at version 1. */
export const MEDIA_ITEM = z.object({
  id: z.string(),
  filename: z.string(),
  originalFilename: z.string(),
  mimeType: z.string(),
  size: z.number(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  url: z.string(),
  altText: z.string().nullable(),
  caption: z.string().nullable(),
  tags: z.array(z.string()),
  folderId: z.string().nullable(),
  uploadedBy: z.string().nullable(),
  uploadedAt: z.string(),
  updatedAt: z.string(),
});

export type MediaItem = z.infer<typeof MEDIA_ITEM>;

/** An item as the list answers it: `folderName` is null for an item in no folder. */
export const MEDIA_LIST_ITEM = MEDIA_ITEM.extend({
  folderName: z.string().nullable(),
});

type MediaListItem = z.infer<typeof MEDIA_LIST_ITEM>;

/** Only these fields of each item, where `--fields` names some. */
export const MEDIA_FIELDS_INPUT = z
  .array(z.enum(MEDIA_FIELDS))
  .min(1)
  .optional();

/** Only these fields of each listed item, where `--fields` names some. */
export const MEDIA_LIST_FIELDS_INPUT = z
  .array(z.enum(MEDIA_LIST_FIELDS))
  .min(1)
  .optional();

/** An item's ID, as the media library makes them. */
export const MEDIA_ID = z.string().min(1).max(200);

/**
 * Where the admin shows the media library. It has no page for one item, so an upload's link is
 * the library, where the new item is listed first.
 */
export const MEDIA_ADMIN_PATH = "/admin/media";

/** A time the service answers as a Date, or as text from a driver that keeps it so. */
function isoOf(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

/** `file` as these operations answer it. */
export function mediaItemOf(file: MediaFile): MediaItem {
  return {
    id: String(file.id),
    filename: file.filename,
    originalFilename: file.originalFilename,
    mimeType: file.mimeType,
    size: file.size,
    width: file.width ?? null,
    height: file.height ?? null,
    url: file.url,
    altText: file.altText ?? null,
    caption: file.caption ?? null,
    tags: file.tags ?? [],
    folderId: file.folderId ?? null,
    uploadedBy: file.uploadedBy ?? null,
    uploadedAt: isoOf(file.uploadedAt),
    updatedAt: isoOf(file.updatedAt),
  };
}

/** `item` with only `fields`, where some are named. */
export function pickedFields<Item extends MediaItem>(
  item: Item,
  fields: readonly MediaListField[] | undefined
): Partial<Item> {
  if (fields === undefined) return item;
  return Object.fromEntries(
    Object.entries(item).filter(([key]) =>
      (fields as readonly string[]).includes(key)
    )
  ) as Partial<Item>;
}

/**
 * The media library as the run path hands it: the Direct API checked as the person the run acts
 * as. Every operation here declares a stored permission, so the run path always hands one; a door
 * that gave none is a fault of the door, not of the person.
 */
export function mediaOf(context: OperationContext) {
  if (context.site === null) {
    throw NextlyError.internal({
      logContext: {
        reason: "media-operation-without-site",
        door: context.door,
      },
    });
  }
  return context.site.nextly.media;
}

/**
 * The item with this ID, read as the person: the one lookup `get` and `delete` share.
 * @throws NextlyError (`NOT_FOUND`) where there is none.
 */
export async function mediaItemById(
  context: OperationContext,
  id: string
): Promise<MediaFile> {
  const file = await mediaOf(context).findByID({ id });
  // The library answers a missing item by throwing, so `file` is only null if that changes.
  if (file === null) {
    throw NextlyError.notFound({ logContext: { mediaId: id } });
  }
  return file;
}

/** The columns `media list` prints unless `--fields` names others. */
const LIST_COLUMNS = [
  "id",
  "originalFilename",
  "mimeType",
  "size",
  "folderId",
  "uploadedAt",
] as const;

/**
 * The columns `media list` prints for `items`: the default ones, or, where `--fields` narrowed the
 * items so that a default column is missing, the fields they do carry, in the declared order. Read
 * from the items themselves, since the text view is handed the result alone.
 */
export function listColumns(
  items: readonly Partial<MediaListItem>[]
): string[] {
  const first = items[0];
  if (first === undefined) return [...LIST_COLUMNS];
  const narrowed = LIST_COLUMNS.some(column => !(column in first));
  return narrowed
    ? MEDIA_LIST_FIELDS.filter(field => field in first)
    : [...LIST_COLUMNS];
}

/**
 * A stored value as printable text: a caption or a file name is anyone's text, kept as given, and
 * a control character in it (an escape sequence, a newline, DEL or a C1 control) would act on the
 * operator's terminal or split a line. Each becomes a space; the value is shown whole.
 */
export function printable(value: string): string {
  return value.replace(/\p{Cc}/gu, " ");
}

/**
 * The items as `media list`'s table shows them: each text field printable, and each text of a list
 * (the tags), which the table prints as JSON: that escapes the C0 controls alone, and a DEL or a C1
 * control acts on a terminal too.
 */
export function printableItems(
  items: readonly Partial<MediaListItem>[]
): Record<string, unknown>[] {
  return items.map(item =>
    Object.fromEntries(
      Object.entries(item).map(([field, value]) => [
        field,
        typeof value === "string"
          ? printable(value)
          : Array.isArray(value)
            ? value.map(printable)
            : value,
      ])
    )
  );
}

/** The lines `get` prints for one item: one field a line, in the declared order, printable. */
export function itemLines(item: Partial<MediaItem>): string[] {
  return MEDIA_FIELDS.filter(field => field in item).map(field => {
    const value = item[field];
    const shown = Array.isArray(value)
      ? value.join(", ")
      : value === null || value === undefined
        ? "-"
        : String(value);
    return `${field}: ${printable(shown)}`;
  });
}
