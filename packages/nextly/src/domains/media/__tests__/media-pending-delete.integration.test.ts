/**
 * A media delete that can be undone, on every dialect, over the admin's
 * media routes:
 *
 * - a deleted item leaves every library read at once (the list, a folder, a
 *   search, both views) and every count beside them, which keep agreeing
 *   with the lists;
 * - Undo brings it back whole: the same row, its files, its folder and its
 *   usage;
 * - once the window has passed it is deleted with its files, by any instance,
 *   a fresh one included, and by the next library read;
 * - Undo racing the finaliser, and two finalisers, each settle on exactly
 *   one outcome, and an undone item is never deleted later;
 * - Undo after the deadline is refused even before anything has finished
 *   the delete, and the finaliser then deletes the item;
 * - a batch is marked whole or not at all;
 * - both halves need the delete permission, checked before any mark is
 *   written;
 * - a delete's own timer stops with the instance that armed it.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  _resetLibrarySweepForTests,
  createMediaHandlers,
} from "../../../api/media-handlers";
import { defineCollection, text, upload } from "../../../config";
import { container } from "../../../di/container";
import {
  getNextlyLogger,
  setNextlyLogger,
} from "../../../observability/logger";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { MEDIA_USAGE_TABLE } from "../../../schemas/media-usage/table-name";
import { ServiceContainer } from "../../../services/index";
import { MediaService as LegacyMediaService } from "../../../services/media";
import { MediaFolderService } from "../../../services/media-folder";
import {
  PNG_1X1,
  pdfDocument,
} from "../../../services/upload-validation/__tests__/format-fixtures";
import { getMediaStorage } from "../../../storage/storage";
import type { JobRegistry } from "../../jobs/job-registry";
import { runJobNow } from "../../jobs/jobs-runner";
import { seedPlainAuthor } from "../../releases/__tests__/helpers/live-author";
import { MEDIA_FINALIZE_DELETES_JOB } from "../finalize-deletes-job";
import {
  PENDING_DELETE_WINDOW_MS,
  PendingMediaDeletes,
  pendingDeleteKey,
  removingKey,
  type PendingDeleteDb,
  type PendingDeleteDeps,
} from "../pending-delete";
import { storedFilesOf, type MediaFilesRecord } from "../stored-files";

type Doc = Record<string, unknown>;

/** The ids of these seeded grants, seeding the system ones first. */
async function grantIds(t: TestNextly, slugs: string[]): Promise<string[]> {
  const nextly = t.nextly as unknown as {
    permissions: {
      find: (a: { page: number; limit: number }) => Promise<{
        items: { id: string; slug: string }[];
        meta: { hasNext: boolean };
      }>;
    };
  };
  await (
    t.getService("permissionSeedService") as {
      seedSystemPermissions: () => Promise<unknown>;
    }
  ).seedSystemPermissions();
  const seeded: { id: string; slug: string }[] = [];
  for (let page = 1; ; page += 1) {
    const listed = await nextly.permissions.find({ page, limit: 100 });
    seeded.push(...listed.items);
    if (!listed.meta.hasNext) break;
  }
  return slugs.map(slug => {
    const found = seeded.find(p => p.slug === slug);
    expect(found, `\`${slug}\` must be seeded`).toBeDefined();
    return found!.id;
  });
}

/** An API key of a role holding exactly these grants, for a plain user. */
async function keyWith(t: TestNextly, grants: string[]): Promise<string> {
  const userId = await seedPlainAuthor(t);
  const slug = `pending-${randomUUID().slice(0, 8)}`;
  const role = await (
    t.nextly as unknown as {
      roles: {
        create: (a: { data: Record<string, unknown> }) => Promise<{
          item: { id: string };
        }>;
      };
    }
  ).roles.create({
    data: { name: slug, slug, permissionIds: await grantIds(t, grants) },
  });
  await new ServiceContainer(t.adapter).userRoles.assignRoleToUser(
    userId,
    role.item.id
  );
  const apiKeys = t.getService("apiKeyService") as unknown as {
    createApiKey: (
      userId: string,
      input: {
        name: string;
        tokenType: string;
        roleId?: string;
        expiresIn: string;
      }
    ) => Promise<{ key: string }>;
  };
  const { key } = await apiKeys.createApiKey(userId, {
    name: slug,
    tokenType: "role-based",
    roleId: role.item.id,
    expiresIn: "unlimited",
  });
  return key;
}

/** One call to the admin's media routes as the holder of `key`. */
async function api(
  key: string,
  method: "GET" | "POST" | "DELETE",
  path: string[],
  options: { query?: string; body?: unknown } = {}
): Promise<{ status: number; json: Doc }> {
  const handlers = createMediaHandlers({ requireAuth: true });
  const res = await handlers[method](
    new Request(
      `http://localhost/admin/api/media/${path.join("/")}${options.query ?? ""}`,
      {
        method,
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
      }
    ),
    { params: Promise.resolve({ path }) }
  );
  return { status: res.status, json: (await res.json()) as Doc };
}

