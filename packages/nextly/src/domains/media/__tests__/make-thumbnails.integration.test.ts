/**
 * `nextly media make-thumbnails` over a real database and storage, on every
 * dialect: an image uploaded before admin thumbnails existed is given both,
 * and its main color, named and stored as an upload stores them; an item
 * lacking one is given only that one; an item replaced or deleted while its
 * thumbnails are made keeps nothing of the run; an item whose record's
 * commit landed although its answer was lost keeps the files the row names;
 * an item whose original is gone is named and left, and the run goes on.
 *
 * An older item is made by uploading one and then taking its admin
 * thumbnails away, files and fields, so it is what an upgraded library holds.
 * What the storage holds is read from the storage's own listing, not from
 * what the record says.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { getImageProcessor } from "../../../storage/image-processor";
import { getMediaStorage } from "../../../storage/storage";
import { makeThumbnails, type MakeThumbnailsDeps } from "../make-thumbnails";
import { storedFilesOf, type MediaFilesRecord } from "../stored-files";

type Doc = Record<string, unknown>;

describe.each(getConfiguredTestDialects())(
  "making admin thumbnails for older images (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
    });

    afterAll(async () => {
      await t?.destroy();
    });

    const where = (id: string) => ({
      and: [{ column: "id", op: "=" as const, value: id }],
    });

    async function row(id: string): Promise<Doc | undefined> {
      const [found] = await t.adapter.select<Doc>("media", {
        where: where(id),
      });
      return found;
    }

    /** Every file the media storage lists, by its stored path. */
    async function listed(): Promise<string[]> {
      const adapter = getMediaStorage().getAdapterForCollection("media");
      const paths: string[] = [];
      for await (const entry of adapter.list!()) paths.push(entry.path);
      return paths;
    }

    /** Upload a PNG, as an editor would. */
    async function uploadImage(name: string, color: string): Promise<string> {
      const data = await sharp({
        create: { width: 900, height: 600, channels: 3, background: color },
      })
        .png()
        .toBuffer();
      const item = await t.nextly.media.upload({
        file: { data, name, mimetype: "image/png", size: data.length },
      });
      return String((item as { id: string }).id);
    }

    /**
     * Take away the item's admin thumbnails named by `boxes`, file and field,
     * and its main color: an item from before they existed.
     */
    async function makeOlder(
      id: string,
      boxes: readonly (96 | 320)[] = [96, 320]
    ): Promise<void> {
      const now = (await row(id))!;
      const changes: Doc = { mainColor: null };
      for (const box of boxes) {
        const field = box === 96 ? "thumbnail96Url" : "thumbnail320Url";
        const path = storedFilesOf(
          now as unknown as MediaFilesRecord
        ).paths.find(each => each.includes(`thumb_${box}_`));
        expect(
          path,
          `the ${box} px file of ${id} must be stored`
        ).toBeDefined();
        await getMediaStorage().delete(path!, "media");
        changes[field] = null;
      }
      await t.adapter.update("media", changes, where(id));
    }

    /** What the run needs, as the CLI hands it over, with `storage` wrapped. */
    function deps(
      storage: MakeThumbnailsDeps["storage"] = getMediaStorage()
    ): MakeThumbnailsDeps {
      return {
        adapter: t.adapter,
        storage,
        source: getMediaStorage().getAdapterForCollection("media"),
        images: getImageProcessor(),
        logger: { warn: () => undefined },
      };
    }

    it("gives an older image both admin thumbnails and its color, stored as an upload stores them", async () => {
      const id = await uploadImage("meadow.png", "#3a8f2c");
      await makeOlder(id);
      const before = new Set(await listed());

      const report = await makeThumbnails(deps());

      expect(report.failed).toEqual([]);
      expect(report.made).toBeGreaterThanOrEqual(1);
      const added = (await listed()).filter(path => !before.has(path));
      // The two admin thumbnails alone: the 480 px one is never remade.
      expect(added).toHaveLength(2);
      expect(
        added.filter(p => p.endsWith("-thumb_96_meadow.webp"))
      ).toHaveLength(1);
      expect(
        added.filter(p => p.endsWith("-thumb_320_meadow.webp"))
      ).toHaveLength(1);
      const now = (await row(id))!;
      expect(now.thumbnail96Url).toMatch(/thumb_96_meadow\.webp$/);
      expect(now.thumbnail320Url).toMatch(/thumb_320_meadow\.webp$/);
      expect(now.mainColor).toMatch(/^#[0-9a-f]{6}$/);
      // The record locates every file it made, so a delete removes them.
      const located = storedFilesOf(now as unknown as MediaFilesRecord).paths;
      for (const path of added) expect(located).toContain(path);

      // Run again: nothing lacks them, so nothing is touched.
      const again = await makeThumbnails(deps());
      expect(again).toEqual({
        made: 0,
        failed: [],
        skipped: [],
        changed: 0,
        stopped: false,
      });
    });

    it("gives an item lacking one thumbnail only that one, keeping the other's file and address", async () => {
      const id = await uploadImage("dune.png", "#c49a2a");
      const kept = (await row(id))!.thumbnail96Url;
      await makeOlder(id, [320]);
      const before = new Set(await listed());

      // Counted as stored, not only as left behind: making the other one
      // again and removing it would leave the same files.
      const storage = getMediaStorage();
      const stored: string[] = [];
      await makeThumbnails(
        deps({
          upload: async (buffer, options) => {
            stored.push(options.filename);
            return storage.upload(buffer, options);
          },
          delete: (path, collection) => storage.delete(path, collection),
        })
      );

      expect(stored).toEqual(["thumb_320_dune.webp"]);

      const added = (await listed()).filter(path => !before.has(path));
      expect(added).toHaveLength(1);
      expect(added[0]).toMatch(/-thumb_320_dune\.webp$/);
      const now = (await row(id))!;
      expect(now.thumbnail96Url).toBe(kept);
      expect(now.thumbnail320Url).toMatch(/thumb_320_dune\.webp$/);
    });

    it("keeps a thumbnail the item gained while the run made its own, and removes the run's copy", async () => {
      const id = await uploadImage("gained.png", "#2ac49a");
      await makeOlder(id);
      const before = new Set(await listed());
      const storage = getMediaStorage();
      const theirs = "https://elsewhere.example/thumb_96_gained.webp";
      // Another run records its 96 px thumbnail between this run storing
      // both and recording them.
      const racing: MakeThumbnailsDeps["storage"] = {
        upload: async (buffer, options) => {
          const stored = await storage.upload(buffer, options);
          if (options.filename === "thumb_320_gained.webp") {
            await t.adapter.update(
              "media",
              { thumbnail96Url: theirs },
              where(id)
            );
          }
          return stored;
        },
        delete: (path, collection) => storage.delete(path, collection),
      };

      const report = await makeThumbnails(deps(racing));

      expect(report.failed).toEqual([]);
      const now = (await row(id))!;
      expect(now.thumbnail96Url).toBe(theirs);
      expect(now.thumbnail320Url).toMatch(/thumb_320_gained\.webp$/);
      const added = (await listed()).filter(path => !before.has(path));
      expect(added).toHaveLength(1);
      expect(added[0]).toMatch(/-thumb_320_gained\.webp$/);
    });

    it.each(["replaced", "deleted"] as const)(
      "records nothing for an item %s while its thumbnails are made, and removes what it stored",
      async change => {
        const id = await uploadImage(`${change}.png`, "#5a2ac4");
        await makeOlder(id);
        const before = new Set(await listed());
        const storage = getMediaStorage();
        // The change lands between the files being stored and recorded.
        const changing: MakeThumbnailsDeps["storage"] = {
          upload: async (buffer, options) => {
            const stored = await storage.upload(buffer, options);
            if (options.filename.includes(`thumb_320_${change}`)) {
              if (change === "deleted") {
                await t.adapter.delete("media", where(id));
              } else {
                await t.adapter.update(
                  "media",
                  { filename: `replaced-${String(Date.now())}.png` },
                  where(id)
                );
              }
            }
            return stored;
          },
          delete: (path, collection) => storage.delete(path, collection),
        };

        const report = await makeThumbnails(deps(changing));

        expect(report.changed).toBe(1);
        expect((await listed()).filter(path => !before.has(path))).toEqual([]);
        const now = await row(id);
        if (change === "deleted") expect(now).toBeUndefined();
        else {
          expect(now!.thumbnail96Url).toBeNull();
          expect(now!.thumbnail320Url).toBeNull();
          expect(now!.mainColor).toBeNull();
          // Left lacking them, for the next run to do from the new file.
          await t.adapter.delete("media", where(id));
        }
      }
    );

    it("keeps the files the row names when the commit landed but its answer was lost", async () => {
      const id = await uploadImage("lost.png", "#8a2ac4");
      await makeOlder(id);
      const before = new Set(await listed());
      // The record's transaction commits on the real database, and then the
      // error a dropped connection gives arrives instead of its answer; the
      // read back after it gets through.
      let answers = 0;
      const lostAnswer: MakeThumbnailsDeps["adapter"] = {
        select: (table, options) => t.adapter.select(table, options),
        transaction: async (work, options) => {
          const result = await t.adapter.transaction(work, options);
          answers += 1;
          if (answers === 1) {
            throw new Error(
              "Connection lost: The server closed the connection."
            );
          }
          return result;
        },
      };

      const report = await makeThumbnails({ ...deps(), adapter: lostAnswer });

      expect(report.failed).toEqual([]);
      expect(report.made).toBe(1);
      const now = (await row(id))!;
      expect(now.thumbnail96Url).toMatch(/thumb_96_lost\.webp$/);
      expect(now.thumbnail320Url).toMatch(/thumb_320_lost\.webp$/);
      // Both files the row names are still stored, and located by it.
      const added = (await listed()).filter(path => !before.has(path));
      expect(added).toHaveLength(2);
      const located = storedFilesOf(now as unknown as MediaFilesRecord).paths;
      for (const path of added) expect(located).toContain(path);
    });

    it("names an item whose original is gone, leaves it, and does the rest", async () => {
      const gone = await uploadImage("gone.png", "#222222");
      const fine = await uploadImage("fine.png", "#dddddd");
      await makeOlder(gone);
      await makeOlder(fine);
      await getMediaStorage().delete(
        String((await row(gone))!.filename),
        "media"
      );

      const report = await makeThumbnails(deps());

      expect(report.failed).toEqual([
        {
          id: gone,
          name: "gone.png",
          reason: "its file is missing from storage",
        },
      ]);
      expect((await row(gone))!.thumbnail96Url).toBeNull();
      expect((await row(fine))!.thumbnail96Url).toMatch(/thumb_96_fine\.webp$/);
      await t.adapter.delete("media", where(gone));
    });
  }
);
