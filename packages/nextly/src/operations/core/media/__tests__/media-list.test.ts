/**
 * `nextly media list` on a library larger than any page, through the operation's own run with a
 * stand-in for the media library:
 * - `--all` returns at most the most it states, whatever page size a resumed cursor holds, and
 *   its next cursor names the first item it did not return;
 * - the text view shows the fields `--fields` kept, and the default columns otherwise.
 *
 * What separates these from plausible broken ones: a loop that checks the cap only after a page is
 * added (a cursor made with 99 a page reaches 1,089), and a text view with fixed columns (the kept
 * fields print as empty rows under other headings).
 */
import { describe, expect, it } from "vitest";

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

/** A library of `LIBRARY` items, paged by number as the media library pages. */
const media = {
  find: ({ limit, page }: { limit: number; page: number }) => {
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
  it("keeps --all within its stated most when it resumes a cursor of another page size", async () => {
    const first = await listed({ limit: 99 });
    expect(first.items).toHaveLength(99);

    const all = await listed({ after: first.meta.next, all: true });
    expect(all.meta.limit).toBe(1_000);
    expect(all.items.length).toBeLessThanOrEqual(1_000);
    // Whole pages of 99 only: ten fit under 1,000, an eleventh would pass it.
    expect(all.items).toHaveLength(990);
    expect(all.items[0]?.id).toBe("item-99");

    // The next cursor names the first item not returned, so nothing is skipped.
    const next = await listed({ after: all.meta.next });
    expect(next.items[0]?.id).toBe("item-1089");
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
