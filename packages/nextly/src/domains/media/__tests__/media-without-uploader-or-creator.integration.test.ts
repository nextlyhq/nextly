/**
 * A media item with no uploader, and a folder with no creator, read as such
 * through the Direct API and the admin's REST routes.
 *
 * Both arise from a deleted user, whose uploads and folders now stay with
 * the uploader and creator emptied, and a folder also arises from a write
 * made with no signed-in user, which records no creator. A read that joined
 * the user, or assumed one, would drop such an item or fail on it; each read
 * here finds the item and answers it without one.
 *
 * The user row is deleted straight through Drizzle, as a raw statement would
 * delete it, so it is the database's rule that empties the columns here.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { createMediaHandlers } from "../../../api/media-handlers";
import { getDialectTables } from "../../../database/index";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";

type Doc = Record<string, unknown>;

const STORED_AT = new Date("2020-01-01T00:00:00Z");

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** One read of the admin's media routes, as the admin sends it. */
async function read(path: string[]): Promise<Doc> {
  const handlers = createMediaHandlers({ requireAuth: false });
  const res = await handlers.GET(
    new Request(`http://localhost/admin/api/media/${path.join("/")}`),
    { params: Promise.resolve({ path }) }
  );
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as Doc;
}

/** The entry with this id in a list read back, or undefined. */
function entry(list: unknown, id: string): Doc | undefined {
  return (list as Doc[]).find(item => item.id === id);
}

/**
 * A user who made a folder and filed a file in it, then deleted straight
 * through Drizzle. Returns once the row is gone.
 */
async function folderAndFileOfADeletedUser(
  handle: TestNextly,
  dialect: TestDialect
): Promise<void> {
  await handle.adapter.insert("users", {
    id: "gone",
    email: "gone@test.local",
  });
  await handle.adapter.insert("media_folders", {
    id: "kept-folder",
    name: "Kept folder",
    parentId: null,
    createdBy: "gone",
    createdAt: STORED_AT,
    updatedAt: STORED_AT,
  });
  await handle.adapter.insert("media", {
    id: "kept-file",
    filename: "kept-file.pdf",
    originalFilename: "kept-file.pdf",
    mimeType: "application/pdf",
    size: 1,
    url: "/uploads/kept-file.pdf",
    folderId: "kept-folder",
    uploadedBy: "gone",
    uploadedAt: STORED_AT,
    updatedAt: STORED_AT,
  });

  const { users } = getDialectTables(dialect);
  const writer = handle.adapter.getDrizzle() as unknown as {
    delete: (table: unknown) => {
      where: (condition: unknown) => Promise<unknown>;
    };
  };
  await writer.delete(users).where(eq(users.id, "gone"));
}

describe.each(getConfiguredTestDialects())(
  "media and folders with no user behind them (%s)",
  (dialect: TestDialect) => {
    it("reads a deleted user's file and folder through the Direct API", async () => {
      current = await createTestNextly({ dialect });
      const handle = current;
      await folderAndFileOfADeletedUser(handle, dialect);

      const listed = await handle.nextly.media.find({ overrideAccess: true });
      const file = entry(listed.items, "kept-file");
      expect(file, "the file must be listed").toBeDefined();
      expect(file?.uploadedBy).toBeNull();
      expect(file?.folderId).toBe("kept-folder");

      const byId = await handle.nextly.media.findByID({
        id: "kept-file",
        overrideAccess: true,
      });
      expect(byId?.uploadedBy).toBeNull();

      const roots = await handle.nextly.media.folders.list({
        overrideAccess: true,
      });
      const folder = entry(roots, "kept-folder");
      expect(folder, "the folder must be listed").toBeDefined();
      expect(folder?.createdBy).toBeNull();
    });

    it("reads a deleted user's file and folder through the REST routes", async () => {
      current = await createTestNextly({ dialect });
      const handle = current;
      await folderAndFileOfADeletedUser(handle, dialect);

      const list = await read([]);
      const file = entry(list.items, "kept-file");
      expect(file, "the file must be listed").toBeDefined();
      expect(file?.uploadedBy).toBeNull();

      expect((await read(["kept-file"])).uploadedBy).toBeNull();

      const folders = await read(["folders"]);
      const folder = entry(folders.folders, "kept-folder");
      expect(folder, "the folder must be listed").toBeDefined();
      expect(folder?.createdBy).toBeNull();

      expect((await read(["folders", "kept-folder"])).createdBy).toBeNull();
    });

    it("records no creator for a folder made with no signed-in user", async () => {
      current = await createTestNextly({ dialect });
      const handle = current;

      // A trusted call names no user. The folder used to be recorded under
      // "anonymous", a user no row holds, which the creator's foreign key
      // refuses wherever foreign keys are enforced.
      const made = await handle.nextly.media.folders.create({
        name: "Made by the site",
        overrideAccess: true,
      });
      expect(made.createdBy).toBeNull();

      const stored = (await handle.adapter.select("media_folders", {
        where: { and: [{ column: "id", op: "=", value: made.id }] },
      })) as Array<{ createdBy?: string | null }>;
      // Read from the table, so a create that answered null while storing a
      // stand-in id cannot pass.
      expect(stored).toHaveLength(1);
      expect(stored[0]?.createdBy ?? null).toBeNull();
    });
  }
);