describe.each(getConfiguredTestDialects())(
  "a media delete that can be undone (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let editor: string;
    let folderId: string;

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        collections: [
          defineCollection({
            slug: "pendingposts",
            fields: [
              text({ name: "title" }),
              upload({ name: "cover", relationTo: "media" }),
            ],
          }),
        ],
      });
      editor = await keyWith(t, ["read-media", "delete-media"]);
      folderId = randomUUID();
      await t.adapter.insert("media_folders", {
        id: folderId,
        name: "Kept",
        createdBy: await seedPlainAuthor(t),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    });

    afterAll(async () => {
      await t?.destroy();
    });

    /** A fresh image with no alt text, in the folder, used by a post. */
    async function usedImage(): Promise<{ id: string; postId: string }> {
      const uploaded = await t.nextly.media.upload({
        file: {
          data: PNG_1X1,
          name: `pending-${randomUUID().slice(0, 6)}.png`,
          mimetype: "image/png",
          size: PNG_1X1.length,
        },
        folder: folderId,
      });
      const created = await t
        .getService("collectionsHandler")
        .createEntry(
          { collectionName: "pendingposts", overrideAccess: true },
          { title: "Uses it", cover: uploaded.id }
        );
      return {
        id: uploaded.id,
        postId: String((created.data as { id?: unknown }).id),
      };
    }

    /** A fresh document nothing uses, in no folder. */
    async function unusedFile(): Promise<string> {
      const data = pdfDocument(randomUUID());
      const uploaded = await t.nextly.media.upload({
        file: {
          data,
          name: `pending-${randomUUID().slice(0, 6)}.pdf`,
          mimetype: "application/pdf",
          size: data.length,
        },
      });
      return uploaded.id;
    }

    async function row(id: string): Promise<Doc | undefined> {
      const rows = await t.adapter.select<Doc>("media", {
        where: { and: [{ column: "id", op: "=", value: id }] },
      });
      return rows[0];
    }

    async function usageRows(id: string): Promise<number> {
      const rows = await t.adapter.select<Doc>(MEDIA_USAGE_TABLE, {
        where: { and: [{ column: "mediaId", op: "=", value: id }] },
      });
      return rows.length;
    }

    async function filesOf(id: string): Promise<boolean[]> {
      const found = await row(id);
      const paths = [found?.filename].filter(
        (path): path is string => typeof path === "string"
      );
      return Promise.all(
        paths.map(path => getMediaStorage().exists(path, "media"))
      );
    }

    /** What every library read says, as the ids each lists and each count. */
    async function libraryView(): Promise<{
      list: string[];
      folder: string[];
      missingAlt: string[];
      unused: string[];
      search: string[];
      counts: Doc;
      totals: Record<string, number>;
    }> {
      const ids = (r: { json: Doc }) =>
        ((r.json.items ?? (r.json.files as Doc[])) as Doc[]).map(item =>
          String(item.id)
        );
      const total = (r: { json: Doc }) =>
        Number((r.json.meta as { total: number }).total);
      const list = await api(editor, "GET", [], { query: "?limit=100" });
      const folder = await api(
        editor,
        "GET",
        ["folders", folderId, "contents"],
        {
          query: "?limit=100",
        }
      );
      const missingAlt = await api(editor, "GET", [], {
        query: "?limit=100&view=missing-alt",
      });
      const unused = await api(editor, "GET", [], {
        query: "?limit=100&view=unused",
      });
      const search = await api(editor, "GET", [], {
        query: "?limit=100&search=pending-",
      });
      const counts = await api(editor, "GET", ["counts"]);
      return {
        list: ids(list),
        folder: ids(folder),
        missingAlt: ids(missingAlt),
        unused: ids(unused),
        search: ids(search),
        counts: counts.json,
        totals: {
          list: total(list),
          folder: total(folder),
          missingAlt: total(missingAlt),
          unused: total(unused),
        },
      };
    }

    /** The booted media delete and file removal, as the routes use them. */
    function mediaDeletes(): Pick<
      PendingDeleteDeps,
      "db" | "deleteItem" | "removeFiles"
    > {
      const media = t.getService("mediaService");
      return {
        db: t.adapter,
        deleteItem: (id, actor, claim) => media.delete(id, {}, actor, claim),
        removeFiles: (id, files) => media.removeFilesOfDeleted(id, files),
      };
    }

    /** A finaliser on its own, as a fresh process would build one. */
    function freshFinaliser(
      laterBy = PENDING_DELETE_WINDOW_MS + 1_000,
      onDelete: (id: string) => void = () => undefined
    ): PendingMediaDeletes {
      return new PendingMediaDeletes({
        ...mediaDeletes(),
        // Told of each delete whose mark it took.
        deleteItem: async (id, actor, claim) => {
          await t
            .getService("mediaService")
            .delete(id, {}, actor, async (tx, found) => {
              const taken = await claim(tx, found);
              if (taken) onDelete(id);
              return taken;
            });
        },
        now: () => new Date(Date.now() + laterBy),
      });
    }

    // First, so no other delete's timer runs while this one is waited for.
    it("finishes every item of a delete larger than one sweep from that delete's own timer, rows and files", async () => {
      const files: Array<{ id: string; filename: string }> = [];
      for (let made = 0; made < 60; made += 1) {
        const id = await unusedFile();
        files.push({ id, filename: String((await row(id))?.filename) });
      }
      const ids = files.map(file => file.id);
      const deleted = await api(editor, "POST", ["deletions"], {
        body: { ids },
      });
      expect(deleted.status).toBe(200);

      // No library read runs meanwhile: only the delete's timer finishes it.
      const left = async () =>
        (
          await t.adapter.select<Doc>("media", {
            columns: ["id"],
            where: { and: [{ column: "id", op: "IN", value: ids }] },
          })
        ).length;
      const stillStored = async () =>
        (
          await Promise.all(
            files.map(file => getMediaStorage().exists(file.filename, "media"))
          )
        ).filter(Boolean).length;
      // The end state, rows and files both: a delete removes an item's files
      // after its row, so the last files can still be going once every row
      // is gone.
      await expect
        .poll(
          async () => ({ rows: await left(), files: await stillStored() }),
          {
            timeout: PENDING_DELETE_WINDOW_MS + 15_000,
            interval: 500,
          }
        )
        .toEqual({ rows: 0, files: 0 });
      const stored = await Promise.all(
        files.map(file => getMediaStorage().exists(file.filename, "media"))
      );
      expect(stored.filter(Boolean)).toEqual([]);
    }, 90_000);

    // The worker that took a delete can be gone before its window ends (a
    // serverless function, a restart), and no one may read the library
    // after. The job the delete queued finishes it on the next jobs run.
    it("finishes a delete through the job it queued, with no timer and no library read", async () => {
      const image = await usedImage();
      const filename = String((await row(image.id))?.filename);
      const deleted = await api(editor, "POST", ["deletions"], {
        body: { ids: [image.id] },
      });
      expect(deleted.status).toBe(200);
      const deadline = Date.parse(String(deleted.json.markedDeleteAfter));

      // The job, queued with the mark, to run at the window's end.
      const jobs = (
        await t.adapter.select<Doc>("nextly_jobs", {
          where: {
            and: [
              {
                column: "slug",
                op: "=",
                value: MEDIA_FINALIZE_DELETES_JOB,
              },
            ],
          },
        })
      ).filter(job =>
        (typeof job.input === "string"
          ? job.input
          : JSON.stringify(job.input)
        ).includes(image.id)
      );
      expect(jobs).toHaveLength(1);
      const jobId = String(jobs[0]!.id);
      const registry = container.get<JobRegistry>("jobRegistry");

      // Before the deadline the job is not due, and the item stays.
      const early = await runJobNow(t.adapter, registry, jobId, {
        now: () => new Date(deadline - 2_000),
      });
      expect(early.claimed).toBe(0);
      expect(await row(image.id)).toBeDefined();

      // A run after it finishes the delete: the row, its files and its usage.
      const run = await runJobNow(t.adapter, registry, jobId, {
        now: () => new Date(deadline + 1_000),
      });
      expect(run.claimed).toBe(1);
      expect(await row(image.id)).toBeUndefined();
      expect(await getMediaStorage().exists(filename, "media")).toBe(false);
      expect(await usageRows(image.id)).toBe(0);
      const [settled] = await t.adapter.select<Doc>("nextly_jobs", {
        where: { and: [{ column: "id", op: "=", value: jobId }] },
      });
      expect(settled?.state).toBe("done");
    });

    /** The finalising job a delete of `id` queued, and when it is due. */
    async function queuedJob(
      id: string,
      deleted: { json: Doc }
    ): Promise<{ jobId: string; deadline: number }> {
      const jobs = (
        await t.adapter.select<Doc>("nextly_jobs", {
          where: {
            and: [
              { column: "slug", op: "=", value: MEDIA_FINALIZE_DELETES_JOB },
            ],
          },
        })
      ).filter(job =>
        (typeof job.input === "string"
          ? job.input
          : JSON.stringify(job.input)
        ).includes(id)
      );
      expect(jobs).toHaveLength(1);
      return {
        jobId: String(jobs[0]!.id),
        deadline: Date.parse(String(deleted.json.markedDeleteAfter)),
      };
    }

    /** The `nextly_meta` rows a delete of `id` keeps: its mark, its removal. */
    async function deleteRecords(id: string): Promise<string[]> {
      const rows = await t.adapter.select<Doc>("nextly_meta", {
        columns: ["key"],
        where: {
          and: [
            {
              column: "key",
              op: "IN",
              value: [pendingDeleteKey(id), removingKey(id)],
            },
          ],
        },
      });
      return rows.map(found => String(found.key)).sort();
    }

    /** A promise that never settles: a worker stopped where it waits. */
    const stopsHere = (): Promise<never> => new Promise<never>(() => {});

    // A serverless worker can be stopped at any instant. Whatever it had
    // done, the job queued with the mark, run again, finishes the delete.
    it("finishes a delete whose worker stopped as it began to finalise, when the job runs", async () => {
      const file = await unusedFile();
      const filename = String((await row(file))?.filename);
      const deleted = await api(editor, "POST", ["deletions"], {
        body: { ids: [file] },
      });
      const { jobId, deadline } = await queuedJob(file, deleted);

      // Stopped as it set about deleting the item, its mark already read.
      void new PendingMediaDeletes({
        ...mediaDeletes(),
        deleteItem: stopsHere,
        now: () => new Date(deadline + 1_000),
      }).finalizeMarked([file]);
      await new Promise(resolve => setTimeout(resolve, 200));
      // Still out of the library while it waits to be finished.
      expect((await libraryView()).list).not.toContain(file);

      const run = await runJobNow(
        t.adapter,
        container.get<JobRegistry>("jobRegistry"),
        jobId,
        { now: () => new Date(deadline + 2_000) }
      );

      expect(run.claimed).toBe(1);
      expect(await row(file)).toBeUndefined();
      expect(await getMediaStorage().exists(filename, "media")).toBe(false);
      expect(await deleteRecords(file)).toEqual([]);
    });

    it("keeps the mark of a delete whose transaction stopped before it committed", async () => {
      const file = await unusedFile();
      const deleted = await api(editor, "POST", ["deletions"], {
        body: { ids: [file] },
      });
      const { deadline } = await queuedJob(file, deleted);
      const media = t.getService("mediaService");

      // The mark taken and the files recorded, then the transaction fails.
      const answered = await new PendingMediaDeletes({
        ...mediaDeletes(),
        deleteItem: (id, actor, claim) =>
          media.delete(id, {}, actor, async (tx, found) => {
            await claim(tx, found);
            throw new Error("worker stopped");
          }),
        now: () => new Date(deadline + 1_000),
      }).finalizeMarked([file]);

      expect(answered).toEqual([]);
      expect(await row(file)).toBeDefined();
      expect(await deleteRecords(file)).toEqual([pendingDeleteKey(file)]);
      // POSITIVE CONTROL: the mark left is one the next attempt finishes.
      expect(await freshFinaliser().finalizeMarked([file])).toEqual([file]);
      expect(await row(file)).toBeUndefined();
    });

    it("removes the files of a delete whose worker stopped after its row went, when the job runs", async () => {
      const file = await unusedFile();
      const filename = String((await row(file))?.filename);
      const deleted = await api(editor, "POST", ["deletions"], {
        body: { ids: [file] },
      });
      const { jobId, deadline } = await queuedJob(file, deleted);
      const media = t.getService("mediaService");

      // The row gone and committed, then stopped before any file went.
      void new PendingMediaDeletes({
        ...mediaDeletes(),
        deleteItem: async (id, actor, claim) => {
          await media.delete(id, {}, actor, claim);
          return stopsHere();
        },
        now: () => new Date(deadline + 1_000),
      }).finalizeMarked([file]);
      await expect.poll(async () => Boolean(await row(file))).toBe(false);
      expect(await getMediaStorage().exists(filename, "media")).toBe(true);
      expect(await deleteRecords(file)).toEqual([removingKey(file)]);

      const run = await runJobNow(
        t.adapter,
        container.get<JobRegistry>("jobRegistry"),
        jobId,
        { now: () => new Date(deadline + 2_000) }
      );

      expect(run.claimed).toBe(1);
      expect(await getMediaStorage().exists(filename, "media")).toBe(false);
      expect(await deleteRecords(file)).toEqual([]);
      const [settled] = await t.adapter.select<Doc>("nextly_jobs", {
        where: { and: [{ column: "id", op: "=", value: jobId }] },
      });
      expect(settled?.state).toBe("done");
    });

    it("removes an image's admin thumbnails with its other files, when the job runs after a worker stopped", async () => {
      const data = await sharp({
        create: { width: 640, height: 400, channels: 3, background: "#2a5fc4" },
      })
        .png()
        .toBuffer();
      const uploaded = await t.nextly.media.upload({
        file: {
          data,
          name: `pending-${randomUUID().slice(0, 6)}.png`,
          mimetype: "image/png",
          size: data.length,
        },
      });
      const image = uploaded.id;
      const stored = storedFilesOf(
        (await row(image)) as unknown as MediaFilesRecord
      ).paths;
      // The original, its 480 px thumbnail and its two admin thumbnails.
      expect(stored).toHaveLength(4);
      expect(stored.filter(path => /-thumb_(96|320)_/.test(path))).toHaveLength(
        2
      );
      for (const path of stored) {
        expect(await getMediaStorage().exists(path, "media")).toBe(true);
      }
      const deleted = await api(editor, "POST", ["deletions"], {
        body: { ids: [image] },
      });
      const { jobId, deadline } = await queuedJob(image, deleted);
      const media = t.getService("mediaService");

      // The row gone and committed, then stopped before any file went.
      void new PendingMediaDeletes({
        ...mediaDeletes(),
        deleteItem: async (id, actor, claim) => {
          await media.delete(id, {}, actor, claim);
          return stopsHere();
        },
        now: () => new Date(deadline + 1_000),
      }).finalizeMarked([image]);
      await expect.poll(async () => Boolean(await row(image))).toBe(false);
      for (const path of stored) {
        expect(await getMediaStorage().exists(path, "media")).toBe(true);
      }

      await runJobNow(
        t.adapter,
        container.get<JobRegistry>("jobRegistry"),
        jobId,
        { now: () => new Date(deadline + 2_000) }
      );

      for (const path of stored) {
        expect(await getMediaStorage().exists(path, "media")).toBe(false);
      }
      expect(await deleteRecords(image)).toEqual([]);
    });

    // Storage that refuses a delete leaves a file behind: the record of it
    // must stay, so the job tries again rather than forgetting the file.
    it("keeps the record of a file storage could not remove, and the job removes it once it can", async () => {
      const file = await unusedFile();
      const filename = String((await row(file))?.filename);
      const deleted = await api(editor, "POST", ["deletions"], {
        body: { ids: [file] },
      });
      const { jobId, deadline } = await queuedJob(file, deleted);
      const storage = getMediaStorage();
      const refusing = vi
        .spyOn(storage, "delete")
        .mockRejectedValue(new Error("the bucket refused the delete"));
      try {
        const finished = await new PendingMediaDeletes({
          ...mediaDeletes(),
          now: () => new Date(deadline + 1_000),
        }).finalizeMarked([file]);

        expect(finished).toEqual([file]);
        expect(refusing).toHaveBeenCalled();
      } finally {
        refusing.mockRestore();
      }
      expect(await row(file)).toBeUndefined();
      expect(await storage.exists(filename, "media")).toBe(true);
      expect(await deleteRecords(file)).toEqual([removingKey(file)]);

      // The job, run once storage takes deletes again, removes the file.
      const run = await runJobNow(
        t.adapter,
        container.get<JobRegistry>("jobRegistry"),
        jobId,
        { now: () => new Date(deadline + 2_000) }
      );

      expect(run.claimed).toBe(1);
      expect(await storage.exists(filename, "media")).toBe(false);
      expect(await deleteRecords(file)).toEqual([]);
    });

    it("lets a job delivered again after its delete finished do nothing", async () => {
      const file = await unusedFile();
      const deleted = await api(editor, "POST", ["deletions"], {
        body: { ids: [file] },
      });
      const { deadline } = await queuedJob(file, deleted);
      const later = () => new Date(deadline + 1_000);
      const removed: string[] = [];
      const counted = (): PendingMediaDeletes => {
        const deps = mediaDeletes();
        return new PendingMediaDeletes({
          ...deps,
          removeFiles: async (id, files) => {
            removed.push(id);
            return deps.removeFiles(id, files);
          },
          now: later,
        });
      };
      expect(await counted().finalizeMarked([file])).toEqual([file]);
      expect(removed).toEqual([file]);

      // Delivered again: nothing to take, nothing to remove, nothing left.
      expect(await counted().finalizeMarked([file])).toEqual([]);
      expect(await counted().dueAmong([file])).toEqual([]);
      expect(removed).toEqual([file]);
      expect(await deleteRecords(file)).toEqual([]);
    });

    it("lets the job of a delete that was undone finish nothing", async () => {
      const file = await unusedFile();
      const deleted = await api(editor, "POST", ["deletions"], {
        body: { ids: [file] },
      });
      await api(editor, "POST", ["deletions", "undo"], {
        body: { ids: [file] },
      });
      const deadline = Date.parse(String(deleted.json.markedDeleteAfter));
      const job = (
        await t.adapter.select<Doc>("nextly_jobs", {
          where: {
            and: [
              {
                column: "slug",
                op: "=",
                value: MEDIA_FINALIZE_DELETES_JOB,
              },
            ],
          },
        })
      ).find(found =>
        (typeof found.input === "string"
          ? found.input
          : JSON.stringify(found.input)
        ).includes(file)
      );

      const run = await runJobNow(
        t.adapter,
        container.get<JobRegistry>("jobRegistry"),
        String(job?.id),
        { now: () => new Date(deadline + 1_000) }
      );

      expect(run.claimed).toBe(1);
      expect(await row(file)).toBeDefined();
    });

    it("finishes a delete of an item already marked by that mark's deadline, not a fresh window", async () => {
      const file = await unusedFile();
      // Marked by a delete whose timer went with its process, nine seconds
      // into its window.
      await t.adapter.insert("nextly_meta", {
        key: pendingDeleteKey(file),
        value: JSON.stringify({}),
        updated_at: new Date(Date.now() - PENDING_DELETE_WINDOW_MS + 1_000),
      });

      const deleted = await api(editor, "POST", ["deletions"], {
        body: { ids: [file] },
      });
      expect(deleted.status).toBe(200);

      // Well before a fresh window could end, with no library read.
      await expect
        .poll(async () => Boolean(await row(file)), {
          timeout: 5_000,
          interval: 250,
        })
        .toBe(false);
      // The answer said this delete marked nothing itself.
      expect(deleted.json).toMatchObject({ ids: [file], marked: [] });
    }, 30_000);

    it("finishes an item marked later than the earliest at its own deadline", async () => {
      const standing = await unusedFile();
      const fresh = await unusedFile();
      // One item marked nine seconds into its window, by a delete whose
      // timer went with its process.
      await t.adapter.insert("nextly_meta", {
        key: pendingDeleteKey(standing),
        value: JSON.stringify({}),
        updated_at: new Date(Date.now() - PENDING_DELETE_WINDOW_MS + 1_000),
      });

      // Answered with the earlier deadline; the fresh item is due later.
      const deleted = await api(editor, "POST", ["deletions"], {
        body: { ids: [standing, fresh] },
      });
      expect(deleted.status).toBe(200);

      // No library read: only the delete's timers finish them.
      await expect
        .poll(async () => Boolean(await row(standing)), {
          timeout: 5_000,
          interval: 250,
        })
        .toBe(false);
      await expect
        .poll(async () => Boolean(await row(fresh)), {
          timeout: PENDING_DELETE_WINDOW_MS + 6_000,
          interval: 500,
        })
        .toBe(false);
    }, 45_000);

    it("says which items a delete marked itself", async () => {
      const files = [await unusedFile(), await unusedFile()];
      const first = await api(editor, "POST", ["deletions"], {
        body: { ids: [files[0]] },
      });
      const second = await api(editor, "POST", ["deletions"], {
        body: { ids: files },
      });
      expect(first.json).toMatchObject({ marked: [files[0]] });
      expect(second.json).toMatchObject({ ids: files, marked: [files[1]] });
      // And when those go, apart from any an earlier delete marked.
      expect(typeof second.json.markedDeleteAfter).toBe("string");
      await api(editor, "POST", ["deletions", "undo"], {
        body: { ids: files },
      });
    });

    it("answers a delete of an item already marked with the standing mark's deadline", async () => {
      const file = await unusedFile();
      // Whole seconds, which every dialect stores a mark's time in.
      const first = new Date(Math.floor(Date.now() / 1000) * 1000);
      const at = (time: Date) =>
        new PendingMediaDeletes({
          db: t.adapter,
          deleteItem: async () => undefined,
          removeFiles: async () => true,
          now: () => time,
        });

      const marked = await at(first).mark([file]);
      const again = await at(new Date(first.getTime() + 5_000)).mark([file]);

      const deadline = new Date(
        first.getTime() + PENDING_DELETE_WINDOW_MS
      ).toISOString();
      expect(marked.deleteAfter).toBe(deadline);
      expect(again.deleteAfter).toBe(deadline);
      await at(first).undo([file]);
    });

    it("answers when this delete's own items go, apart from an item an earlier delete marked", async () => {
      const [standing, fresh] = [await unusedFile(), await unusedFile()];
      // Whole seconds, which every dialect stores a mark's time in.
      const first = new Date(Math.floor(Date.now() / 1000) * 1000);
      const later = new Date(first.getTime() + 5_000);
      const at = (time: Date) =>
        new PendingMediaDeletes({
          db: t.adapter,
          deleteItem: async () => undefined,
          removeFiles: async () => true,
          now: () => time,
        });
      const after = (time: Date) =>
        new Date(time.getTime() + PENDING_DELETE_WINDOW_MS).toISOString();

      await at(first).mark([standing]);
      const both = await at(later).mark([standing, fresh]);
      const neither = await at(later).mark([standing, fresh]);

      expect(both.marked).toEqual([fresh]);
      // The whole request's earliest deadline is the standing mark's...
      expect(both.deleteAfter).toBe(after(first));
      // ...and this delete's own item goes a full window after it.
      expect(both.markedDeleteAfter).toBe(after(later));
      // A delete that marked nothing itself has no deadline of its own.
      expect(neither).toMatchObject({ marked: [], markedDeleteAfter: null });
      await at(later).undo([standing, fresh]);
    });

    it("undoes each item still inside its own window and says which had gone, when a batch's deadlines differ", async () => {
      const [early, late] = [await unusedFile(), await unusedFile()];
      const first = new Date(Math.floor(Date.now() / 1000) * 1000);
      const later = new Date(first.getTime() + 5_000);
      const at = (time: Date) =>
        new PendingMediaDeletes({
          db: t.adapter,
          deleteItem: async () => undefined,
          removeFiles: async () => true,
          now: () => time,
        });
      await at(first).mark([early]);
      await at(later).mark([late]);

      // One Undo, after the first window and inside the second.
      const undone = await at(
        new Date(first.getTime() + PENDING_DELETE_WINDOW_MS + 1_000)
      ).undo([early, late]);

      // Not all or none: the one still inside its window comes back.
      expect(undone).toEqual({ restored: [late], gone: [early] });
      const marks = await t.adapter.select<Doc>("nextly_meta", {
        where: {
          and: [
            {
              column: "key",
              op: "IN",
              value: [early, late].map(pendingDeleteKey),
            },
          ],
        },
      });
      expect(marks.map(mark => mark.key)).toEqual([pendingDeleteKey(early)]);
      // The first item's mark stays for the finaliser; taken back here so no
      // later case finds it due.
      await at(first).undo([early]);
    });

    it("undoes none of a batch when taking any one of its marks fails", async () => {
      const files = [
        await unusedFile(),
        await unusedFile(),
        await unusedFile(),
      ];
      await api(editor, "POST", ["deletions"], { body: { ids: files } });
      const failOn = pendingDeleteKey(files[2]!);
      type Where = Parameters<TestNextly["adapter"]["delete"]>[1];
      const names = (where: Where) =>
        JSON.stringify(where).includes(JSON.stringify(failOn));
      // The adapter, failing the third item's Undo whether it is taken on the
      // pool or inside a transaction.
      const failing = {
        select: t.adapter.select.bind(t.adapter),
        insert: t.adapter.insert.bind(t.adapter),
        delete: (table: string, where: Where) =>
          names(where)
            ? Promise.reject(new Error("the third Undo is refused"))
            : t.adapter.delete(table, where),
        transaction: (work: (tx: object) => Promise<unknown>) =>
          t.adapter.transaction(tx =>
            work(
              new Proxy(tx, {
                get(target, property, receiver) {
                  if (property === "delete") {
                    return (table: string, where: Where) =>
                      names(where)
                        ? Promise.reject(new Error("the third Undo is refused"))
                        : target.delete(table, where);
                  }
                  const value: unknown = Reflect.get(
                    target,
                    property,
                    receiver
                  );
                  return typeof value === "function"
                    ? value.bind(target)
                    : value;
                },
              })
            )
          ),
      } as unknown as PendingDeleteDb;
      const pending = new PendingMediaDeletes({
        db: failing,
        deleteItem: async () => undefined,
        removeFiles: async () => true,
      });

      await expect(pending.undo(files)).rejects.toThrow();

      // Every mark still stands, so none of the batch came back.
      const marks = await t.adapter.select<Doc>("nextly_meta", {
        where: {
          and: [
            { column: "key", op: "IN", value: files.map(pendingDeleteKey) },
          ],
        },
      });
      expect(marks).toHaveLength(3);
      // POSITIVE CONTROL: the same Undo, nothing failing, brings all back.
      const undone = await api(editor, "POST", ["deletions", "undo"], {
        body: { ids: files },
      });
      expect(undone.json).toMatchObject({ restored: files, gone: [] });
    });

    it("takes a deleted item out of every library read and count at once, and the counts agree with the lists", async () => {
      const image = await usedImage();
      const file = await unusedFile();
      const before = await libraryView();
      expect(before.list).toEqual(expect.arrayContaining([image.id, file]));
      expect(before.folder).toContain(image.id);
      expect(before.missingAlt).toContain(image.id);
      expect(before.unused).toContain(file);
      expect(before.search).toEqual(expect.arrayContaining([image.id, file]));

      const deleted = await api(editor, "POST", ["deletions"], {
        body: { ids: [image.id, file] },
      });
      expect(deleted.status).toBe(200);
      expect(deleted.json.ids).toEqual([image.id, file]);

      const after = await libraryView();
      for (const read of [
        after.list,
        after.folder,
        after.missingAlt,
        after.unused,
        after.search,
      ]) {
        expect(read).not.toContain(image.id);
        expect(read).not.toContain(file);
      }
      // Each count is the size of the list it stands for.
      expect(after.counts.all).toBe(after.totals.list);
      expect(after.counts.missingAltText).toBe(after.totals.missingAlt);
      expect(after.counts.unused).toBe(after.totals.unused);
      // A folder with nothing in it has no count, which reads as none.
      expect(
        (after.counts.folders as Record<string, number>)[folderId] ?? 0
      ).toBe(after.totals.folder);
      expect(after.totals.list).toBe(before.totals.list - 2);

      // The rows and files are still there, waiting for the window.
      expect(await row(image.id)).toBeDefined();
      expect(await filesOf(image.id)).toEqual([true]);
      await api(editor, "POST", ["deletions", "undo"], {
        body: { ids: [image.id, file] },
      });
    });

    it("brings an undone item back unchanged, in its folder, with its usage and its files", async () => {
      const image = await usedImage();
      const rowBefore = await row(image.id);
      expect(await usageRows(image.id)).toBe(1);

      await api(editor, "POST", ["deletions"], { body: { ids: [image.id] } });
      const undone = await api(editor, "POST", ["deletions", "undo"], {
        body: { ids: [image.id] },
      });

      expect(undone.status).toBe(200);
      expect(undone.json).toMatchObject({ restored: [image.id], gone: [] });
      expect(await row(image.id)).toEqual(rowBefore);
      expect(await usageRows(image.id)).toBe(1);
      expect(await filesOf(image.id)).toEqual([true]);
      expect((await libraryView()).folder).toContain(image.id);
      // An undone item is never deleted later, by anything.
      expect(await freshFinaliser().finalizeDue()).not.toContain(image.id);
      expect(await row(image.id)).toBeDefined();
    });

    it("deletes the item and its files once the window has passed, from a fresh instance", async () => {
      const image = await usedImage();
      const filename = String((await row(image.id))?.filename);
      await api(editor, "POST", ["deletions"], { body: { ids: [image.id] } });

      // Inside the window nothing is due.
      expect(await freshFinaliser(0).finalizeDue()).toEqual([]);
      expect(await row(image.id)).toBeDefined();

      expect(await freshFinaliser().finalizeDue()).toEqual([image.id]);
      expect(await row(image.id)).toBeUndefined();
      expect(await getMediaStorage().exists(filename, "media")).toBe(false);
      expect(await usageRows(image.id)).toBe(0);

      // Undo after the window says the item is gone.
      const late = await api(editor, "POST", ["deletions", "undo"], {
        body: { ids: [image.id] },
      });
      expect(late.json).toMatchObject({ restored: [], gone: [image.id] });
    });

    it("lets a library read start the background sweep, which finishes a delete whose window ended", async () => {
      const file = await unusedFile();
      // A mark written before the window, as a process that died mid-window
      // leaves it, and the job queued with it gave up on.
      await t.adapter.insert("nextly_meta", {
        key: pendingDeleteKey(file),
        value: JSON.stringify({}),
        updated_at: new Date(Date.now() - PENDING_DELETE_WINDOW_MS - 5_000),
      });
      expect(await row(file)).toBeDefined();
      _resetLibrarySweepForTests();

      const read = await api(editor, "GET", [], { query: "?limit=100" });

      expect(read.status).toBe(200);
      // Finished in the background, after the read answered.
      await expect.poll(() => row(file), { timeout: 15_000 }).toBeUndefined();
    });

    it("answers a library read while the background sweep is still running, and runs one sweep a minute", async () => {
      const file = await unusedFile();
      await t.adapter.insert("nextly_meta", {
        key: pendingDeleteKey(file),
        value: JSON.stringify({}),
        updated_at: new Date(Date.now() - PENDING_DELETE_WINDOW_MS - 5_000),
      });
      _resetLibrarySweepForTests();
      // The sweep, held: a read that waited for it would never answer.
      let release = () => {};
      const held = new Promise<void>(resolve => (release = resolve));
      const sweep = vi
        .spyOn(PendingMediaDeletes.prototype, "finalizeDue")
        .mockImplementation(async () => {
          await held;
          return [];
        });
      try {
        for (const path of [[], ["counts"]] as const) {
          const read = await api(editor, "GET", [...path], {
            query: path.length === 0 ? "?limit=100" : "",
          });
          expect(read.status).toBe(200);
          if (path.length === 0) {
            // Answered, and the marked item is left out of it all the same.
            const ids = ((read.json.items ?? []) as { id: string }[]).map(
              item => item.id
            );
            expect(ids).not.toContain(file);
          }
        }
        // Started by the first read, in the background, and only once for
        // the two reads.
        await expect.poll(() => sweep.mock.calls.length).toBe(1);
        // The mark the held sweep did not finish keeps the item out.
        expect(await row(file)).toBeDefined();
      } finally {
        release();
        sweep.mockRestore();
      }
    });

    it("refuses an Undo after the deadline though nothing has finished the delete, and the next finalise deletes the item", async () => {
      const file = await unusedFile();
      // Due, with no timer and no library read since to finish it.
      await t.adapter.insert("nextly_meta", {
        key: pendingDeleteKey(file),
        value: JSON.stringify({}),
        updated_at: new Date(Date.now() - PENDING_DELETE_WINDOW_MS - 5_000),
      });

      const late = await api(editor, "POST", ["deletions", "undo"], {
        body: { ids: [file] },
      });

      expect(late.status).toBe(200);
      expect(late.json).toMatchObject({ restored: [], gone: [file] });
      // The mark stands for the finaliser, which owns the item now.
      const marks = await t.adapter.select<Doc>("nextly_meta", {
        where: {
          and: [{ column: "key", op: "=", value: pendingDeleteKey(file) }],
        },
      });
      expect(marks).toHaveLength(1);
      expect(await freshFinaliser(0).finalizeDue()).toContain(file);
      expect(await row(file)).toBeUndefined();
    });

    // An item inside its Undo window is hidden from the folder's listing but
    // is still in it: the folder is not empty, and deleting it must neither
    // move the item to the library root (its folder going) nor delete it
    // before its deadline (the folder's contents going).
    it("refuses to delete a folder holding an item inside its Undo window, with or without its contents", async () => {
      const own = randomUUID();
      await t.adapter.insert("media_folders", {
        id: own,
        name: "Waiting",
        createdBy: await seedPlainAuthor(t),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const file = await unusedFile();
      await t.adapter.update(
        "media",
        { folderId: own },
        { and: [{ column: "id", op: "=", value: file }] }
      );
      await api(editor, "POST", ["deletions"], { body: { ids: [file] } });
      // As the folder's listing shows it: empty.
      const listed = await api(editor, "GET", ["folders", own, "contents"]);
      expect(
        ((listed.json.items ?? listed.json.files) as Doc[]).map(i => i.id)
      ).toEqual([]);

      const alone = await api(editor, "DELETE", ["folders", own]);
      const withContents = await api(editor, "DELETE", ["folders", own], {
        query: "?deleteContents=true",
      });

      expect(alone.status).toBe(409);
      expect(withContents.status).toBe(409);
      // Said to the person, so the admin can show why.
      expect(
        (withContents.json.error as { message?: string } | undefined)?.message
      ).toBe(
        "This folder holds items deleted moments ago that can still be brought back. Try again once their Undo has passed."
      );
      const folders = await t.adapter.select<Doc>("media_folders", {
        where: { and: [{ column: "id", op: "=", value: own }] },
      });
      expect(folders).toHaveLength(1);
      expect(await row(file)).toMatchObject({ folderId: own });
      // Undo brings it back where it was.
      const undone = await api(editor, "POST", ["deletions", "undo"], {
        body: { ids: [file] },
      });
      expect(undone.json).toMatchObject({ restored: [file] });
      expect(await row(file)).toMatchObject({ folderId: own });

      // POSITIVE CONTROL: once its item has gone, the folder deletes.
      await api(editor, "POST", ["deletions"], { body: { ids: [file] } });
      await freshFinaliser().finalizeMarked([file]);
      expect(await row(file)).toBeUndefined();
      expect((await api(editor, "DELETE", ["folders", own])).status).toBe(200);
    });

    /** A fresh folder holding one fresh unused file: their ids. */
    async function folderWithFile(): Promise<{ folder: string; file: string }> {
      const { folder, files } = await folderWithFiles(1);
      return { folder, file: files[0] };
    }

    async function folderExists(id: string): Promise<boolean> {
      const rows = await t.adapter.select<Doc>("media_folders", {
        where: { and: [{ column: "id", op: "=", value: id }] },
      });
      return rows.length === 1;
    }

    type FolderChecks = Record<
      "holdsPendingDeletes" | "refuseUndeletableFolder",
      (...args: unknown[]) => Promise<unknown>
    >;

    /**
     * Run `between` once, the next time a folder delete has made `check`
     * (one of its checks before it changes anything), right after the check
     * has answered: a deterministic point inside the delete.
     */
    function onceAfter(
      check: keyof FolderChecks,
      between: () => Promise<void>
    ): void {
      const prototype = MediaFolderService.prototype as unknown as FolderChecks;
      const original = prototype[check];
      vi.spyOn(prototype, check).mockImplementationOnce(async function (
        this: unknown,
        ...args: unknown[]
      ) {
        const answer = await original.apply(this, args);
        await between();
        return answer;
      });
    }

    // A delete that can be undone commits its mark after the folder delete
    // has looked for marks: the folder delete must still neither move the
    // item to the root (the folder going) nor delete it before its deadline
    // (the contents going).
    it("refuses a folder delete when an item in it is marked after the folder was checked, with or without its contents", async () => {
      for (const deleteContents of [false, true]) {
        const { folder, file } = await folderWithFile();
        // Marked once the check for marks has answered that there are none,
        // and before the listing of the folder's contents, which then shows
        // it empty.
        onceAfter("holdsPendingDeletes", async () => {
          const marked = await api(editor, "POST", ["deletions"], {
            body: { ids: [file] },
          });
          expect(marked.status).toBe(200);
        });

        const answer = await api(editor, "DELETE", ["folders", folder], {
          query: deleteContents ? "?deleteContents=true" : "",
        });

        expect(answer.status).toBe(409);
        expect(await folderExists(folder)).toBe(true);
        expect(await row(file)).toMatchObject({ folderId: folder });
        // Undo brings it back where it was.
        const undone = await api(editor, "POST", ["deletions", "undo"], {
          body: { ids: [file] },
        });
        expect(undone.json).toMatchObject({ restored: [file], gone: [] });
        expect(await row(file)).toMatchObject({ folderId: folder });
        // POSITIVE CONTROL: with nothing marked, the same delete goes.
        const again = await api(editor, "DELETE", ["folders", folder], {
          query: "?deleteContents=true",
        });
        expect(again.status).toBe(200);
        expect(await folderExists(folder)).toBe(false);
      }
    });

    // A mark whose transaction is still open when the folder delete starts:
    // it holds the item's row lock, and the folder delete, past its checks,
    // must wait for it and then see the mark. SQLite runs one writer at a
    // time, so no delete can start while the mark's transaction is open.
    it.skipIf(dialect === "sqlite")(
      "waits for a mark still being written, then refuses the folder delete with its contents",
      async () => {
        const { folder, file } = await folderWithFile();
        let entered!: () => void;
        const inMark = new Promise<void>(resolve => (entered = resolve));
        let release!: () => void;
        const released = new Promise<void>(resolve => (release = resolve));
        // The mark's transaction, held open once its row lock is taken and
        // its mark written.
        const marking = new PendingMediaDeletes({
          ...mediaDeletes(),
          schedule: async () => {
            entered();
            await released;
          },
        }).mark([file]);
        await inMark;
        let checked!: () => void;
        const pastChecks = new Promise<void>(resolve => (checked = resolve));
        onceAfter("refuseUndeletableFolder", async () => checked());

        const deleting = api(editor, "DELETE", ["folders", folder], {
          query: "?deleteContents=true",
        });
        // The folder delete has found no mark, since none is committed; only
        // then does the mark commit.
        await pastChecks;
        release();
        await marking;
        const answer = await deleting;

        expect(answer.status).toBe(409);
        expect(await folderExists(folder)).toBe(true);
        expect(await row(file)).toMatchObject({ folderId: folder });
        const undone = await api(editor, "POST", ["deletions", "undo"], {
          body: { ids: [file] },
        });
        expect(undone.json).toMatchObject({ restored: [file], gone: [] });
      }
    );

    /** A fresh folder holding `count` fresh unused files: their ids. */
    async function folderWithFiles(
      count: number,
      parentId: string | null = null
    ): Promise<{ folder: string; files: string[] }> {
      const folder = randomUUID();
      await t.adapter.insert("media_folders", {
        id: folder,
        name: `Raced ${folder.slice(0, 6)}`,
        parentId,
        createdBy: await seedPlainAuthor(t),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const files: string[] = [];
      for (let made = 0; made < count; made += 1) {
        const file = await unusedFile();
        await t.adapter.update(
          "media",
          { folderId: folder },
          { and: [{ column: "id", op: "=", value: file }] }
        );
        files.push(file);
      }
      return { folder, files };
    }

    // A delete with its contents is all or nothing: a mark landing after
    // the folder was checked, before any item went, refuses it whole.
    it("refuses a folder delete with its contents when an item is marked after the check, removing and moving nothing", async () => {
      const { folder, files } = await folderWithFiles(2);
      const { folder: under, files: underFiles } = await folderWithFiles(
        1,
        folder
      );
      const [marked] = files;
      onceAfter("refuseUndeletableFolder", async () => {
        const answer = await api(editor, "POST", ["deletions"], {
          body: { ids: [marked] },
        });
        expect(answer.status).toBe(200);
      });

      const answer = await api(editor, "DELETE", ["folders", folder], {
        query: "?deleteContents=true",
      });

      expect(answer.status).toBe(409);
      expect(await folderExists(folder)).toBe(true);
      expect(await folderExists(under)).toBe(true);
      for (const file of files) {
        expect(await row(file)).toMatchObject({ folderId: folder });
        expect(await filesOf(file)).toEqual([true]);
      }
      expect(await row(underFiles[0])).toMatchObject({ folderId: under });
      const undone = await api(editor, "POST", ["deletions", "undo"], {
        body: { ids: [marked] },
      });
      expect(undone.json).toMatchObject({ restored: [marked], gone: [] });
      // POSITIVE CONTROL: with nothing marked, the same delete takes all.
      const again = await api(editor, "DELETE", ["folders", folder], {
        query: "?deleteContents=true",
      });
      expect(again.status).toBe(200);
      for (const file of [...files, ...underFiles]) {
        expect(await row(file)).toBeUndefined();
      }
    });

    // A delete that can be undone and a folder delete over the same items,
    // at once: both lock the items in one order, so one waits for the other
    // and each answers as if it had run alone, never a deadlock.
    it("settles a delete of several items racing their folder's delete on one outcome, every round", async () => {
      for (let round = 0; round < 8; round += 1) {
        const { folder, files } = await folderWithFiles(5);
        const [marking, deleting] = await Promise.all([
          api(editor, "POST", ["deletions"], { body: { ids: files } }),
          api(editor, "DELETE", ["folders", folder], {
            query: "?deleteContents=true",
          }),
        ]);
        const outcome = [marking.status, deleting.status];
        // The folder first: its items are gone, and the delete finds none.
        // The marks first: the folder waits for their Undo.
        expect([
          [404, 200],
          [200, 409],
        ]).toContainEqual(outcome);
        if (deleting.status === 200) {
          for (const file of files) expect(await row(file)).toBeUndefined();
        } else {
          for (const file of files) {
            expect(await row(file)).toMatchObject({ folderId: folder });
          }
          await api(editor, "POST", ["deletions", "undo"], {
            body: { ids: files },
          });
        }
      }
    });

    // The interleaving that deadlocks two orders: the delete that can be
    // undone holds its first item's lock, and the folder delete starts
    // locking the same items. Taken in one order, the folder delete waits
    // for that first item and the delete finishes; taken in another, each
    // holds a row the other waits for.
    it.skipIf(dialect === "sqlite")(
      "lets a folder delete wait behind a delete holding the first of their items, without a deadlock",
      async () => {
        const { folder, files } = await folderWithFiles(5);
        type Tx = Parameters<
          Parameters<TestNextly["adapter"]["transaction"]>[0]
        >[0];
        const transaction = t.adapter.transaction.bind(t.adapter);
        let holdsFirst!: () => void;
        const firstHeld = new Promise<void>(resolve => (holdsFirst = resolve));
        let folderLocking!: () => void;
        const folderStarted = new Promise<void>(
          resolve => (folderLocking = resolve)
        );
        // The delete's transaction, paused once it holds its first lock.
        let locked = 0;
        const pausing = {
          ...mediaDeletes(),
          db: {
            select: t.adapter.select.bind(t.adapter),
            insert: t.adapter.insert.bind(t.adapter),
            delete: t.adapter.delete.bind(t.adapter),
            transaction: (work: (tx: Tx) => Promise<unknown>) =>
              transaction(tx =>
                work(
                  new Proxy(tx, {
                    get(target, property, receiver) {
                      if (property === "lockRow") {
                        return async (table: string, id: string) => {
                          await target.lockRow(table, id);
                          locked += 1;
                          if (locked === 1) {
                            holdsFirst();
                            await folderStarted;
                          }
                        };
                      }
                      const value: unknown = Reflect.get(
                        target,
                        property,
                        receiver
                      );
                      return typeof value === "function"
                        ? value.bind(target)
                        : value;
                    },
                  })
                )
              ),
          } as unknown as PendingDeleteDb,
        };
        const marking = new PendingMediaDeletes(pausing).mark(files);
        await firstHeld;
        // The folder delete's transactions, telling when one first locks a
        // media row, by `lockRow` or by a locking read.
        const watched = vi.spyOn(t.adapter, "transaction").mockImplementation(((
          work: (tx: Tx) => Promise<unknown>
        ) =>
          transaction(tx =>
            work(
              new Proxy(tx, {
                get(target, property, receiver) {
                  if (property === "lockRow") {
                    return (table: string, id: string) => {
                      if (table === "media") folderLocking();
                      return target.lockRow(table, id);
                    };
                  }
                  if (property === "select") {
                    return (
                      table: string,
                      options?: { forUpdate?: boolean }
                    ) => {
                      if (table === "media" && options?.forUpdate) {
                        folderLocking();
                      }
                      return target.select(table, options);
                    };
                  }
                  const value: unknown = Reflect.get(
                    target,
                    property,
                    receiver
                  );
                  return typeof value === "function"
                    ? value.bind(target)
                    : value;
                },
              })
            )
          )) as TestNextly["adapter"]["transaction"]);
        try {
          const [marked, deleting] = await Promise.allSettled([
            marking,
            api(editor, "DELETE", ["folders", folder], {
              query: "?deleteContents=true",
            }),
          ]);

          // The delete went first and finished; the folder waited for it.
          expect(marked.status).toBe("fulfilled");
          expect(deleting).toMatchObject({
            status: "fulfilled",
            value: { status: 409 },
          });
        } finally {
          watched.mockRestore();
        }
        for (const file of files) {
          expect(await row(file)).toMatchObject({ folderId: folder });
        }
        await api(editor, "POST", ["deletions", "undo"], {
          body: { ids: files },
        });
      }
    );

    /**
     * The test adapter with every transaction's `lockRow` going through
     * `onLock`, for a service built over it alone.
     */
    function lockingThrough(
      onLock: (
        tx: { lockRow(table: string, id: string): Promise<void> },
        table: string,
        id: string
      ) => Promise<void>
    ): TestNextly["adapter"] {
      type Tx = Parameters<
        Parameters<TestNextly["adapter"]["transaction"]>[0]
      >[0];
      const forward = <T extends object>(target: T, property: PropertyKey) => {
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      };
      return new Proxy(t.adapter, {
        get(adapter, property) {
          if (property !== "transaction") return forward(adapter, property);
          return (work: (tx: Tx) => Promise<unknown>, ...rest: unknown[]) =>
            (
              adapter.transaction as (
                work: (tx: Tx) => Promise<unknown>,
                ...rest: unknown[]
              ) => Promise<unknown>
            )(
              tx =>
                work(
                  new Proxy(tx, {
                    get(target, name) {
                      if (name === "lockRow") {
                        return (table: string, id: string) =>
                          onLock(target, table, id);
                      }
                      return forward(target, name);
                    },
                  })
                ),
              ...rest
            );
        },
      });
    }

    // A move between two folders of a folder being deleted writes the item's
    // `folder_id`, whose foreign-key check locks the destination folder. The
    // move holds the first row it locks while the folder delete reaches
    // that same row: in the one order (folders, then media) the delete
    // waits for the move and then removes the moved item; in another, each
    // would hold a row the other waits for.
    it.skipIf(dialect === "sqlite")(
      "lets a move between two folders of a folder being deleted take turns with the delete, never a deadlock",
      async () => {
        // Both ways an item is moved: the media update (the move route, a
        // folder change through the API) and the folder service's own move.
        for (const way of ["update", "folder service"] as const) {
          const { folder: parent } = await folderWithFiles(0);
          const {
            folder: from,
            files: [item],
          } = await folderWithFiles(1, parent);
          const { folder: to } = await folderWithFiles(0, parent);
          let moveHolds: { table: string; id: string } | null = null;
          let held!: () => void;
          const holding = new Promise<void>(resolve => (held = resolve));
          let asked!: () => void;
          const deleteAsks = new Promise<void>(resolve => (asked = resolve));
          // The move, paused once it holds its first lock.
          const moverAdapter = lockingThrough(async (tx, table, id) => {
            await tx.lockRow(table, id);
            if (moveHolds === null) {
              moveHolds = { table, id };
              held();
              await deleteAsks;
            }
          });
          // The folder delete, letting the move go on once it asks for the
          // row the move holds.
          const deleter = new MediaFolderService(
            lockingThrough(async (tx, table, id) => {
              const holds = moveHolds as { table: string; id: string } | null;
              if (holds && holds.table === table && holds.id === id) asked();
              await tx.lockRow(table, id);
            }),
            console as never
          );

          const moving =
            way === "update"
              ? new LegacyMediaService(
                  moverAdapter,
                  console as never
                ).updateMedia(item, { folderId: to })
              : new MediaFolderService(
                  moverAdapter,
                  console as never
                ).moveMediaToFolder(item, to);
          await holding;
          const [moved, deleted] = await Promise.all([
            moving,
            deleter.deleteFolder(parent, true),
          ]);

          expect(moved, way).toMatchObject({ success: true });
          expect(deleted, way).toMatchObject({
            success: true,
            deletedMedia: 1,
          });
          expect(await row(item)).toBeUndefined();
          for (const folder of [parent, from, to]) {
            expect(await folderExists(folder)).toBe(false);
          }
        }
      }
    );

    /** A fresh folder with this id under `parentId`. */
    async function folderAt(id: string, parentId: string | null) {
      await t.adapter.insert("media_folders", {
        id,
        name: `Tree ${id.slice(0, 6)}`,
        parentId,
        createdBy: await seedPlainAuthor(t),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }

    /**
     * How many other sessions on this test's database are held in a
     * statement now: on PostgreSQL, waiting for a lock; on MySQL, where a
     * locking read of a key can wait before InnoDB lists its transaction,
     * running one statement for a second or more.
     */
    async function sessionsWaitingForLocks(): Promise<number> {
      const [counted] = await t.adapter.executeQuery<{ n: unknown }>(
        dialect === "mysql"
          ? "SELECT count(*) AS n FROM information_schema.processlist WHERE db = DATABASE() AND command = 'Query' AND id <> CONNECTION_ID() AND time >= 1"
          : "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
      );
      return Number(counted?.n ?? 0);
    }

    /**
     * A folder service whose transactions pause at one folder lock: before
     * taking it, or once it is taken, until `release` is called.
     */
    function pausingAtFolder(
      folderId: string,
      when: "before" | "after"
    ): {
      service: MediaFolderService;
      paused: Promise<void>;
      release: () => void;
    } {
      let reached!: () => void;
      const paused = new Promise<void>(resolve => (reached = resolve));
      let release!: () => void;
      const released = new Promise<void>(resolve => (release = resolve));
      let done = false;
      const service = new MediaFolderService(
        lockingThrough(async (tx, table, id) => {
          const here = !done && table === "media_folders" && id === folderId;
          if (here && when === "before") {
            done = true;
            reached();
            await released;
          }
          await tx.lockRow(table, id);
          if (here && when === "after") {
            done = true;
            reached();
            await released;
          }
        }),
        console as never
      );
      return { service, paused, release };
    }

    // A folder moved under another inside a folder being deleted: the move
    // writes the moved folder's row and its foreign-key check locks the new
    // parent, the order opposite to the delete's when the new parent sorts
    // first. Hierarchy changes take the folder tree's lock first, so the
    // move waits for the delete and then finds its folder gone.
    it.skipIf(dialect === "sqlite")(
      "lets a folder moved under another inside a folder being deleted wait for the delete, never a deadlock",
      async () => {
        const parent = randomUUID();
        const [under, moved] = [randomUUID(), randomUUID()].sort();
        await folderAt(parent, null);
        await folderAt(under, parent);
        await folderAt(moved, parent);
        // The delete holds the parent and the folder sorting first.
        const deleting = pausingAtFolder(under, "after");
        const deleted = deleting.service.deleteFolder(parent, true);
        await deleting.paused;
        const moving = new MediaFolderService(
          t.adapter,
          console as never
        ).updateFolder(moved, { parentId: under });
        // Released only once the move is waiting for a lock.
        await expect
          .poll(sessionsWaitingForLocks, { timeout: 10_000, interval: 50 })
          .toBeGreaterThan(0);
        deleting.release();

        const [movedAnswer, deletedAnswer] = await Promise.all([
          moving,
          deleted,
        ]);

        expect(deletedAnswer).toMatchObject({ success: true });
        expect(movedAnswer).toMatchObject({
          success: false,
          statusCode: 404,
        });
        for (const folder of [parent, under, moved]) {
          expect(await folderExists(folder)).toBe(false);
        }
      }
    );

    // A file uploaded into a folder of the subtree the delete has not
    // locked yet, committed while the delete waits: the delete must read it
    // as committed then and remove it with the contents, never leave it
    // moved to the library root by the folder's removal.
    it.skipIf(dialect === "sqlite")(
      "removes a file uploaded into a folder of the subtree while the delete waits to lock it",
      async () => {
        const parent = randomUUID();
        const child = randomUUID();
        await folderAt(parent, null);
        await folderAt(child, parent);
        const deleting = pausingAtFolder(child, "before");
        const deleted = deleting.service.deleteFolder(parent, true);
        await deleting.paused;
        const late = await unusedFile();
        await t.adapter.update(
          "media",
          { folderId: child },
          { and: [{ column: "id", op: "=", value: late }] }
        );
        deleting.release();

        expect(await deleted).toMatchObject({ success: true, deletedMedia: 1 });
        expect(await row(late)).toBeUndefined();
        expect(await folderExists(child)).toBe(false);
      }
    );

    // An item deleted at once (the ordinary delete route) inside another
    // delete's Undo window is gone for good: Undo must say so.
    it("answers an item deleted at once inside its Undo window as gone, never restored", async () => {
      const file = await unusedFile();
      await api(editor, "POST", ["deletions"], { body: { ids: [file] } });

      const removed = await api(editor, "DELETE", [file]);

      expect(removed.status).toBe(200);
      // The delete took the mark with the row.
      expect(await deleteRecords(file)).toEqual([]);
      const undone = await api(editor, "POST", ["deletions", "undo"], {
        body: { ids: [file] },
      });
      expect(undone.json).toMatchObject({ restored: [], gone: [file] });
      expect(await row(file)).toBeUndefined();
    });

    it("answers an item whose row went another way inside its Undo window as gone, and takes its mark", async () => {
      const file = await unusedFile();
      await api(editor, "POST", ["deletions"], { body: { ids: [file] } });
      // Removed by no media delete at all, so its mark is left behind.
      await t.adapter.delete("media", {
        and: [{ column: "id", op: "=", value: file }],
      });
      expect(await deleteRecords(file)).toEqual([pendingDeleteKey(file)]);

      const undone = await api(editor, "POST", ["deletions", "undo"], {
        body: { ids: [file] },
      });

      expect(undone.json).toMatchObject({ restored: [], gone: [file] });
      expect(await deleteRecords(file)).toEqual([]);
    });

    // MySQL and SQLite keep a mark's time to the second. The deadline a
    // delete answers is the one the stored mark gives, so Undo is never
    // refused before it; a time kept from the unstored instant could be up to
    // a second later than the database's.
    it("answers the deadline the stored mark gives, never later, whatever the database's precision", async () => {
      const file = await unusedFile();
      // Late in a second, as most deletes are.
      const base = Math.floor(Date.now() / 1_000) * 1_000 + 400;
      let clock = base;
      const deletes = new PendingMediaDeletes({
        ...mediaDeletes(),
        now: () => new Date(clock),
      });

      const marked = await deletes.mark([file]);
      const deadline = Date.parse(String(marked.markedDeleteAfter));
      expect(Date.parse(marked.deleteAfter)).toBe(deadline);

      // Just before the answered deadline, Undo still brings it back.
      clock = deadline - 50;
      expect(await deletes.undo([file])).toEqual({
        restored: [file],
        gone: [],
      });

      // POSITIVE CONTROL: just after it, Undo is refused, so the answered
      // deadline is not a later one either.
      clock = base;
      const again = await deletes.mark([file]);
      clock = Date.parse(String(again.markedDeleteAfter)) + 50;
      expect(await deletes.undo([file])).toEqual({
        restored: [],
        gone: [file],
      });
      expect(await deletes.finalizeMarked([file])).toEqual([file]);
    });

    it("still undoes inside the window", async () => {
      // POSITIVE CONTROL for the deadline above: a mark written just now.
      const file = await unusedFile();
      await api(editor, "POST", ["deletions"], { body: { ids: [file] } });
      const undone = await api(editor, "POST", ["deletions", "undo"], {
        body: { ids: [file] },
      });
      expect(undone.json).toMatchObject({ restored: [file], gone: [] });
    });

    it("marks none of a batch when marking any one of them fails", async () => {
      const files = [
        await unusedFile(),
        await unusedFile(),
        await unusedFile(),
      ];
      const failOn = pendingDeleteKey(files[2]!);
      const refuse = (data: Record<string, unknown>) =>
        data.key === failOn ? new Error("the third mark is refused") : null;
      // The adapter, failing the third item's mark whether it is written on
      // the pool or inside a transaction.
      const failing = {
        select: t.adapter.select.bind(t.adapter),
        delete: t.adapter.delete.bind(t.adapter),
        insert: (table: string, data: Record<string, unknown>) =>
          refuse(data)
            ? Promise.reject(refuse(data))
            : t.adapter.insert(table, data),
        transaction: (work: (tx: object) => Promise<unknown>) =>
          t.adapter.transaction(tx =>
            work(
              new Proxy(tx, {
                get(target, property, receiver) {
                  if (property === "insert") {
                    return (table: string, data: Record<string, unknown>) =>
                      refuse(data)
                        ? Promise.reject(refuse(data))
                        : target.insert(table, data);
                  }
                  const value: unknown = Reflect.get(
                    target,
                    property,
                    receiver
                  );
                  return typeof value === "function"
                    ? value.bind(target)
                    : value;
                },
              })
            )
          ),
      } as unknown as PendingDeleteDb;
      const pending = new PendingMediaDeletes({
        db: failing,
        deleteItem: async () => undefined,
        removeFiles: async () => true,
      });

      await expect(pending.mark(files)).rejects.toThrow();

      const marks = await t.adapter.select<Doc>("nextly_meta", {
        where: {
          and: [
            { column: "key", op: "IN", value: files.map(pendingDeleteKey) },
          ],
        },
      });
      expect(marks).toEqual([]);
      const listed = (
        (await api(editor, "GET", [], { query: "?limit=100" })).json
          .items as Doc[]
      ).map(item => item.id);
      expect(listed).toEqual(expect.arrayContaining(files));
    });

    it("settles Undo racing the finaliser on exactly one outcome", async () => {
      for (let round = 0; round < 4; round += 1) {
        const file = await unusedFile();
        await api(editor, "POST", ["deletions"], { body: { ids: [file] } });
        const [undone, finalised] = await Promise.all([
          api(editor, "POST", ["deletions", "undo"], { body: { ids: [file] } }),
          freshFinaliser().finalizeDue(),
        ]);
        const restored = (undone.json.restored as string[]).includes(file);
        const deleted = finalised.includes(file);
        // One of them took the mark, never both and never neither.
        expect(restored).not.toBe(deleted);
        expect(Boolean(await row(file))).toBe(restored);
      }
    });

    it("deletes once however many finalisers run", async () => {
      const file = await unusedFile();
      await api(editor, "POST", ["deletions"], { body: { ids: [file] } });
      const deletes: string[] = [];
      const record = (id: string) => deletes.push(id);

      const answers = await Promise.all([
        freshFinaliser(undefined, record).finalizeDue(),
        freshFinaliser(undefined, record).finalizeDue(),
      ]);
      const again = await freshFinaliser(undefined, record).finalizeDue();

      expect(answers.flat().filter(id => id === file)).toEqual([file]);
      expect(again).toEqual([]);
      expect(deletes.filter(id => id === file)).toEqual([file]);
      expect(await row(file)).toBeUndefined();
    });

    it("refuses a delete or an Undo without the delete permission, before writing anything", async () => {
      const reader = await keyWith(t, ["read-media"]);
      const file = await unusedFile();

      const refused = await api(reader, "POST", ["deletions"], {
        body: { ids: [file] },
      });
      expect(refused.status).toBe(403);
      const marks = await t.adapter.select<Doc>("nextly_meta", {
        where: {
          and: [{ column: "key", op: "=", value: pendingDeleteKey(file) }],
        },
      });
      expect(marks).toEqual([]);

      await api(editor, "POST", ["deletions"], { body: { ids: [file] } });
      const undoRefused = await api(reader, "POST", ["deletions", "undo"], {
        body: { ids: [file] },
      });
      expect(undoRefused.status).toBe(403);
      // Still deleted: the refused Undo removed no mark.
      expect(
        (await api(editor, "GET", [], { query: "?limit=100" })).json.items
      ).not.toContainEqual(expect.objectContaining({ id: file }));
    });

    it("refuses a delete naming an item that does not exist, marking none", async () => {
      const file = await unusedFile();
      const missing = randomUUID();
      const refused = await api(editor, "POST", ["deletions"], {
        body: { ids: [file, missing] },
      });
      expect(refused.status).toBe(404);
      expect(
        (await api(editor, "GET", [], { query: "?limit=100" })).json.items
      ).toContainEqual(expect.objectContaining({ id: file }));
    });

    // Last, so its many items crowd no other test's first page of the list.
    it("marks a hundred and fifty items in one request, or none when one is missing", async () => {
      const files: string[] = [];
      for (let made = 0; made < 150; made += 1) files.push(await unusedFile());
      const marks = async () =>
        (
          await t.adapter.select<Doc>("nextly_meta", {
            columns: ["key"],
            where: {
              and: [
                {
                  column: "key",
                  op: "IN",
                  value: files.map(pendingDeleteKey),
                },
              ],
            },
          })
        ).length;

      const refused = await api(editor, "POST", ["deletions"], {
        body: { ids: [...files, randomUUID()] },
      });
      expect(refused.status).toBe(404);
      expect(await marks()).toBe(0);

      const deleted = await api(editor, "POST", ["deletions"], {
        body: { ids: files },
      });
      expect(deleted.status).toBe(200);
      expect((deleted.json.marked as string[]).length).toBe(150);
      expect(await marks()).toBe(150);
      const undone = await api(editor, "POST", ["deletions", "undo"], {
        body: { ids: files },
      });
      expect((undone.json.restored as string[]).length).toBe(150);
    }, 90_000);
  }
);

// A delete's own timer is the fast path of the instance that armed it. When
// that instance shuts down, the timer goes with it: run later, it would work
// through a container that is empty, or another instance's, and its warnings
// would land after the services, and a test file, had ended.
describe.each(getConfiguredTestDialects())(
  "a media delete's own timer once its instance shuts down (%s)",
  (dialect: TestDialect) => {
    it("finishes the delete while its instance runs, and runs nothing once it is destroyed", async () => {
      const own = await createTestNextly(
        dialect === "sqlite" ? {} : { dialect }
      );
      let destroyed = false;
      const warned: object[] = [];
      const logger = getNextlyLogger();
      try {
        const key = await keyWith(own, ["read-media", "delete-media"]);
        const upload = async (): Promise<string> => {
          const data = pdfDocument(randomUUID());
          const uploaded = await own.nextly.media.upload({
            file: {
              data,
              name: `timer-${randomUUID().slice(0, 6)}.pdf`,
              mimetype: "application/pdf",
              size: data.length,
            },
          });
          return uploaded.id;
        };
        // The item's row and the records its delete keeps: its mark, then its
        // files' removal.
        const left = async (id: string): Promise<number> =>
          (
            await own.adapter.select<Doc>("media", {
              where: { and: [{ column: "id", op: "=", value: id }] },
            })
          ).length +
          (
            await own.adapter.select<Doc>("nextly_meta", {
              columns: ["key"],
              where: {
                and: [
                  {
                    column: "key",
                    op: "IN",
                    value: [pendingDeleteKey(id), removingKey(id)],
                  },
                ],
              },
            })
          ).length;
        const first = await upload();
        const second = await upload();
        setNextlyLogger({
          error: () => undefined,
          warn: payload => warned.push(payload),
          info: () => undefined,
          debug: () => undefined,
        });
        // The clock moves on its own, so the database keeps answering, and
        // jumps past a window on request.
        vi.useFakeTimers({
          shouldAdvanceTime: true,
          toFake: ["setTimeout", "clearTimeout", "Date"],
        });

        // POSITIVE CONTROL: past the window, the delete's own timer finishes
        // it, so a jump past the window reaches that timer.
        expect(
          (await api(key, "POST", ["deletions"], { body: { ids: [first] } }))
            .status
        ).toBe(200);
        await vi.advanceTimersByTimeAsync(PENDING_DELETE_WINDOW_MS + 1_000);
        await expect.poll(() => left(first)).toBe(0);

        // The same delete, then the instance shuts down inside its window.
        expect(
          (await api(key, "POST", ["deletions"], { body: { ids: [second] } }))
            .status
        ).toBe(200);
        await own.destroy();
        destroyed = true;
        await vi.advanceTimersByTimeAsync(PENDING_DELETE_WINDOW_MS + 1_000);
        // Long enough for a timer that ran to have failed and said so.
        await new Promise(resolve => setTimeout(resolve, 200));

        expect(warned, JSON.stringify(warned)).toEqual([]);
      } finally {
        vi.useRealTimers();
        setNextlyLogger(logger);
        if (!destroyed) await own.destroy();
      }
    });
  }
);
