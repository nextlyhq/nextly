/**
 * `nextly media list` on a library larger than any page, through the operation's own run with a
 * stand-in for the media library:
 * - `--all` reaches the most it states and no further, in the largest pages, whatever page size a
 *   resumed cursor holds, and its next cursor names the first item it did not return;
 * - `--limit` beside `--after` sets the size of that page, which goes on from the same place;
 * - a cursor given with another folder, kind or words than its page was listed with is refused;
 * - the text view shows the fields `--fields` kept, and the default columns otherwise.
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

/** An item as the media library answers it, numbered by its place in the library. */
function itemAt(at: number) {
  return {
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

beforeEach(() => {
  asked = [];
});

/** A library of `LIBRARY` items, paged by number as the media library pages. */
const media = {
  find: ({ limit, page }: { limit: number; page: number }) => {
    asked.push(limit);
    const start = (page - 1) * limit;
    const items = Array.from(
      { length: Math.max(0, Math.min(limit, LIBRARY - start)) },
      (_, n) => itemAt(start + n)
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
  items: { id?: string; caption?: string | null }[];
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
