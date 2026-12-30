/**
 * `nextly media list|get|upload|delete` through the one run path, on every configured dialect,
 * with the local storage adapter keeping its files in a folder of the test's own, as an editor
 * who holds the media permissions, an uploader who may read and upload but not edit, and a viewer
 * who may only read:
 * - list pages newest first with a cursor, every item once, and filters by folder, by its ID or
 *   its name, naming the folder of each item; a name several folders have is refused with where
 *   each is;
 * - a file of a collection of private files is in no list, by its name or without, and an item's
 *   address is the plain one it was stored with;
 * - get reads one item;
 * - upload stores the file with its folder, alt text, caption and tags in one write, under the
 *   upload's one permission, so the uploader, who may not edit, stores them too;
 * - an upload of a path that names no file, or names a folder, is refused with nothing stored;
 * - delete removes the item and its files, and a file storage refuses to remove is kept on record
 *   and removed once storage takes deletes again;
 * - a dry run of an upload stores no row and no file, and one of a delete deletes nothing and
 *   reports the level it would run at;
 * - a viewer who may not upload or delete is refused, the permission named, with nothing changed;
 * - an upload and a delete each write one row in the site's Activity log, naming the person.
 *
 * What separates these operations from plausible broken ones: caption and tags set by a second
 * write that asks for the edit permission (the uploader's run fails after storing the file), a dry
 * run that uploads and deletes after (the storage folder sees the file come and go, and the row
 * count is read while nothing else writes), a cursor that restarts from the first page (an item is
 * listed twice), and caption and tags dropped on the way (read back, they are missing). The
 * viewer's refusals are the run path's access step, before the operation's code runs.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  account,
  adapterOf,
  minute,
} from "../../../../cli/__tests__/helpers/local-people";
import { CliError } from "../../../../cli/errors/cli-error";
import type { GateAnswer } from "../../../../cli/local-owner/setup-only";
import { defineCollection } from "../../../../config";
import { MemoryPrivateStorage } from "../../../../domains/files/__tests__/memory-private-storage";
import { storeFile } from "../../../../domains/files/stored-files";
import { bootedPendingDeletes } from "../../../../domains/media/booted-pending-deletes";
import { PENDING_DELETE_WINDOW_MS } from "../../../../domains/media/pending-delete";
import {
  giveRole,
  role,
} from "../../../../domains/workflows/__tests__/helpers/step-harness";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { pdfDocument } from "../../../../services/upload-validation/__tests__/format-fixtures";
import { localStorage } from "../../../../storage/adapters/local-plugin";
import { getMediaStorage } from "../../../../storage/storage";
import { NO_ROWS } from "../../../__tests__/run-fixtures";
import { assembleOperationList, type OperationList } from "../../../list";
import {
  SITE_ACTIVITY_LOG,
  type OperationRunActivity,
} from "../../../run/activity";
import { LOCAL_AND_DEPLOY_APPROVALS } from "../../../run/approval";
import { localCaller } from "../../../run/local-door";
import { LOCAL_SITE } from "../../../run/local-site";
import type { OperationRunOutcome, RunCaller } from "../../../run/request";
import { CORE_OPERATIONS } from "../../index";

/** Folders a test made on this machine, removed after it. */
const scratch: string[] = [];

let t: TestNextly | undefined;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
  for (const folder of scratch.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** A new empty folder, removed once the test ends. */
function scratchFolder(prefix: string): string {
  const folder = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(folder);
  return folder;
}

/** Every file under `folder`, by its path inside it, sorted. */
function filesIn(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name).slice(folder.length + 1))
    .sort();
}

/** The collection of private files a site has where a test gives it their storage. */
const CONTRACTS = "contracts";

/** The gate's answer for a person it settled. */
function gateOf(id: string, name: string): GateAnswer {
  return {
    kind: "person",
    person: {
      kind: "person",
      userId: id,
      email: `${id}@example.test`,
      name,
      role: "",
      chosen: false,
    },
  };
}

