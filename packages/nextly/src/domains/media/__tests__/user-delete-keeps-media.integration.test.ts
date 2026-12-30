/**
 * Deleting a user through nextly keeps the files they uploaded and the folders
 * they made.
 *
 * This covers the application detach: `UserMutationService.deleteUser` empties
 * `uploaded_by` and `created_by` inside its own transaction, and records each
 * file's change as every other media change is recorded. The database's own
 * rules keep the rows on a path that skips this method; that is covered in
 * `user-row-delete-keeps-media-and-folders.integration.test.ts`.
 *
 * Run against every dialect the process is configured for, because the detach
 * is a transactional write and transactions are where the three dialects differ
 * most. A run with no server URL set covers SQLite only.
 */
import { afterEach, describe, expect, it } from "vitest";

import { UsersService } from "../../../services/users";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";

/** When the fixture rows claim to have been written. Deliberately long past. */
const STORED_AT = new Date("2020-01-01T00:00:00Z");

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/**
 * A media row written straight to the table, never through the upload path.
 *
 * An upload would run the local-storage adapter, which writes a real file into
 * `packages/nextly/public/uploads/` and adds a `.gitignore` beside it — neither
 * of which `destroy()` removes, so every run would leave the checkout dirtier
 * than it found it. Nothing here is about uploading; the row is the fixture.
 */
async function insertMediaOwnedBy(
  handle: TestNextly,
  uploaderId: string,
  id: string
): Promise<void> {
  await handle.adapter.insert("media", {
    id,
    filename: `${id}.pdf`,
    originalFilename: `${id}.pdf`,
    mimeType: "application/pdf",
    size: 1,
    url: `/uploads/${id}.pdf`,
    uploadedBy: uploaderId,
    uploadedAt: STORED_AT,
    // A fixed date in the past, so "the detach refreshed this" is a claim a
    // stalled timestamp fails. Stamping it with `new Date()` would leave the
    // before and after equal when nothing updates it, which any
    // greater-than-or-equal assertion accepts — a test that cannot fail.
    updatedAt: STORED_AT,
  });
}

/**
 * The stored row, straight from the table — not through a service.
 *
 * The adapter maps columns back to their FIELD names, so this reads
 * `uploadedBy` rather than the `uploaded_by` the column is called. Reading the
 * column name yields `undefined`, which is indistinguishable from a row that
 * never recorded an uploader — and would fail the control below while the
 * fixture was perfectly correct. It did, before this was fixed.
 */
async function readMediaRow(
  handle: TestNextly,
  mediaId: string
): Promise<{ id: string; uploadedBy: string | null } | undefined> {
  const rows = (await handle.adapter.select("media", {
    where: { and: [{ column: "id", op: "=", value: mediaId }] },
  })) as Array<{ id: string; uploadedBy?: string | null }>;
  const row = rows[0];
  return row ? { id: row.id, uploadedBy: row.uploadedBy ?? null } : undefined;
}

/** A folder row written straight to the table, at a fixed past time. */
async function insertFolderOwnedBy(
  handle: TestNextly,
  creatorId: string,
  id: string,
  parentId: string | null
): Promise<void> {
  await handle.adapter.insert("media_folders", {
    id,
    name: id,
    parentId,
    createdBy: creatorId,
    createdAt: STORED_AT,
    updatedAt: STORED_AT,
  });
}

/** The stored folder row, straight from the table, by field name. */
async function readFolderRow(
  handle: TestNextly,
  folderId: string
): Promise<
  | {
      parentId?: string | null;
      createdBy?: string | null;
      updatedAt?: Date | string;
    }
  | undefined
> {
  const rows = (await handle.adapter.select("media_folders", {
    where: { and: [{ column: "id", op: "=", value: folderId }] },
  })) as Array<{
    parentId?: string | null;
    createdBy?: string | null;
    updatedAt?: Date | string;
  }>;
  return rows[0];
}

