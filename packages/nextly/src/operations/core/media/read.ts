/**
 * `nextly media list` and `nextly media get`: the media library read as the person the run acts
 * as, through the Direct API's media calls, which REST's media routes and the admin also reach.
 * A person without `read-media` is refused at the run path's access step, before anything is read.
 *
 * @module operations/core/media/read
 * @experimental
 */
import { z } from "zod";

import { listText } from "../../../cli/render/list-text";
import {
  defineOperation,
  type OperationEffects,
  type OperationPermission,
} from "../../definition";
import { LIST_PAGE_META } from "../list-page";

import {
  itemLines,
  listColumns,
  MEDIA_FIELDS_INPUT,
  MEDIA_ID,
  MEDIA_ITEM,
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

/** The most items one page lists, and how many it lists unless told. */
const PAGE_MOST = 100;
const PAGE_DEFAULT = 20;

/** The most items `--all` lists, following the pages: past it, the next page's cursor is given. */
const MEDIA_LIST_ALL_MOST = 1_000;

/** The kinds of file the library sorts items into, as its type filter names them. */
const MEDIA_TYPES = ["image", "video", "audio", "document", "other"] as const;

/**
 * Where a page ended, as `--after` takes it: the next page's number and the page size it was
 * counted in. The library pages by number, so a cursor holds both, and the next page is read in
 * the same size whatever `--limit` says.
 */
const CURSOR = z.object({
  p: z.number().int().min(2),
  l: z.number().int().min(1).max(PAGE_MOST),
});

type Cursor = z.infer<typeof CURSOR>;

function cursorOf(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

/** The page a cursor names, or undefined where it is not one this list gave. */
function cursorRead(cursor: string): Cursor | undefined {
  try {
    const parsed = CURSOR.safeParse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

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
    /** Only the items in this folder, by its ID, or `root` for those in no folder. */
    folder: z.string().min(1).max(200).optional(),
    /** Only the items whose file name or alt text holds these words. */
    search: z.string().min(1).max(200).optional(),
    /** Only the items of this kind. */
    type: z.enum(MEDIA_TYPES).optional(),
    limit: PAGE_SIZE.optional(),
    after: AFTER_CURSOR.optional(),
    all: z.boolean().optional(),
    fields: MEDIA_FIELDS_INPUT,
  })
  .strict();

type ListInput = z.infer<typeof LIST_INPUT>;

/** The library's filters the input names, as its `find` takes them. */
function filtersOf(input: ListInput) {
  return {
    ...(input.folder === undefined ? {} : { folder: input.folder }),
    ...(input.search === undefined ? {} : { search: input.search }),
    ...(input.type === undefined ? {} : { mimeType: input.type }),
  };
}

/**
 * The page to read first and the size of each: where a cursor says, else the first page, in the
 * size `--limit` asks (the most a page holds for `--all`).
 */
function startOf(input: ListInput): Cursor | { p: 1; l: number } {
  const cursor =
    input.after === undefined ? undefined : cursorRead(input.after);
  if (cursor !== undefined) return cursor;
  return {
    p: 1,
    l: input.all === true ? PAGE_MOST : (input.limit ?? PAGE_DEFAULT),
  };
}

const LIST_OUTPUT = z.object({
  items: z.array(MEDIA_ITEM.partial()),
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
    "Lists the media library's items, newest first, each with its file name, type, size, alt text, caption, tags and folder. Filters by folder (an ID, or root for items in no folder), by kind and by words in the file name or alt text. Pages with limit and after, and states the total. Reads only, as you: needs read-media. Call media.get with an item's id for one item.",
  input: LIST_INPUT,
  output: LIST_OUTPUT,
  level: "read",
  effects: READS,
  doors: ["local", "site"],
  permission: READ_MEDIA,
  dryRun: false,
  long: false,
  examples: [
    { summary: "The newest items", input: {} },
    { summary: "Items in no folder", input: { folder: "root" } },
    {
      summary: "Images whose name or alt text says menu",
      input: { type: "image", search: "menu" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) => {
    const media = mediaOf(context);
    const start = startOf(input);
    const size = start.l;
    let page = start.p;
    const items: ReturnType<typeof pickedFields>[] = [];
    let more: boolean;
    let total: number;
    // One page, or with `--all` every page in turn up to the stated most.
    do {
      const found = await media.find({
        limit: size,
        page,
        ...filtersOf(input),
      });
      items.push(
        ...found.items.map(file =>
          pickedFields(mediaItemOf(file), input.fields)
        )
      );
      more = found.meta.hasNext;
      total = found.meta.total;
      page += 1;
      // With `--all`, a next page is read only while it fits under the stated most whole, so the
      // cursor given names the first item not returned, whatever page size a resumed cursor holds.
    } while (
      input.all === true &&
      more &&
      items.length + size <= MEDIA_LIST_ALL_MOST
    );
    return {
      items,
      meta: {
        limit: input.all === true ? MEDIA_LIST_ALL_MOST : size,
        next: more ? cursorOf({ p: page, l: size }) : null,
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
