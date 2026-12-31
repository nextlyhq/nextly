/**
 * A user deleted beneath every service keeps their media and media folders.
 *
 * The database's own rules decide this, so the user row is deleted the way a
 * raw statement, a plugin or another system would delete it: straight through
 * Drizzle, never through `UserMutationService.deleteUser`, whose own detach
 * (covered in `user-delete-keeps-media.integration.test.ts`) would leave the
 * rules nothing to act on and make this pass whatever they say.
 *
 * `media.uploaded_by` and `media_folders.created_by` empty themselves when
 * their user goes. Before that, both cascaded: the user's files were deleted,
 * and so were their folders and every subfolder under those, whoever made
 * them, with the media filed there dropped to the library's root.
 *
 * On a fresh database, on every dialect the process is configured for; the
 * upgrade of an existing one is covered beside the core migration.
 */
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { getDialectTables } from "../../../database/index";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";

/** When the fixture rows claim to have been written. */
const STORED_AT = new Date("2020-01-01T00:00:00Z");

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** A folder row written straight to the table. */
async function insertFolder(
  handle: TestNextly,
  folder: { id: string; parentId: string | null; createdBy: string }
): Promise<void> {
  await handle.adapter.insert("media_folders", {
    ...folder,
    name: folder.id,
    createdAt: STORED_AT,
    updatedAt: STORED_AT,
  });
}

/**
 * A media row written straight to the table, never through the upload path,
 * which would write a real file into the checkout.
 */
async function insertMedia(
  handle: TestNextly,
  media: { id: string; folderId: string | null; uploadedBy: string }
): Promise<void> {
  await handle.adapter.insert("media", {
    ...media,
    filename: `${media.id}.pdf`,
    originalFilename: `${media.id}.pdf`,
    mimeType: "application/pdf",
    size: 1,
    url: `/uploads/${media.id}.pdf`,
    uploadedAt: STORED_AT,
    updatedAt: STORED_AT,
  });
}

/**
 * Every row of a table, by id, read straight from the table. The adapter maps
 * columns back to their field names (`createdBy`, not `created_by`).
 */
async function rowsById(
  handle: TestNextly,
  table: "media" | "media_folders"
): Promise<Map<string, Record<string, unknown>>> {
  const rows = (await handle.adapter.select(table, {})) as Array<
    Record<string, unknown>
  >;
  return new Map(rows.map(row => [String(row.id), row]));
}

/** One folder's or file's place and attribution, for a whole-table compare. */
function shapeOf(
  rows: Map<string, Record<string, unknown>>,
  parentKey: "parentId" | "folderId",
  ownerKey: "createdBy" | "uploadedBy"
): Record<string, { parent: unknown; owner: unknown }> {
  return Object.fromEntries(
    [...rows].map(([id, row]) => [
      id,
      { parent: row[parentKey] ?? null, owner: row[ownerKey] ?? null },
    ])
  );
}

describe.each(getConfiguredTestDialects())(
  "deleting a user row directly (%s)",
  (dialect: TestDialect) => {
    it("keeps their media and folders, with the uploader and creator emptied", async () => {
      current = await createTestNextly({ dialect });
      const handle = current;

      for (const id of ["leaving", "staying"]) {
        await handle.adapter.insert("users", { id, email: `${id}@test.local` });
      }
      // The leaving user's folder holds a subfolder of theirs and one the
      // staying user made inside it: under the old rule the first cascade
      // reached both, and the second through its parent alone.
      await insertFolder(handle, {
        id: "theirs",
        parentId: null,
        createdBy: "leaving",
      });
      await insertFolder(handle, {
        id: "theirs-inner",
        parentId: "theirs",
        createdBy: "leaving",
      });
      await insertFolder(handle, {
        id: "others-inside-theirs",
        parentId: "theirs",
        createdBy: "staying",
      });
      await insertFolder(handle, {
        id: "others",
        parentId: null,
        createdBy: "staying",
      });
      await insertMedia(handle, {
        id: "their-file",
        folderId: "theirs",
        uploadedBy: "leaving",
      });
      await insertMedia(handle, {
        id: "their-inner-file",
        folderId: "theirs-inner",
        uploadedBy: "leaving",
      });
      await insertMedia(handle, {
        id: "others-file-in-theirs",
        folderId: "others-inside-theirs",
        uploadedBy: "staying",
      });
      await insertMedia(handle, {
        id: "their-loose-file",
        folderId: null,
        uploadedBy: "leaving",
      });

      // The fixture control: every row the delete should touch really is
      // attributed to the leaving user, so a kept row below is kept by the
      // rule and not because nothing ever pointed at the user.
      const foldersBefore = shapeOf(
        await rowsById(handle, "media_folders"),
        "parentId",
        "createdBy"
      );
      expect(foldersBefore.theirs.owner).toBe("leaving");
      expect(foldersBefore["theirs-inner"].owner).toBe("leaving");
      const mediaBefore = shapeOf(
        await rowsById(handle, "media"),
        "folderId",
        "uploadedBy"
      );
      expect(mediaBefore["their-file"].owner).toBe("leaving");

      const { users } = getDialectTables(dialect);
      const writer = handle.adapter.getDrizzle() as unknown as {
        delete: (table: unknown) => {
          where: (condition: unknown) => Promise<unknown>;
        };
      };
      await writer.delete(users).where(eq(users.id, "leaving"));

      // The second control: the user really is gone, so the rows below
      // outlived a delete that happened.
      const remaining = (await handle.adapter.select("users", {
        where: { and: [{ column: "id", op: "=", value: "leaving" }] },
      })) as unknown[];
      expect(remaining).toHaveLength(0);

      // Every folder stays, in its place; only the leaving user's name goes.
      expect(
        shapeOf(
          await rowsById(handle, "media_folders"),
          "parentId",
          "createdBy"
        )
      ).toEqual({
        theirs: { parent: null, owner: null },
        "theirs-inner": { parent: "theirs", owner: null },
        "others-inside-theirs": { parent: "theirs", owner: "staying" },
        others: { parent: null, owner: "staying" },
      });
      // Every file stays, still filed where it was.
      expect(
        shapeOf(await rowsById(handle, "media"), "folderId", "uploadedBy")
      ).toEqual({
        "their-file": { parent: "theirs", owner: null },
        "their-inner-file": { parent: "theirs-inner", owner: null },
        "others-file-in-theirs": {
          parent: "others-inside-theirs",
          owner: "staying",
        },
        "their-loose-file": { parent: null, owner: null },
      });
    });
  }
);