/** The code of the CLI error an outcome ended with. */
function codeOf(outcome: OperationRunOutcome): string | undefined {
  return outcome.error instanceof CliError ? outcome.error.code : undefined;
}

/**
 * A site whose media the local adapter keeps in a folder of its own, with Ed, an editor holding
 * every media permission, and Vi, a viewer who may only read media; core's operations; and a
 * folder, "Menus".
 */
async function install(
  dialect: TestDialect,
  site: {
    fileSize?: string;
    additionalMimeTypes?: string[];
    /** Where the site keeps the files of `contracts`, a collection of private files. */
    contractsIn?: MemoryPrivateStorage;
  } = {}
) {
  const store = scratchFolder("nextly-media-ops-store-");
  t = await createTestNextly({
    dialect,
    // The site's own upload limit and extra allowed types, where a test sets them.
    security: {
      ...(site.fileSize === undefined
        ? {}
        : { limits: { fileSize: site.fileSize } }),
      ...(site.additionalMimeTypes === undefined
        ? {}
        : { uploads: { additionalMimeTypes: site.additionalMimeTypes } }),
    },
    storagePlugins: [
      localStorage({
        basePath: store,
        baseUrl: "/uploads",
        collections: { media: true },
      }),
      ...(site.contractsIn === undefined
        ? []
        : [site.contractsIn.plugin([CONTRACTS])]),
    ],
    collections:
      site.contractsIn === undefined
        ? []
        : [
            defineCollection({
              slug: CONTRACTS,
              files: {
                visibility: "private",
                accept: ["application/pdf"],
                maxSize: 64 * 1024,
              },
              access: { read: ({ user }) => user !== null, create: true },
              fields: [],
            }),
          ],
  });
  const n = t;
  await account(n, "ed", "Ed", minute(1));
  await giveRole(
    n,
    "ed",
    await role(n, "media-editor", [
      ["read", "media"],
      ["create", "media"],
      ["update", "media"],
      ["delete", "media"],
    ])
  );
  await account(n, "vi", "Vi", minute(2));
  await giveRole(n, "vi", await role(n, "media-viewer", [["read", "media"]]));
  // A person who may delete media and nothing else, not even read it.
  await account(n, "rm", "Rae", minute(4));
  await giveRole(
    n,
    "rm",
    await role(n, "media-remover", [["delete", "media"]])
  );
  await account(n, "up", "Uma", minute(3));
  await giveRole(
    n,
    "up",
    await role(n, "media-uploader", [
      ["read", "media"],
      ["create", "media"],
    ])
  );
  // A folder records who made it, so it is made as a person the site holds.
  const folder = await n.nextly.media.folders.create({
    name: "Menus",
    user: { id: "ed" },
  });
  const list = await assembleOperationList({ core: CORE_OPERATIONS });
  const adapter = adapterOf(n);
  const config = { collections: [] };
  return {
    n,
    store,
    list,
    folderId: folder.id,
    ed: localCaller(adapter, gateOf("ed", "Ed"), config),
    vi: localCaller(adapter, gateOf("vi", "Vi"), config),
    up: localCaller(adapter, gateOf("up", "Uma"), config),
    rm: localCaller(adapter, gateOf("rm", "Rae"), config),
  };
}

/** A run of `operation` through the local door, as the command line makes it. */
function local(
  list: OperationList,
  operation: string,
  input: unknown,
  caller: RunCaller,
  extra: {
    dryRun?: boolean;
    boundTo?: { planId: string; fingerprint: string };
  } = {},
  activity: OperationRunActivity = NO_ROWS
): Promise<OperationRunOutcome> {
  if (t === undefined) throw new Error("install() runs first");
  return list.run(
    { operation, input, door: "local", caller, ...extra },
    {
      activity,
      approval: LOCAL_AND_DEPLOY_APPROVALS,
      site: LOCAL_SITE,
      runs: { record: t.getService("dataRuns"), operations: list.operations },
    }
  );
}

