/**
 * `nextly media list` and `nextly media get`: the media library read as the person the run acts
 * as, through the Direct API's media calls, which REST's media routes and the admin also reach.
 * A person without `read-media` is refused at the run path's access step, before anything is read.
 * The list is marked for agents: the MCP adapter serves it as the tool `list_media`.
 *
 * @module operations/core/media/read
 * @experimental
 */
import { z } from "zod";

import { listText } from "../../../cli/render/list-text";
import type { MediaFile, MediaFolder } from "../../../domains/media/types";
import {
  defineOperation,
  type OperationEffects,
  type OperationPermission,
} from "../../definition";
import { LIST_PAGE_META } from "../list-page";

import {
  cursorOf,
  cursorRead,
  listFingerprint,
  PAGE_DEFAULT,
  PAGE_MOST,
} from "./cursor";
import { folderGiven, folderNamesOf } from "./folders";
import {
  itemLines,
  listColumns,
  MEDIA_FIELDS_INPUT,
  MEDIA_ID,
  MEDIA_ITEM,
  MEDIA_LIST_FIELDS_INPUT,
  MEDIA_LIST_ITEM,
  mediaItemById,
  mediaItemOf,
  mediaOf,
  pickedFields,
  printableItems,
} from "./item";

/** Reads only. */
const READS: OperationEffects = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
};

/** The stored permission REST's media routes read with. */
const READ_MEDIA: OperationPermission = {
  kind: "permission",
  name: "read-media",
};

/** The most items `--all` lists, following the pages: past it, the next page's cursor is given. */
const MEDIA_LIST_ALL_MOST = 1_000;

/** The kinds of file the library sorts items into, as its type filter names them. */
const MEDIA_TYPES = ["image", "video", "audio", "document", "other"] as const;

/** How many items a page holds, as `--limit` takes it. */
const PAGE_SIZE = z.number().int().min(1).max(PAGE_MOST);

/** A cursor this list gave, as `--after` takes it. */
const AFTER_CURSOR = z
  .string()
  .refine(given => cursorRead(given) !== undefined, {
    message: "is not a cursor `nextly media list` gave",
  });

const LIST_INPUT = z
  .object({
    folder: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Only the items in this folder, by its ID or its name; root for those in no folder"
      ),
    search: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Only the items whose file name, alt text or caption holds these words"
      ),
    type: z
      .enum(MEDIA_TYPES)
      .optional()
      .describe("Only the items of this kind"),
    limit: PAGE_SIZE.optional(),
    after: AFTER_CURSOR.optional(),
    all: z.boolean().optional(),
    fields: MEDIA_LIST_FIELDS_INPUT,
  })
  .strict()
  .superRefine((input, issues) => {
    const cursor =
      input.after === undefined ? undefined : cursorRead(input.after);
    if (cursor === undefined || cursor.f === listFingerprint(input)) return;
    issues.addIssue({
      code: "custom",
      path: ["after"],
      message:
        "belongs to a list of another folder, search or type; give it with the options its page was listed with, or leave it out",
    });
  });

type ListInput = z.infer<typeof LIST_INPUT>;

/** The library's filters the input names, as its `find` takes them, with the folder by its ID. */
function filtersOf(input: ListInput, folder: string | undefined) {
  return {
    ...(folder === undefined ? {} : { folder }),
    ...(input.search === undefined ? {} : { search: input.search }),
    ...(input.type === undefined ? {} : { mimeType: input.type }),
  };
}

/**
 * Where a list starts, and the size of its pages. A cursor says where; `limit` says the size, on
 * any page, and without it the pages go on in the size the cursor was given with.
 */
function startOf(input: ListInput): { offset: number; size: number } {
  const cursor =
    input.after === undefined ? undefined : cursorRead(input.after);
  return {
    offset: cursor?.o ?? 0,
    size:
      input.limit ??
      cursor?.l ??
      (input.all === true ? PAGE_MOST : PAGE_DEFAULT),
  };
}

/**
 * The `count` items of the list that come after its first `offset`, and how many the whole list
 * has. The library pages by number, so they are read in its pages of `size`, and of a page that
 * begins before the place or goes on past the end, only the items asked for are kept.
 */
async function itemsFrom(
  media: ReturnType<typeof mediaOf>,
  filters: ReturnType<typeof filtersOf>,
  { offset, count, size }: { offset: number; count: number; size: number }
): Promise<{ files: MediaFile[]; total: number }> {
  const end = offset + count;
  const files: MediaFile[] = [];
  let page = Math.floor(offset / size) + 1;
  let total: number;
  do {
    const found = await media.find({ limit: size, page, ...filters });
    const before = (page - 1) * size;
    files.push(
      ...found.items.slice(Math.max(0, offset - before), end - before)
    );
    total = found.meta.total;
    page += 1;
  } while ((page - 1) * size < Math.min(end, total));
  return { files, total };
}

