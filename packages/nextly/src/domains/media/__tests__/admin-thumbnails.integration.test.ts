/**
 * An image's admin thumbnails and main color, on every dialect: made at
 * upload and on Replace, stored beside the original as the 480 px thumbnail
 * is, recorded on the item, and handed out only by the admin's own gated
 * media mount.
 *
 * What the storage holds is read from the storage itself (its own listing,
 * and `exists`), not from what the record says, so a file stored under a name
 * the record does not show, or one never stored, reads as such. The published
 * reads (the Direct API, a populated upload field, the public media mount)
 * are each asked, and each must lack the three fields.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMediaHandlers } from "../../../api/media-handlers";
import { defineCollection, text, upload } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { ServiceContainer } from "../../../services/index";
import { getMediaStorage } from "../../../storage/storage";
import { seedPlainAuthor } from "../../releases/__tests__/helpers/live-author";
import { storedFilesOf, type MediaFilesRecord } from "../stored-files";

type Doc = Record<string, unknown>;

/** The admin-only fields, by the name a read gives them and by their column's. */
const ADMIN_FIELDS = [
  "thumbnail96Url",
  "thumbnail320Url",
  "mainColor",
  "thumbnail_96_url",
  "thumbnail_320_url",
  "main_color",
];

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
  const slug = `thumbs-${randomUUID().slice(0, 8)}`;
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

/** A PNG of `width` by `height`, mostly `color`. */
const picture = (width: number, height: number, color: string) =>
  sharp({ create: { width, height, channels: 3, background: color } })
    .png()
    .toBuffer();

/** A request to the admin's gated mount (`requireAuth`) or the public one. */
async function call(
  method: "GET" | "POST",
  path: string[],
  options: { key?: string; body?: FormData; query?: string; gated: boolean }
): Promise<{ status: number; json: Doc }> {
  const handlers = createMediaHandlers(
    options.gated ? { requireAuth: true } : undefined
  );
  const base = options.gated ? "admin/api/media" : "api/media";
  const res = await handlers[method](
    new Request(
      `http://localhost/${base}/${path.join("/")}${options.query ?? ""}`,
      {
        method,
        headers: options.key ? { authorization: `Bearer ${options.key}` } : {},
        ...(options.body ? { body: options.body } : {}),
      }
    ),
    { params: Promise.resolve({ path }) }
  );
  return { status: res.status, json: (await res.json()) as Doc };
}

/** A form carrying one image file. */
function imageForm(data: Buffer, name: string): FormData {
  const form = new FormData();
  form.append(
    "file",
    new File([new Uint8Array(data)], name, { type: "image/png" })
  );
  return form;
}