/** A PDF stored as trusted test code, into `folder` where given: its ID. */
async function stored(
  n: TestNextly,
  name: string,
  folder?: string
): Promise<string> {
  const data = pdfDocument(name);
  const file = await n.nextly.media.upload({
    file: { data, name, mimetype: "application/pdf", size: data.length },
    ...(folder === undefined ? {} : { folder }),
  });
  return file.id;
}

/**
 * Gives `ids` upload times one second apart, the first oldest, so the library's newest-first
 * order is the reverse of `ids` on every dialect: MySQL keeps whole seconds, so items uploaded
 * within one second would otherwise share their time and their order be left to the database.
 */
async function uploadedInOrder(n: TestNextly, ids: readonly string[]) {
  for (const [at, id] of ids.entries()) {
    await n.adapter.update(
      "media",
      { uploaded_at: new Date(Date.UTC(2026, 0, 1, 0, 0, at)) },
      { and: [{ column: "id", op: "=", value: id }] }
    );
  }
}

/** How many media items the site holds, read as trusted test code. */
async function mediaCount(n: TestNextly): Promise<number> {
  return (await n.nextly.media.find({ limit: 1 })).meta.total;
}

/** A file on this machine, for an upload to read: its path. */
function fileOnDisk(name: string, data: Buffer): string {
  const path = join(scratchFolder("nextly-media-ops-file-"), name);
  writeFileSync(path, data);
  return path;
}

interface Listed {
  items: { id: string; filename?: string }[];
  meta: { next: string | null; total: number | null; limit: number };
}