describe.each(getConfiguredTestDialects())(
  "deleting a user, their uploads and their folders (%s)",
  (dialect: TestDialect) => {
    it("keeps the files and clears only the attribution", async () => {
      current = await createTestNextly({ dialect });
      const handle = current;

      await handle.adapter.insert("users", {
        id: "departing-1",
        email: "departing-1@test.local",
      });
      await insertMediaOwnedBy(handle, "departing-1", "kept-logo");

      // The fixture control, and it carries the test. If the row were not
      // stored against this user, deleting the user would leave it untouched
      // for a reason that has nothing to do with the detach under test, and the
      // assertion below would pass on a file no cascade could ever have
      // reached.
      const before = await readMediaRow(handle, "kept-logo");
      expect(before?.uploadedBy).toBe("departing-1");

      await handle.nextly.users.delete({ id: "departing-1" });

      // The second control: the user really is gone. A delete that silently
      // failed leaves the media row present for the wrong reason.
      const remainingUsers = (await handle.adapter.select("users", {
        where: { and: [{ column: "id", op: "=", value: "departing-1" }] },
      })) as unknown[];
      expect(remainingUsers).toHaveLength(0);

      const after = await readMediaRow(handle, "kept-logo");
      expect(after, "the file must outlive the account").toBeDefined();
      expect(after?.uploadedBy).toBeNull();
    });

    it("records the detach as a media change, not a silent write", async () => {
      // A detach IS a metadata change, and `updateMedia` emits two things for
      // any other one: a fresh `updatedAt` and a `media.updated` outbox row.
      // Without them a timestamp-based sync sees an unchanged row and media
      // subscribers are never told, so a downstream replica goes on serving the
      // attribution of an account that no longer exists — the erasure holding
      // on this side of the wire and not on the other.
      current = await createTestNextly({ dialect });
      const handle = current;

      await handle.adapter.insert("users", {
        id: "departing-3",
        email: "departing-3@test.local",
      });
      await insertMediaOwnedBy(handle, "departing-3", "evented");

      // The control on the timestamp assertion: the row really starts stamped
      // in the past, so a detach that does not touch it cannot pass below.
      const stampBefore = (
        (await handle.adapter.select("media", {
          where: { and: [{ column: "id", op: "=", value: "evented" }] },
        })) as Array<{ updatedAt: Date | string }>
      )[0]?.updatedAt;
      expect(new Date(stampBefore as string).getTime()).toBe(
        STORED_AT.getTime()
      );

      await handle.nextly.users.delete({ id: "departing-3" });

      const events = (await handle.adapter.select("nextly_events", {
        where: { and: [{ column: "type", op: "=", value: "media.updated" }] },
      })) as Array<{ type: string; resourceId?: string; actorType?: string }>;
      const detachEvent = events.find(event => event.resourceId === "evented");
      expect(
        detachEvent,
        "the detach must appear in the outbox as a media change"
      ).toBeDefined();

      // Attributed the way every canonical media write attributes an
      // uninitiated write. A null actor here would mean the same media change
      // reaches subscribers and the audit differently depending on whether it
      // came from an account deletion or from `updateMedia`.
      expect(detachEvent?.actorType).toBe("system");

      const stampAfter = (
        (await handle.adapter.select("media", {
          where: { and: [{ column: "id", op: "=", value: "evented" }] },
        })) as Array<{ updatedAt: Date | string }>
      )[0]?.updatedAt;
      // Strictly greater, against a fixed past stamp. Comparing against a
      // freshly-written one would be satisfied by a timestamp that never moved.
      expect(new Date(stampAfter as string).getTime()).toBeGreaterThan(
        STORED_AT.getTime()
      );
    });

    it("attributes an uninitiated detach to the system, not to nobody", async () => {
      // Driven through `userService.deleteUser(id)` with NO actor argument,
      // which is the path the Direct API does not take: it resolves an actor
      // before calling, so a test going through `nextly.users.delete` cannot
      // tell a normalised actor from a forwarded one — the assertion passes
      // either way and proves nothing. This is the internal path where the
      // actor is genuinely absent.
      current = await createTestNextly({ dialect });
      const handle = current;

      await handle.adapter.insert("users", {
        id: "departing-4",
        email: "departing-4@test.local",
      });
      await insertMediaOwnedBy(handle, "departing-4", "unattributed");

      // Constructed the way an internal caller does, and called with no actor
      // argument at all — `deleteUser(userId, actor?)` leaves it undefined.
      const users = new UsersService(handle.adapter, console as never);
      await users.deleteUser("departing-4");

      const events = (await handle.adapter.select("nextly_events", {
        where: { and: [{ column: "type", op: "=", value: "media.updated" }] },
      })) as Array<{ resourceId?: string; actorType?: string | null }>;
      const detachEvent = events.find(
        event => event.resourceId === "unattributed"
      );

      // The control: the detach happened at all on this path.
      expect(detachEvent, "the detach must be recorded").toBeDefined();

      // The envelope keeps a null actor null — it applies no system default —
      // so without normalisation at the call site the same media change is
      // attributed to nobody here and to `system` through `updateMedia`.
      expect(detachEvent?.actorType).toBe("system");
    });

    it("leaves another account's files attributed", async () => {
      current = await createTestNextly({ dialect });
      const handle = current;

      for (const id of ["departing-2", "staying-2"]) {
        await handle.adapter.insert("users", {
          id,
          email: `${id}@test.local`,
        });
      }
      await insertMediaOwnedBy(handle, "departing-2", "theirs");
      await insertMediaOwnedBy(handle, "staying-2", "not-theirs");

      await handle.nextly.users.delete({ id: "departing-2" });

      // The detach is scoped by uploader. A `where` that lost its predicate
      // would still pass the test above — every file survives — while silently
      // stripping the attribution off the whole library.
      expect((await readMediaRow(handle, "theirs"))?.uploadedBy).toBeNull();
      expect((await readMediaRow(handle, "not-theirs"))?.uploadedBy).toBe(
        "staying-2"
      );
    });

    it("keeps the folders they made, and what is filed in them", async () => {
      current = await createTestNextly({ dialect });
      const handle = current;

      for (const id of ["departing-5", "staying-5"]) {
        await handle.adapter.insert("users", {
          id,
          email: `${id}@test.local`,
        });
      }
      // Another account's subfolder inside the departing account's folder:
      // the subfolder went with its parent before, whoever made it.
      await insertFolderOwnedBy(handle, "departing-5", "their-folder", null);
      await insertFolderOwnedBy(
        handle,
        "staying-5",
        "inner-folder",
        "their-folder"
      );
      await handle.adapter.insert("media", {
        id: "filed",
        filename: "filed.pdf",
        originalFilename: "filed.pdf",
        mimeType: "application/pdf",
        size: 1,
        url: "/uploads/filed.pdf",
        folderId: "inner-folder",
        uploadedBy: "staying-5",
        uploadedAt: STORED_AT,
        updatedAt: STORED_AT,
      });

      // The fixture control: the folder really is the departing account's.
      expect((await readFolderRow(handle, "their-folder"))?.createdBy).toBe(
        "departing-5"
      );

      await handle.nextly.users.delete({ id: "departing-5" });

      const theirs = await readFolderRow(handle, "their-folder");
      expect(theirs, "the folder must outlive the account").toBeDefined();
      expect(theirs?.createdBy).toBeNull();
      // Refreshed, against a fixed past stamp: the creator changing is a
      // change to the folder.
      expect(new Date(theirs?.updatedAt as string).getTime()).toBeGreaterThan(
        STORED_AT.getTime()
      );

      const inner = await readFolderRow(handle, "inner-folder");
      expect(inner?.parentId).toBe("their-folder");
      expect(inner?.createdBy).toBe("staying-5");

      const filed = (await handle.adapter.select("media", {
        where: { and: [{ column: "id", op: "=", value: "filed" }] },
      })) as Array<{ folderId?: string | null }>;
      expect(filed[0]?.folderId).toBe("inner-folder");
    });
  }
);