/** The library's word for the items in no folder, as its `find` takes it. */
const NO_FOLDER = "root";

/**
 * The names of the folders the listed `files` are in, by ID: the one folder the list is of
 * (`folder`), known already, or those the files name. Nothing is read where the answer leaves the
 * name out.
 */
async function namesFor(
  media: ReturnType<typeof mediaOf>,
  files: readonly MediaFile[],
  folder: MediaFolder | undefined,
  fields: ListInput["fields"]
): Promise<ReadonlyMap<string, string>> {
  if (fields !== undefined && !fields.includes("folderName")) return new Map();
  return folder === undefined
    ? folderNamesOf(media, files)
    : new Map([[folder.id, folder.name]]);
}

const LIST_OUTPUT = z.object({
  items: z.array(MEDIA_LIST_ITEM.partial()),
  meta: LIST_PAGE_META,
});

const GET_INPUT = z
  .object({ id: MEDIA_ID, fields: MEDIA_FIELDS_INPUT })
  .strict();

const mediaListOperation = defineOperation({
  id: "media.list",
  version: 1,
  command: ["media", "list"],
  aliases: [],
  summary: "List the media library's items, newest first",
  description:
    "Lists the media library's items, newest first, each with its file name, type, size, alt text, caption, tags and folder. Filters by folder (its ID or its name, or root for items in no folder), by kind and by words in the file name, alt text or caption. Pages with limit and after, and states the total. Reads only, as you: needs read-media. Call media.get with an item's id for one item.",
  input: LIST_INPUT,
  output: LIST_OUTPUT,
  level: "read",
  // The names, alt text and captions people gave the library's files.
  showsSiteData: true,
  effects: READS,
  doors: ["local", "site", "chat"],
  chatExposed: true,
  permission: READ_MEDIA,
  dryRun: false,
  long: false,
  examples: [
    { summary: "The newest items", input: {} },
    { summary: "Items in the folder named Menus", input: { folder: "Menus" } },
    { summary: "Items in no folder", input: { folder: "root" } },
    {
      summary: "Images whose name, alt text or caption says menu",
      input: { type: "image", search: "menu" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  toolName: "list_media",
  run: async (context, input) => {
    const { offset, size } = startOf(input);
    const all = input.all === true;
    // One page, or with `--all` the stated most, read in the largest pages there are whatever
    // size a cursor holds: only the last cursor is handed out.
    const count = all ? MEDIA_LIST_ALL_MOST : size;
    const media = mediaOf(context);
    const folder =
      input.folder === undefined || input.folder === NO_FOLDER
        ? undefined
        : await folderGiven(media, input.folder);
    const { files, total } = await itemsFrom(
      media,
      filtersOf(input, folder?.id ?? input.folder),
      { offset, count, size: all ? PAGE_MOST : size }
    );
    const names = await namesFor(media, files, folder, input.fields);
    return {
      items: files.map(file => {
        const item = mediaItemOf(file);
        const folderName = names.get(item.folderId ?? "") ?? null;
        return pickedFields({ ...item, folderName }, input.fields);
      }),
      meta: {
        limit: count,
        next:
          offset + count < total
            ? cursorOf({
                o: offset + count,
                l: size,
                f: listFingerprint(input),
              })
            : null,
        total,
        truncated: false,
      },
    };
  },
  text: (result, style) =>
    result.items.length === 0 && result.meta.next === null
      ? ["No media."]
      : listText({
          // Each cell printable: a stored value is shown as text, never run by the terminal.
          items: printableItems(result.items),
          columns: listColumns(result.items),
          page: result.meta,
          command: style.again,
          color: style.color,
        }),
});

const mediaGetOperation = defineOperation({
  id: "media.get",
  version: 1,
  command: ["media", "get"],
  // The item's ID is the word after the command: `nextly media get <id>`.
  positional: ["id"],
  aliases: [],
  summary: "Show one media item",
  description:
    "Reads one media library item by its id: its file name, type, size, dimensions, address, alt text, caption, tags, folder, who uploaded it and when. Reads only, as you: needs read-media. Call media.list to find an id.",
  input: GET_INPUT,
  output: MEDIA_ITEM.partial(),
  level: "read",
  // An item's name, alt text and caption are the site's own content.
  showsSiteData: true,
  effects: READS,
  doors: ["local", "site"],
  permission: READ_MEDIA,
  dryRun: false,
  long: false,
  examples: [
    {
      summary: "One item",
      input: { id: "0193c2b4-7c1e-7a10-9d3f-2b8c4e6a1f20" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) =>
    pickedFields(
      mediaItemOf(await mediaItemById(context, input.id)),
      input.fields
    ),
  text: item => itemLines(item),
});

export const MEDIA_READ_OPERATIONS = [mediaListOperation, mediaGetOperation];
