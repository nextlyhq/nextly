/**
 * A notification's files told apart as the queue takes them: a visitor's
 * private file by its collection and id, anything else as a media item.
 *
 * What separates a correct implementation from a plausible broken one: one
 * file may be held by several upload records (a trusted write shares it
 * between submissions), so a read of the records capped at the number of
 * files can fill with one file's records and miss another's, which would then
 * be queued as a media item that does not exist.
 */
import { describe, expect, it, vi } from "vitest";

import {
  privateFileAttachments,
  type NotificationFilesDeps,
} from "./notification-files";

/** Rows per collection, read as the database would: filtered, then capped. */
function store(rows: Record<string, Array<Record<string, unknown>>>) {
  const listEntriesInTransaction = vi.fn(
    async (
      _tx: unknown,
      slug: string,
      query: {
        where: Record<string, { in: string[] }>;
        pagination: { limit: number };
      }
    ) => {
      const [column, { in: ids }] = Object.entries(query.where)[0]!;
      const data = (rows[slug] ?? [])
        .filter(row => ids.includes(String(row[column])))
        .slice(0, query.pagination.limit);
      return { data };
    }
  );
  return {
    own: { listEntriesInTransaction },
    filesSlug: "form-files",
  } as unknown as NotificationFilesDeps;
}

describe("a notification's files", () => {
  it("attaches every private file, whatever number of records holds each", async () => {
    const deps = store({
      "form-uploads": [
        { file: "a", submission: "s1" },
        { file: "a", submission: "s2" },
        { file: "b", submission: "s1" },
      ],
      "form-files": [{ id: "a" }, { id: "b" }],
    });
    const resolve = privateFileAttachments(deps, {} as never);
    await expect(
      resolve([{ mediaId: "a" }, { mediaId: "b", filename: "photo.jpg" }])
    ).resolves.toEqual([
      { file: { collection: "form-files", id: "a" } },
      { file: { collection: "form-files", id: "b" }, filename: "photo.jpg" },
    ]);
  });

  it("keeps a file that is not a visitor's private file a media item", async () => {
    const deps = store({ "form-files": [{ id: "a" }] });
    const resolve = privateFileAttachments(deps, {} as never);
    await expect(
      resolve([{ mediaId: "a" }, { mediaId: "logo" }])
    ).resolves.toEqual([
      { file: { collection: "form-files", id: "a" } },
      { mediaId: "logo" },
    ]);
  });
});