describe.each(getConfiguredTestDialects())(
  "media operations through the run path (%s)",
  dialect => {
    it("lists every item once across pages, newest first, and filters by folder", async () => {
      const { n, list, folderId, ed } = await install(dialect);
      const inRoot = [
        await stored(n, "a.pdf"),
        await stored(n, "b.pdf"),
        await stored(n, "c.pdf"),
        await stored(n, "d.pdf"),
      ];
      const inFolder = await stored(n, "menu.pdf", folderId);
      await uploadedInOrder(n, [...inRoot, inFolder]);

      const seen: string[] = [];
      let after: string | undefined;
      let pages = 0;
      do {
        const outcome = await local(
          list,
          "media.list",
          { limit: 2, ...(after === undefined ? {} : { after }) },
          ed
        );
        expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
        const page = outcome.result as Listed;
        expect(page.meta).toMatchObject({ limit: 2, total: 5 });
        seen.push(...page.items.map(item => item.id));
        after = page.meta.next ?? undefined;
        pages += 1;
      } while (after !== undefined && pages < 6);
      // Three pages of two: the cursor moved on each time, so no item is listed twice and none is
      // missed.
      expect(pages).toBe(3);
      // Newest first across the page boundaries, each item once.
      expect(seen).toEqual([inFolder, ...[...inRoot].reverse()]);

      // A page of another size goes on from the same place, and a cursor stays with its own list.
      const two = await local(list, "media.list", { limit: 2 }, ed);
      const cursor = (two.result as Listed).meta.next;
      const rest = await local(
        list,
        "media.list",
        { after: cursor, limit: 3 },
        ed
      );
      expect((rest.result as Listed).items.map(item => item.id)).toEqual(
        seen.slice(2)
      );
      expect((rest.result as Listed).meta.next).toBeNull();
      expect(
        await local(list, "media.list", { after: cursor, folder: "root" }, ed)
      ).toMatchObject({ status: "invalid", exitCode: 1 });

      const folder = await local(list, "media.list", { folder: folderId }, ed);
      expect((folder.result as Listed).items.map(item => item.id)).toEqual([
        inFolder,
      ]);
      const root = await local(list, "media.list", { folder: "root" }, ed);
      expect((root.result as Listed).items.map(item => item.id)).toEqual(
        [...inRoot].reverse()
      );
    });

    it("names each item's folder, and lists a folder by its name in any case", async () => {
      const { n, list, folderId, vi } = await install(dialect);
      const { folders } = n.nextly.media;
      const user = { id: "ed" };
      // An accent makes another name, whatever the database's collation says. It stands in a
      // folder of its own, since a database may keep the two from standing side by side.
      const cards = await folders.create({ name: "Cards", user });
      const accented = await folders.create({
        name: "Menüs",
        parent: cards.id,
        user,
      });
      const inMenus = await stored(n, "menu.pdf", folderId);
      const inAccented = await stored(n, "karte.pdf", accented.id);
      const loose = await stored(n, "loose.pdf");
      await uploadedInOrder(n, [loose, inAccented, inMenus]);

      const placed = async (input: Record<string, unknown>) => {
        const outcome = await local(
          list,
          "media.list",
          { ...input, fields: ["id", "folderId", "folderName"] },
          vi
        );
        expect(outcome).toMatchObject({ status: "done" });
        return (outcome.result as Listed).items;
      };
      const menu = { id: inMenus, folderId, folderName: "Menus" };
      const karte = {
        id: inAccented,
        folderId: accented.id,
        folderName: "Menüs",
      };
      expect(await placed({})).toEqual([
        menu,
        karte,
        { id: loose, folderId: null, folderName: null },
      ]);
      for (const folder of [folderId, "Menus", "mENUS"]) {
        expect(await placed({ folder }), folder).toEqual([menu]);
      }
      expect(await placed({ folder: "MENÜS" })).toEqual([karte]);

      // One name in two places: refused with both, and either is listed by its ID.
      const year = await folders.create({ name: "2025", user });
      const second = await folders.create({
        name: "menus",
        parent: year.id,
        user,
      });
      const shared = await local(list, "media.list", { folder: "Menus" }, vi);
      expect(shared).toMatchObject({
        status: "failed",
        error: {
          code: "INVALID_INPUT",
          publicData: {
            sharedName: {
              count: 2,
              choices: [
                { id: folderId, path: "Menus" },
                { id: second.id, path: "2025 / menus" },
              ],
            },
          },
        },
      });
      expect(await placed({ folder: folderId })).toEqual([menu]);
      expect(await placed({ folder: second.id })).toEqual([]);

      const none = await local(list, "media.list", { folder: "Dishes" }, vi);
      expect(none).toMatchObject({
        status: "failed",
        error: { code: "INVALID_INPUT" },
      });
    });

    it("holds no private file, and gives an item's plain address", async () => {
      const contractsIn = new MemoryPrivateStorage();
      const { n, list, ed } = await install(dialect, { contractsIn });
      const open = await stored(n, "contract-form.pdf");
      const kept = await storeFile(
        CONTRACTS,
        { bytes: pdfDocument("kept"), filename: "contract-signed.pdf" },
        { kind: "system", id: "test" }
      );
      // The control: the private file is stored, an entry of its own collection.
      expect(contractsIn.objects.size).toBe(1);
      expect(
        await n.nextly.findByID({ collection: CONTRACTS, id: kept.id })
      ).toMatchObject({ filename: "contract-signed.pdf", fileStatus: "ready" });

      for (const input of [{}, { search: "contract" }, { type: "document" }]) {
        const outcome = await local(list, "media.list", input, ed);
        expect(outcome).toMatchObject({
          status: "done",
          result: { items: [{ id: open }], meta: { total: 1 } },
        });
        const [item] = (outcome.result as { items: { url: string }[] }).items;
        // No query, where a signature or an expiry would stand.
        expect(item?.url).toMatch(/^\/uploads\/[^?#]+\.pdf$/);
        expect(JSON.stringify(outcome.result)).not.toContain("signed");
      }
    });

    it("answers an empty library, and an empty folder, with no item and no next page", async () => {
      const { list, folderId, vi } = await install(dialect);
      for (const input of [{}, { folder: folderId }, { search: "soup" }]) {
        const outcome = await local(list, "media.list", input, vi);
        expect(outcome).toMatchObject({
          status: "done",
          exitCode: 0,
          result: { items: [], meta: { next: null, total: 0 } },
        });
      }
    });

    it("gets one item", async () => {
      const { n, list, ed } = await install(dialect);
      const id = await stored(n, "price-list.pdf");
      const outcome = await local(list, "media.get", { id }, ed);
      expect(outcome).toMatchObject({
        status: "done",
        result: {
          id,
          originalFilename: "price-list.pdf",
          mimeType: "application/pdf",
        },
      });
    });

    it("uploads a file into a folder with its alt text, caption and tags, as the editor", async () => {
      const { n, store, list, folderId, ed } = await install(dialect);
      const path = fileOnDisk("spring-menu.pdf", pdfDocument("spring"));
      const outcome = await local(
        list,
        "media.upload",
        {
          file: path,
          folder: folderId,
          alt: "The spring menu",
          // Markup is stripped, as the update path strips it, by the one function both share.
          caption: "Served <b>from</b> March",
          tags: "menu, <i>spring</i>",
        },
        ed
      );
      expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
      const { id, adminPath } = outcome.result as {
        id: string;
        adminPath: string;
      };
      expect(adminPath).toBe("/admin/media");
      expect(await n.nextly.media.findByID({ id })).toMatchObject({
        originalFilename: "spring-menu.pdf",
        folderId,
        altText: "The spring menu",
        caption: "Served from March",
        tags: ["menu", "spring"],
        uploadedBy: "ed",
      });
      expect(filesIn(store).length).toBeGreaterThan(0);
    });

    it("deletes an item and its files", async () => {
      const { n, store, list, ed } = await install(dialect);
      const before = filesIn(store);
      const id = await stored(n, "old-menu.pdf");
      expect(filesIn(store)).not.toEqual(before);

      const outcome = await local(list, "media.delete", { id }, ed);
      expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
      expect(
        await n.nextly.media.findByID({ id, disableErrors: true })
      ).toBeNull();
      expect(filesIn(store)).toEqual(before);
    });

    it("records an upload and a delete in the Activity log, each naming the person", async () => {
      const { n, list, ed } = await install(dialect);
      const recorded = (operation: string, input: unknown) =>
        local(list, operation, input, ed, {}, SITE_ACTIVITY_LOG);

      const uploaded = await recorded("media.upload", {
        file: fileOnDisk("menu.pdf", pdfDocument("menu")),
      });
      expect(uploaded.error).toBeUndefined();
      const { id } = uploaded.result as { id: string };
      const deleted = await recorded("media.delete", { id });
      expect(deleted.error).toBeUndefined();

      const rows = await n.adapter.select<{
        collection: string;
        entryId: string;
        userId: string;
        action: string;
        door: string;
      }>("activity_log");
      const runs = rows
        .filter(row => row.collection === "operation-runs")
        .map(({ entryId, userId, action, door }) => [
          entryId,
          userId,
          action,
          door,
        ]);
      // In either order: the two can share their second, which is all MySQL keeps.
      expect(runs).toHaveLength(2);
      expect(runs).toEqual(
        expect.arrayContaining([
          ["media.upload", "ed", "run", "local"],
          ["media.delete", "ed", "run", "local"],
        ])
      );
    });

    it("keeps the files storage would not remove on record, and removes them once it can", async () => {
      const { n, store, list, ed } = await install(dialect);
      const before = filesIn(store);
      const id = await stored(n, "stuck-menu.pdf");
      const withFiles = filesIn(store);
      expect(withFiles).not.toEqual(before);

      const refusing = vi
        .spyOn(getMediaStorage(), "delete")
        .mockRejectedValue(new Error("the bucket refused the delete"));
      try {
        const outcome = await local(list, "media.delete", { id }, ed);
        expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
        expect(refusing).toHaveBeenCalled();
      } finally {
        refusing.mockRestore();
      }
      expect(
        await n.nextly.media.findByID({ id, disableErrors: true })
      ).toBeNull();
      expect(filesIn(store)).toEqual(withFiles);

      // What the job queued with the delete, and the library's own sweep, run once it is due.
      await bootedPendingDeletes(
        () => new Date(Date.now() + 2 * PENDING_DELETE_WINDOW_MS)
      ).finalizeDue();
      expect(filesIn(store)).toEqual(before);
    });

    it("stores no row and no file on an upload's dry run, and deletes nothing on a delete's, reporting its level", async () => {
      const { n, store, list, folderId, ed } = await install(dialect);
      const id = await stored(n, "keep-me.pdf");
      const files = filesIn(store);
      const path = fileOnDisk("draft-menu.pdf", pdfDocument("draft"));

      const upload = await local(
        list,
        "media.upload",
        { file: path, folder: folderId, alt: "Draft" },
        ed,
        { dryRun: true }
      );
      // The plan names the file by its name alone, never its path on this machine.
      expect(upload).toMatchObject({
        status: "planned",
        exitCode: 0,
        plan: { level: "draft", target: { file: "draft-menu.pdf" } },
      });
      expect(await mediaCount(n)).toBe(1);
      expect(filesIn(store)).toEqual(files);

      const removal = await local(list, "media.delete", { id }, ed, {
        dryRun: true,
      });
      // Permanent until a media trash exists, so the plan names the highest level.
      expect(removal).toMatchObject({
        status: "planned",
        exitCode: 0,
        plan: { level: "critical", removesForGood: true },
      });
      expect(await n.nextly.media.findByID({ id })).toMatchObject({ id });
      expect(filesIn(store)).toEqual(files);
    });

    it("refuses a viewer's upload, naming the permission, with nothing stored", async () => {
      const { n, store, list, vi, ed } = await install(dialect);
      const files = filesIn(store);
      const path = fileOnDisk("not-mine.pdf", pdfDocument("viewer"));

      const outcome = await local(
        list,
        "media.upload",
        { file: path, alt: "Not allowed" },
        vi
      );
      expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
      expect(codeOf(outcome)).toBe("ACTING_PERSON_NOT_PERMITTED");
      expect((outcome.error as CliError).what).toContain("`create-media`");
      expect(await mediaCount(n)).toBe(0);
      expect(filesIn(store)).toEqual(files);

      // The controls: the viewer reads through the same path, and the editor's upload is stored.
      expect(await local(list, "media.list", {}, vi)).toMatchObject({
        status: "done",
      });
      expect(
        await local(list, "media.upload", { file: path }, ed)
      ).toMatchObject({ status: "done" });
      expect(await mediaCount(n)).toBe(1);
    });

    it("stores caption and tags in the upload's one write, for an uploader who may not edit", async () => {
      const { n, store, list, up } = await install(dialect);
      const path = fileOnDisk("lunch-menu.pdf", pdfDocument("lunch"));

      const outcome = await local(
        list,
        "media.upload",
        { file: path, caption: "Weekdays only", tags: "menu, lunch" },
        up
      );
      expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
      const { id } = outcome.result as { id: string };
      expect(await n.nextly.media.findByID({ id })).toMatchObject({
        caption: "Weekdays only",
        tags: ["menu", "lunch"],
        uploadedBy: "up",
      });
      expect(await mediaCount(n)).toBe(1);
      expect(filesIn(store).length).toBeGreaterThan(0);
    });

    it("refuses an upload of a path that names no file, or names a folder, with nothing stored", async () => {
      const { n, store, list, ed } = await install(dialect);
      const folder = scratchFolder("nextly-media-ops-not-a-file-");

      for (const file of [join(folder, "missing.pdf"), folder]) {
        const outcome = await local(list, "media.upload", { file }, ed);
        expect(outcome, file).toMatchObject({ status: "failed", exitCode: 1 });
        expect((outcome.error as { code?: string }).code, file).toBe(
          "INVALID_INPUT"
        );
      }
      expect(await mediaCount(n)).toBe(0);
      expect(filesIn(store)).toEqual([]);
    });

    it("refuses a file larger than the site accepts, by name, before reading it, with nothing stored", async () => {
      const { n, store, list, ed } = await install(dialect, {
        fileSize: "1kb",
      });
      const path = fileOnDisk(
        "big.pdf",
        Buffer.concat([pdfDocument("big"), Buffer.alloc(4096, 32)])
      );
      const small = fileOnDisk("small.pdf", pdfDocument("small"));

      for (const dryRun of [true, false]) {
        const outcome = await local(list, "media.upload", { file: path }, ed, {
          dryRun,
        });
        expect(outcome, String(dryRun)).toMatchObject({
          status: "failed",
          exitCode: 1,
        });
        // The command's own refusal, not the media service's after reading it: that one is a
        // validation error.
        expect((outcome.error as { code?: string }).code).toBe("INVALID_INPUT");
      }
      expect(await mediaCount(n)).toBe(0);
      expect(filesIn(store)).toEqual([]);

      // The control: a file under the limit uploads.
      expect(
        await local(list, "media.upload", { file: small }, ed)
      ).toMatchObject({ status: "done" });
    });

    it("refuses a run bound to a plan once the file has changed since, with nothing stored", async () => {
      const { n, store, list, ed } = await install(dialect);
      const path = fileOnDisk("changing.pdf", pdfDocument("before"));
      const planned = await local(list, "media.upload", { file: path }, ed, {
        dryRun: true,
      });
      const plan = planned.plan;
      if (plan === undefined) throw new Error("expected a plan");

      writeFileSync(path, pdfDocument("after, and longer"));
      const outcome = await local(list, "media.upload", { file: path }, ed, {
        boundTo: { planId: plan.id, fingerprint: plan.fingerprint },
      });
      expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
      expect(await mediaCount(n)).toBe(0);
      expect(filesIn(store)).toEqual([]);

      // The control: bound to a plan of the file as it is now, it uploads.
      const again = await local(list, "media.upload", { file: path }, ed, {
        dryRun: true,
      });
      if (again.plan === undefined) throw new Error("expected a plan");
      expect(
        await local(list, "media.upload", { file: path }, ed, {
          boundTo: {
            planId: again.plan.id,
            fingerprint: again.plan.fingerprint,
          },
        })
      ).toMatchObject({ status: "done" });
    });

    it("plans and makes a delete for a person who may delete media but not read it", async () => {
      const { n, list, rm } = await install(dialect);
      const id = await stored(n, "unseen.pdf");

      const planned = await local(list, "media.delete", { id }, rm, {
        dryRun: true,
      });
      // Named by its id alone: the person may not read the item.
      expect(planned).toMatchObject({
        status: "planned",
        plan: { level: "critical", target: { id } },
      });
      expect(await n.nextly.media.findByID({ id })).toMatchObject({ id });

      const outcome = await local(list, "media.delete", { id }, rm);
      expect(outcome).toMatchObject({
        status: "done",
        result: { id, originalFilename: null },
      });
      expect(
        await n.nextly.media.findByID({ id, disableErrors: true })
      ).toBeNull();
    });

    it("uploads a format the site allows beyond the defaults when its type is stated", async () => {
      const { n, list, ed } = await install(dialect, {
        additionalMimeTypes: ["text/csv"],
      });
      const path = fileOnDisk(
        "prices.csv",
        Buffer.from("item,price\nsoup,4\n")
      );

      // The control: the name alone says no type the site accepts.
      const unnamed = await local(list, "media.upload", { file: path }, ed);
      expect(unnamed).toMatchObject({ status: "failed", exitCode: 1 });
      expect(await mediaCount(n)).toBe(0);

      const outcome = await local(
        list,
        "media.upload",
        { file: path, mimeType: "text/csv" },
        ed
      );
      expect(outcome).toMatchObject({
        status: "done",
        result: { originalFilename: "prices.csv", mimeType: "text/csv" },
      });
      expect(await mediaCount(n)).toBe(1);
    });

    it("refuses a viewer's delete, naming the permission, with the item kept", async () => {
      const { n, list, vi } = await install(dialect);
      const id = await stored(n, "keep.pdf");

      const outcome = await local(list, "media.delete", { id }, vi);
      expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
      expect(codeOf(outcome)).toBe("ACTING_PERSON_NOT_PERMITTED");
      expect((outcome.error as CliError).what).toContain("`delete-media`");
      expect(await n.nextly.media.findByID({ id })).toMatchObject({ id });
    });
  }
);
