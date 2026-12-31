/**
 * `nextly media list` on a library larger than any page, through the operation's own run with a
 * stand-in for the media library:
 * - `--all` reaches the most it states and no further, in the largest pages, whatever page size a
 *   resumed cursor holds, and its next cursor names the first item it did not return;
 * - `--limit` beside `--after` sets the size of that page, which goes on from the same place;
 * - a cursor given with another folder, kind or words than its page was listed with is refused;
 * - the text view shows the fields `--fields` kept, and the default columns otherwise;
 * - the names of the folders a page's items are in are asked for once a page, all together, and
 *   not at all where no item is in one, where the answer leaves the name out, or where the list is
 *   of one folder, found already by its ID or its name;
 * - a name several folders have is refused with where each of them is, and one no folder has is
 *   refused too, neither with a look at the items.
 *
 * What separates these from plausible broken ones: a loop that checks the cap only after a page is
 * added (a cursor made with 99 a page reaches 1,099), or that adds whole pages of the cursor's size
 * alone (it stops at 990); a page of another size read by its number (items are skipped or listed
 * twice); a cursor that holds a place alone, which answers another list's page as this one's next;
 * and a text view with fixed columns (the kept fields print as empty rows under other headings).
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { Nextly } from "../../../../direct-api/nextly";
import type { OperationRunContext } from "../../../definition";
import { listColumns } from "../item";
import { MEDIA_READ_OPERATIONS } from "../read";

const LIBRARY = 5_000;

/** The library's folders: two named Winter, in 2025 and, further down, in 2024. */
const FOLDERS = [
  { id: "f-menus", name: "Menus", parentId: null },
  { id: "f-2025", name: "2025", parentId: null },
  { id: "f-w25", name: "Winter", parentId: "f-2025" },
  { id: "f-old", name: "Older", parentId: null },
  { id: "f-2024", name: "2024", parentId: "f-old" },
  { id: "f-w24", name: "winter", parentId: "f-2024" },
];

/** The folder of each item from the 20th on, in turn; those before are in none. */
const IN_TURN = [undefined, "f-menus", "f-w25", "f-gone"];

/** An item as the media library answers it, numbered by its place in the library. */
function itemAt(at: number) {
  return {
    folderId: at < 20 ? undefined : IN_TURN[at % IN_TURN.length],
    id: `item-${String(at)}`,
    filename: `uploads/item-${String(at)}.pdf`,
    originalFilename: `item-${String(at)}.pdf`,
    mimeType: "application/pdf",
    size: 100,
    url: `/uploads/item-${String(at)}.pdf`,
    caption: `caption ${String(at)}`,
    tags: [],
    uploadedAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  };
}

/** The size of each page the library was asked for, in order. */
let asked: number[] = [];

/** What was asked of the library's folders, in order. */
let foldersAsked: unknown[] = [];

beforeEach(() => {
  asked = [];
  foldersAsked = [];
});

/**
 * A library of `LIBRARY` items, paged by number as the media library pages; asked for one folder's,
 * all of them are in that one.
 */
const media = {
  find: ({
    limit,
    page,
    folder,
  }: {
    limit: number;
    page: number;
    folder?: string;
  }) => {
    asked.push(limit);
    const start = (page - 1) * limit;
    const items = Array.from(
      { length: Math.max(0, Math.min(limit, LIBRARY - start)) },
      (_, n) => ({
        ...itemAt(start + n),
        ...(folder === undefined ? {} : { folderId: folder }),
      })
    );
    return Promise.resolve({
      items,
      meta: {
        total: LIBRARY,
        page,
        limit,
        totalPages: Math.ceil(LIBRARY / limit),
        hasNext: start + limit < LIBRARY,
        hasPrev: page > 1,
      },
    });
  },
  folders: {
    list: (search: { ids?: string[]; idOrName?: string }) => {
      foldersAsked.push(search);
      return Promise.resolve(
        FOLDERS.filter(
          ({ id, name }) =>
            search.ids?.includes(id) === true ||
            id === search.idOrName ||
            name.toLowerCase() === search.idOrName?.toLowerCase()
        )
      );
    },
  },
};

/** The context a person's run is given, with the stand-in as the site's media library. */
const CONTEXT: OperationRunContext = {
  door: "local",
  access: { kind: "person", person: { id: "ed", name: "Ed" } },
  site: { nextly: { media } as unknown as Nextly },
  plan: null,
};

const list = MEDIA_READ_OPERATIONS.find(op => op.id === "media.list");
if (list === undefined) throw new Error("media.list is not declared");

interface Listed {
  items: { id?: string; caption?: string | null; folderName?: string | null }[];
  meta: { limit: number; next: string | null };
}

async function listed(input: Record<string, unknown>): Promise<Listed> {
  return (await list!.run(CONTEXT, input as never)) as Listed;
}