describe.each(getConfiguredTestDialects())(
  "an image's admin thumbnails and main color (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let editor: string;

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        seedPublic: true,
        collections: [
          defineCollection({
            slug: "thumbposts",
            fields: [
              text({ name: "title" }),
              upload({ name: "cover", relationTo: "media" }),
            ],
          }),
        ],
      });
      editor = await keyWith(t, ["read-media", "create-media", "update-media"]);
    });

    afterAll(async () => {
      await t?.destroy();
    });

    async function row(id: string): Promise<Doc> {
      const [found] = await t.adapter.select<Doc>("media", {
        where: { and: [{ column: "id", op: "=", value: id }] },
      });
      if (!found) throw new Error(`no media row ${id}`);
      return found;
    }

    /** Every file the media storage lists, by its stored path. */
    async function listed(): Promise<string[]> {
      const adapter = getMediaStorage().getAdapterForCollection("media");
      const paths: string[] = [];
      for await (const entry of adapter.list!()) paths.push(entry.path);
      return paths;
    }

    /** Upload an image through the admin's gated mount. */
    async function uploadImage(color = "#2a5fc4"): Promise<Doc> {
      const uploaded = await call("POST", [], {
        key: editor,
        gated: true,
        body: imageForm(await picture(1200, 800, color), "sky.png"),
      });
      expect(uploaded.status).toBe(201);
      return uploaded.json.item as Doc;
    }

    it("stores the original, its thumbnail and two admin thumbnails, and records them", async () => {
      const before = new Set(await listed());
      const item = await uploadImage();

      const added = (await listed()).filter(path => !before.has(path));
      expect(added).toHaveLength(4);
      expect(
        added.filter(path => /-thumb_96_sky\.webp$/.test(path))
      ).toHaveLength(1);
      expect(
        added.filter(path => /-thumb_320_sky\.webp$/.test(path))
      ).toHaveLength(1);
      expect(added.filter(path => /-thumb_sky\.png$/.test(path))).toHaveLength(
        1
      );

      const stored = await row(String(item.id));
      expect(stored.thumbnail96Url).toMatch(/thumb_96_sky\.webp$/);
      expect(stored.thumbnail320Url).toMatch(/thumb_320_sky\.webp$/);
      expect(stored.mainColor).toMatch(/^#[0-9a-f]{6}$/);
      // The record locates every file the storage holds for it.
      expect(
        storedFilesOf(stored as unknown as MediaFilesRecord).paths.sort()
      ).toEqual(added.sort());
    });

    it("hands the three out on the admin's own answers: upload, one item, the list, by ids and folder contents", async () => {
      const item = await uploadImage();
      const id = String(item.id);
      const fromUpload = item;
      // One item and folder contents are sent bare; a list as `{ items }`.
      const one = (await call("GET", [id], { key: editor, gated: true }))
        .json as Doc;
      const list = (
        (await call("GET", [], { key: editor, gated: true })).json
          .items as Doc[]
      ).find(each => each.id === id);
      const byIds = (
        (
          await call("GET", [], {
            key: editor,
            gated: true,
            query: `?ids=${id}`,
          })
        ).json.items as Doc[]
      ).find(each => each.id === id);
      const contents = (
        (
          await call("GET", ["folders", "root", "contents"], {
            key: editor,
            gated: true,
          })
        ).json as unknown as { files: Doc[] }
      ).files.find(each => each.id === id);

      for (const answer of [fromUpload, one, list, byIds, contents]) {
        expect(answer).toBeDefined();
        expect(answer).toMatchObject({
          thumbnail96Url: expect.stringMatching(/thumb_96_sky\.webp$/),
          thumbnail320Url: expect.stringMatching(/thumb_320_sky\.webp$/),
          mainColor: expect.stringMatching(/^#[0-9a-f]{6}$/),
        });
      }
    });

    it("keeps them out of the Direct API, a populated upload field and the public mount", async () => {
      const item = await uploadImage();
      const id = String(item.id);
      // Recorded, so their absence below is the reads leaving them out.
      expect((await row(id)).thumbnail96Url).toBeTruthy();

      const direct = (await t.nextly.media.findByID({ id })) as Doc | null;
      const created = await t
        .getService("collectionsHandler")
        .createEntry(
          { collectionName: "thumbposts", overrideAccess: true },
          { title: "Home", cover: id }
        );
      const read = await t.nextly.find({
        collection: "thumbposts",
        where: { id: { equals: String((created.data as Doc).id) } },
        depth: 1,
      });
      const cover = (read.items[0] as Doc).cover as Doc;
      const publicOne = await call("GET", [id], { gated: false });
      expect(publicOne.status).toBe(200);

      for (const answer of [direct, cover, publicOne.json]) {
        expect(answer).toMatchObject({ id });
        for (const field of ADMIN_FIELDS) {
          expect(field in (answer as Doc)).toBe(false);
        }
      }
    });

    it("keeps them out of every media event's payload: upload, Replace and delete", async () => {
      const item = await uploadImage();
      const id = String(item.id);
      const replaced = await call("POST", [id, "replace"], {
        key: editor,
        gated: true,
        body: imageForm(await picture(700, 700, "#c4302a"), "roof.png"),
      });
      expect(replaced.status).toBe(200);
      await t.getService("mediaService").delete(id, {});

      const events = (
        await t.adapter.select<{
          type: string;
          resourceId: string | null;
          payload: unknown;
        }>("nextly_events", {
          where: { and: [{ column: "resourceId", op: "=", value: id }] },
        })
      ).map(event => ({
        type: event.type,
        payload: (typeof event.payload === "string"
          ? JSON.parse(event.payload)
          : event.payload) as { data?: Doc; previous?: Doc | null },
      }));
      // Each event was recorded, so their lacking the fields means something.
      expect(events.map(event => event.type).sort()).toEqual(
        expect.arrayContaining([
          "media.deleted",
          "media.updated",
          "media.uploaded",
        ])
      );
      for (const { type, payload } of events) {
        for (const row of [payload.data, payload.previous]) {
          if (!row) continue;
          for (const field of ADMIN_FIELDS) {
            expect(field in row, `${type} carries ${field}`).toBe(false);
          }
        }
      }
    });

    it("makes the new file's on Replace and removes the old ones once it commits", async () => {
      const item = await uploadImage("#2a5fc4");
      const id = String(item.id);
      const oldFiles = storedFilesOf(
        (await row(id)) as unknown as MediaFilesRecord
      ).paths;
      expect(oldFiles).toHaveLength(4);

      const replaced = await call("POST", [id, "replace"], {
        key: editor,
        gated: true,
        body: imageForm(await picture(900, 900, "#c4302a"), "roof.png"),
      });

      expect(replaced.status).toBe(200);
      const answer = replaced.json.item as Doc;
      expect(answer).toMatchObject({
        thumbnail96Url: expect.stringMatching(/thumb_96_roof\.webp$/),
        thumbnail320Url: expect.stringMatching(/thumb_320_roof\.webp$/),
      });
      const newFiles = storedFilesOf(
        (await row(id)) as unknown as MediaFilesRecord
      ).paths;
      expect(newFiles).toHaveLength(4);
      for (const path of newFiles) {
        expect(await getMediaStorage().exists(path, "media")).toBe(true);
      }
      for (const path of oldFiles) {
        expect(await getMediaStorage().exists(path, "media")).toBe(false);
      }
      // The new picture's color, not the old one's: red, not blue.
      const color = Number.parseInt(
        String((await row(id)).mainColor).slice(1),
        16
      );
      expect((color >> 16) & 0xff).toBeGreaterThan(color & 0xff);
    });
  }
);
