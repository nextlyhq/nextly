/**
 * Taking back a post's unclaimed uploads, with the plugin's services stood
 * in for: only the uploads no submission claimed go, each file before its
 * record, and a record whose file could not be deleted stays for the nightly
 * pass to find.
 *
 * Against a real database: `__tests__/form-provider-files.integration.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";

import { discardUploads, type VisitorUploadContext } from "./visitor-upload";

/** Upload records by media id, and the services over them. */
function services(
  records: { id: string; media: string; submission?: string }[],
  failing: ReadonlySet<string> = new Set()
) {
  const deleted: string[] = [];
  const kept = [...records];
  const ctx = {
    self: { name: "@nextlyhq/plugin-form-builder", collections: {} },
    services: {
      ownCollections: {
        // Reads the query as the database would: by media id, and by whether
        // a submission holds the upload only where the query asks it.
        listEntries: vi.fn(
          async (
            _slug: string,
            query: {
              where: {
                media: { in: string[] };
                submission?: { exists?: boolean };
              };
            }
          ) => ({
            data: kept.filter(row => {
              const claimed = query.where.submission?.exists;
              return (
                query.where.media.in.includes(row.media) &&
                (claimed === undefined ||
                  (row.submission !== undefined) === claimed)
              );
            }),
          })
        ),
      },
      collections: {
        deleteEntry: vi.fn(async (_slug: string, id: string) => {
          deleted.push(`record:${id}`);
          kept.splice(
            kept.findIndex(row => row.id === id),
            1
          );
        }),
      },
      media: {
        delete: vi.fn(async (id: string) => {
          if (failing.has(id)) throw new Error("storage is down");
          deleted.push(`media:${id}`);
        }),
      },
    },
  };
  return { ctx: ctx as unknown as VisitorUploadContext, deleted, kept };
}

describe("taking back a post's uploads", () => {
  it("deletes each unclaimed upload's file, then its record", async () => {
    const { ctx, deleted, kept } = services([
      { id: "u1", media: "m1" },
      { id: "u2", media: "m2" },
    ]);
    await discardUploads(ctx, ["m1", "m2"]);

    expect(deleted).toEqual(["media:m1", "record:u1", "media:m2", "record:u2"]);
    expect(kept).toEqual([]);
  });

  it("leaves an upload a submission claimed, its file and its record", async () => {
    const { ctx, deleted, kept } = services([
      { id: "u1", media: "m1", submission: "s1" },
      { id: "u2", media: "m2" },
    ]);
    await discardUploads(ctx, ["m1", "m2"]);

    expect(deleted).toEqual(["media:m2", "record:u2"]);
    expect(kept.map(row => row.id)).toEqual(["u1"]);
  });

  it("keeps the record of a file it could not delete, and takes back the rest", async () => {
    const { ctx, deleted, kept } = services(
      [
        { id: "u1", media: "m1" },
        { id: "u2", media: "m2" },
      ],
      new Set(["m1"])
    );
    await discardUploads(ctx, ["m1", "m2"]);

    // The nightly pass finds the unclaimed record a day later and retries.
    expect(kept.map(row => row.id)).toEqual(["u1"]);
    expect(deleted).toEqual(["media:m2", "record:u2"]);
  });
});