describe("media list", () => {
  it("reaches --all's stated most, in the largest pages, from a cursor of another page size", async () => {
    const first = await listed({ limit: 99 });
    expect(first.items).toHaveLength(99);
    asked = [];

    const all = await listed({ after: first.meta.next, all: true });
    expect(all.meta.limit).toBe(1_000);
    // Every item from the cursor's place on, each once, to the stated most.
    expect(all.items.map(item => item.id)).toEqual(
      Array.from({ length: 1_000 }, (_, n) => `item-${String(99 + n)}`)
    );
    // Eleven pages of 100: the first and the last each hold a part of what was asked.
    expect(asked).toEqual(Array.from({ length: 11 }, () => 100));

    // The next cursor names the first item not returned, so nothing is skipped.
    const next = await listed({ after: all.meta.next });
    expect(next.items[0]?.id).toBe("item-1099");
  });

  it("lists as many as --limit says beside a cursor, from the cursor's place", async () => {
    const first = await listed({ limit: 20 });
    // A size the place is no multiple of, so the page lies across two of the library's.
    const second = await listed({ after: first.meta.next, limit: 7 });
    expect(second.meta.limit).toBe(7);
    expect(second.items.map(item => item.id)).toEqual(
      Array.from({ length: 7 }, (_, n) => `item-${String(20 + n)}`)
    );
    // Without a size of its own, the next page goes on in the one before it.
    const third = await listed({ after: second.meta.next });
    expect(third.items.map(item => item.id)).toEqual(
      Array.from({ length: 7 }, (_, n) => `item-${String(27 + n)}`)
    );
  });

  it("refuses a cursor given with another folder, search or type, and takes it with its own", async () => {
    const own = { folder: "menus", search: "spring", type: "image" };
    const { meta } = await listed(own);
    const taken = async (input: Record<string, unknown>) => {
      const read = await list!.input["~standard"].validate({
        after: meta.next,
        ...input,
      });
      return read.issues?.map(issue => issue.message) ?? [];
    };

    expect(await taken(own)).toEqual([]);
    // What a page shows and how many it holds are no part of which list it is.
    expect(await taken({ ...own, limit: 5, fields: ["id"] })).toEqual([]);
    for (const other of [
      { ...own, folder: "root" },
      { ...own, search: "autumn" },
      { ...own, type: "video" },
      {},
    ]) {
      expect(await taken(other), JSON.stringify(other)).toEqual([
        "belongs to a list of another folder, search or type; give it with the options its page was listed with, or leave it out",
      ]);
    }
  });

  it("asks for the names of a page's folders once, and only where the answer has one", async () => {
    // No item of the first page is in a folder.
    const first = await listed({ limit: 20 });
    expect(first.items.map(item => item.folderName)).toEqual(
      Array.from({ length: 20 }, () => null)
    );
    expect(foldersAsked).toEqual([]);

    const second = await listed({ after: first.meta.next });
    expect(second.items.slice(0, 5).map(item => item.folderName)).toEqual([
      null,
      "Menus",
      "Winter",
      // A folder deleted since the item was read.
      null,
      null,
    ]);
    expect(foldersAsked).toEqual([{ ids: ["f-menus", "f-w25", "f-gone"] }]);

    foldersAsked = [];
    await listed({ after: first.meta.next, fields: ["id", "folderId"] });
    expect(foldersAsked).toEqual([]);
    const named = await listed({
      after: first.meta.next,
      fields: ["folderName"],
    });
    expect(named.items[1]).toEqual({ folderName: "Menus" });
    expect(listColumns(named.items)).toEqual(["folderName"]);
  });

  it("finds the folder by its ID or its name, with one question for the folder and its name", async () => {
    for (const folder of ["f-menus", "Menus", "menus"]) {
      foldersAsked = [];
      const { items } = await listed({ folder, limit: 2 });
      expect(items.map(item => item.folderName)).toEqual(["Menus", "Menus"]);
      expect(foldersAsked).toEqual([{ idOrName: folder }]);
    }
    // One of the two of its name, by its ID.
    const { items } = await listed({ folder: "f-w24", limit: 1 });
    expect(items[0]?.folderName).toBe("winter");
  });

  it("refuses a name several folders have with where each is, and one no folder has", async () => {
    await expect(listed({ folder: "WINTER" })).rejects.toMatchObject({
      code: "INVALID_INPUT",
      // No name in the message: an agent acts on it, and people typed the names.
      publicMessage:
        "2 folders have this name. Give the ID of the one you mean, which stands with its path in this refusal's data.",
      publicData: {
        sharedName: {
          kind: "folder",
          count: 2,
          choices: [
            { id: "f-w25", path: "2025 / Winter" },
            { id: "f-w24", path: "Older / 2024 / winter" },
          ],
        },
      },
    });
    await expect(listed({ folder: "Summer" })).rejects.toMatchObject({
      code: "INVALID_INPUT",
      publicMessage: expect.stringContaining(
        "No folder of the media library has this ID or name."
      ),
    });
    expect(asked).toEqual([]);
  });

  it("stops at the stated most from the first page, with its own page size", async () => {
    const all = await listed({ all: true });
    expect(all.items).toHaveLength(1_000);
    const next = await listed({ after: all.meta.next });
    expect(next.items[0]?.id).toBe("item-1000");
  });

  it("shows the fields --fields kept, and the default columns otherwise", async () => {
    const kept = await listed({ fields: ["caption"] });
    expect(listColumns(kept.items)).toEqual(["caption"]);
    const lines =
      list!.text?.(kept as never, { color: false, again: [] }) ?? [];
    expect(lines.join("\n")).toContain("caption 0");

    const plain = await listed({});
    expect(listColumns(plain.items)).toEqual([
      "id",
      "originalFilename",
      "mimeType",
      "size",
      "folderId",
      "uploadedAt",
    ]);
  });
});
