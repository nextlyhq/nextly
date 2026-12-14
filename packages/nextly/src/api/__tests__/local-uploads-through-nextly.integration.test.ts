/**
 * A file uploaded to local disk is kept outside `public/`, so Next.js never
 * serves it as a static file, and every request for it passes through
 * Nextly's own route, with the headers and the read check its
 * `/api/media/<id>/raw` address has.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { existsSync } from "node:fs";
import { mkdir, readdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import { resetSessionStandingForTests } from "../../auth/session/session-standing";
import type { ApiKeyService } from "../../domains/auth/services/api-key-service";
import { defineCollection, text } from "../../config";
import { PUBLIC_ROLE_SLUG } from "../../domains/auth/services/public-role";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { pdfDocument } from "../../services/upload-validation/__tests__/format-fixtures";
import { LocalStorageAdapter } from "../../storage/adapters/local-adapter";
import { getMediaStorage } from "../../storage/storage";
import { createMediaHandlers } from "../media-handlers";
import { createUploadsHandlers } from "../uploads";

const ORIGIN = "http://localhost";

/** Every file below `dir`, relative to it; none when it does not exist. */
async function filesBelow(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .sort();
}

/** A GET of a stored file's `/uploads/...` address, signed out unless `headers` carry a credential. */
function getUploads(
  url: string,
  headers: Record<string, string> = {}
): Promise<Response> {
  return createUploadsHandlers().GET(
    new Request(`${ORIGIN}${url}`, { headers })
  );
}

/** A session's cookie for `userId` holding `roleIds`, as the admin signs one. */
async function sessionOf(
  userId: string,
  roleIds: string[]
): Promise<Record<string, string>> {
  const token = await signAccessToken(
    buildClaims({
      userId,
      email: `${userId}@example.com`,
      name: userId,
      image: null,
      roleIds,
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  return { cookie: `nextly_session=${token}` };
}

/**
 * A GET of a stored address through the media route's `file` path, on the
 * admin's gated mount or the public one: how the admin draws local media.
 */
function getThroughMount(
  address: string,
  options: { gated: boolean; headers?: Record<string, string> }
): Promise<Response> {
  const base = options.gated ? "/admin/api/media" : "/api/media";
  const segments = address.split("/").filter(Boolean).map(decodeURIComponent);
  return createMediaHandlers({ requireAuth: options.gated }).GET(
    new Request(`${ORIGIN}${base}/file${address}`, {
      headers: { origin: ORIGIN, ...options.headers },
    }),
    { params: Promise.resolve({ path: ["file", ...segments] }) }
  );
}

/** The year a generated key's answer is kept, by any cache. */
const KEPT_A_YEAR = "public, max-age=31536000, immutable";

/** The year a generated key's answer is kept on the admin's mount, by the browser alone. */
const KEPT_A_YEAR_PRIVATELY = "private, max-age=31536000, immutable";

/** A signed-out GET of an item's raw address on the public mount. */
function getRaw(id: string): Promise<Response> {
  return createMediaHandlers({ requireAuth: false }).GET(
    new Request(`${ORIGIN}/api/media/${id}/raw`, {
      headers: { origin: ORIGIN },
    }),
    { params: Promise.resolve({ path: [id, "raw"] }) }
  );
}

describe.each(getConfiguredTestDialects())(
  "local uploads are served through Nextly (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let publicId: string;
    /** A person whose role reads media, and one whose role reads nothing. */
    let reader: { id: string; roleId: string; key: string };
    let stranger: { id: string; roleId: string; key: string };
    /** A person whose role reads the documents collection, and not media. */
    let docReader: { id: string; roleId: string; key: string };

    /** Sets the Public role's permissions to exactly `slugs`. */
    async function setPublic(slugs: string[]): Promise<void> {
      const ids = (await t.nextly.permissions.find({ limit: 1000 })).items
        .filter(permission => slugs.includes(permission.slug))
        .map(permission => String(permission.id));
      await t.nextly.roles.setPermissions({
        roleId: publicId,
        permissionIds: ids,
      });
    }

    async function uploadPdf(name: string) {
      const pdf = pdfDocument(name);
      return t.nextly.media.upload({
        file: {
          data: pdf,
          name: `${name}.pdf`,
          mimetype: "application/pdf",
          size: pdf.length,
        },
      });
    }

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        // A new site's boot: the Public role and its grants, as seeded.
        seedPublic: true,
        // A collection of the site's own, whose files a second local
        // storage keeps.
        collections: [
          defineCollection({
            slug: "documents",
            fields: [text({ name: "title" })],
          }),
        ],
      });
      const publicRole = (await t.nextly.roles.find({ limit: 100 })).items.find(
        found => found.slug === PUBLIC_ROLE_SLUG
      );
      if (!publicRole) throw new Error("boot seeding made no Public role");
      publicId = String(publicRole.id);

      const direct = t.nextly as unknown as {
        users: {
          create(a: {
            email: string;
            password: string;
            data: Record<string, unknown>;
          }): Promise<{ item: { id: string } }>;
        };
        roles: {
          create(a: {
            data: Record<string, unknown>;
          }): Promise<{ item: { id: string } }>;
        };
      };
      const permissions = (await t.nextly.permissions.find({ limit: 1000 }))
        .items;
      // The first person made owns the site and may read anything, so one
      // is made before the two the tests use.
      await direct.users.create({
        email: "owner@example.com",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });
      const keys = t.getService("apiKeyService") as unknown as ApiKeyService;
      async function person(name: string, slugs: string[]) {
        const roleId = (
          await direct.roles.create({
            data: {
              name,
              slug: name,
              permissionIds: permissions
                .filter(permission => slugs.includes(permission.slug))
                .map(permission => permission.id),
            },
          })
        ).item.id;
        const id = (
          await direct.users.create({
            email: `${name}@example.com`,
            password: "Password123!",
            data: { name, isActive: true, roles: [roleId] },
          })
        ).item.id;
        const key = (
          await keys.createApiKey(id, {
            name: `${name} key`,
            tokenType: "read-only",
            expiresIn: "unlimited",
          })
        ).key;
        return { id: String(id), roleId: String(roleId), key };
      }
      reader = await person("media-readers", ["read-media"]);
      // A role holds at least one grant: any read but the media library's.
      const other = permissions.find(
        permission =>
          permission.slug.startsWith("read-") &&
          permission.slug !== "read-media"
      );
      if (!other) throw new Error("no read permission besides read-media");
      stranger = await person("strangers", [other.slug]);
      docReader = await person("doc-readers", ["read-documents"]);
    }, 120_000);

    afterAll(async () => {
      resetSessionStandingForTests();
      await t?.destroy();
    });

    /** Runs `work` while the Public role holds every grant it holds now but `read-media`. */
    async function withoutPublicMedia(work: () => Promise<void>) {
      const held = (await t.nextly.roles.getPermissions({ id: publicId })).map(
        permission => permission.slug
      );
      await setPublic(held.filter(slug => slug !== "read-media"));
      try {
        await work();
      } finally {
        await setPublic(held);
      }
    }

    it("keeps a new upload outside public/, so Next.js never serves it", async () => {
      const item = await uploadPdf("outside-public");

      expect(await filesBelow(join(t.basePath, "public"))).toEqual([]);
      const stored = item.url.replace(/^\/uploads\//, "");
      expect(await filesBelow(join(t.basePath, ".nextly/uploads"))).toContain(
        stored
      );
    });

    it("answers at its /uploads address with the headers of its raw address", async () => {
      const item = await uploadPdf("same-headers");
      const uploads = await getUploads(item.url);
      const raw = await getRaw(item.id);

      expect(uploads.status).toBe(200);
      expect(raw.status).toBe(200);
      for (const name of [
        "content-type",
        "x-content-type-options",
        "content-disposition",
        "etag",
      ]) {
        expect(uploads.headers.get(name)).toBe(raw.headers.get(name));
      }
    });

    it("serves anyone while visitors may read media, kept by any cache for a year", async () => {
      const item = await uploadPdf("anyone");
      const answer = await getUploads(item.url);
      expect(answer.status).toBe(200);
      expect(answer.headers.get("cache-control")).toBe(KEPT_A_YEAR);
    });

    it("refuses its /uploads address to a visitor who may not read media, as its raw address does, kept by nobody", async () => {
      const item = await uploadPdf("not-public");
      await withoutPublicMedia(async () => {
        expect((await getRaw(item.id)).status).toBe(404);
        const refused = await getUploads(item.url);
        expect(refused.status).toBe(404);
        expect(refused.headers.get("cache-control")).toBe("no-store");
      });
    });

    it("serves a signed-in caller who may read media when visitors may not, never to a shared cache", async () => {
      const item = await uploadPdf("gated");
      await withoutPublicMedia(async () => {
        for (const credential of [
          await sessionOf(reader.id, [reader.roleId]),
          { authorization: `Bearer ${reader.key}` },
        ]) {
          const answer = await getUploads(item.url, credential);
          expect(answer.status).toBe(200);
          const kept = answer.headers.get("cache-control") ?? "";
          expect(kept).toBe("private, no-store");
          // What a CDN reads: an answer for one caller is never public.
          expect(kept).not.toMatch(/public|s-maxage/);
          expect(answer.headers.get("content-type")).toBe("application/pdf");
        }
      });
    });

    it("refuses a signed-in caller who may not read media when visitors may not", async () => {
      const item = await uploadPdf("gated-refused");
      await withoutPublicMedia(async () => {
        for (const credential of [
          await sessionOf(stranger.id, [stranger.roleId]),
          { authorization: `Bearer ${stranger.key}` },
        ]) {
          const refused = await getUploads(item.url, credential);
          expect(refused.status).toBe(404);
          expect(refused.headers.get("cache-control")).toBe("no-store");
        }
      });
    });

    describe("drawn by the admin through its gated mount", () => {
      it("serves a signed-in reader a local file by its address, kept privately for a year, though visitors may not read media", async () => {
        const item = await uploadPdf("admin-draws");
        await withoutPublicMedia(async () => {
          const credential = await sessionOf(reader.id, [reader.roleId]);
          const answer = await getThroughMount(item.url, {
            gated: true,
            headers: credential,
          });
          expect(answer.status).toBe(200);
          // A generated key never names other bytes, so a reload asks for
          // none of a page's files again; never public, so no shared cache.
          expect(answer.headers.get("cache-control")).toBe(
            KEPT_A_YEAR_PRIVATELY
          );
          expect(answer.headers.get("content-type")).toBe("application/pdf");
          const again = await getThroughMount(item.url, {
            gated: true,
            headers: {
              ...credential,
              "if-none-match": answer.headers.get("etag") ?? "",
            },
          });
          expect(again.status).toBe(304);
        });
      });

      it("keeps revalidating a file placed by hand, and keeps a year a generated file an earlier version left in public/uploads", async () => {
        const credential = await sessionOf(reader.id, [reader.roleId]);

        // Placed by hand under a name no upload generates: its address can
        // name other bytes tomorrow.
        const placed = "2025/02/placed-by-hand.pdf";
        await mkdir(join(t.basePath, ".nextly/uploads/2025/02"), {
          recursive: true,
        });
        await writeFile(
          join(t.basePath, ".nextly/uploads", placed),
          pdfDocument("placed")
        );
        const byHand = await getThroughMount(`/uploads/${placed}`, {
          gated: true,
          headers: credential,
        });
        expect(byHand.status).toBe(200);
        expect(byHand.headers.get("cache-control")).toBe(
          "private, max-age=0, must-revalidate"
        );

        // An upload an earlier version kept in public/uploads, under the
        // generated key it was given then, is still a generated key.
        const item = await uploadPdf("kept-in-public");
        const stored = item.url.replace(/^\/uploads\//, "");
        const before = join(t.basePath, "public/uploads", stored);
        await mkdir(dirname(before), { recursive: true });
        await rename(join(t.basePath, ".nextly/uploads", stored), before);
        const fromBefore = await getThroughMount(item.url, {
          gated: true,
          headers: credential,
        });
        expect(fromBefore.status).toBe(200);
        expect(fromBefore.headers.get("cache-control")).toBe(
          KEPT_A_YEAR_PRIVATELY
        );
      });

      it("never keeps a refusal, a missing file or a span past the end as immutable", async () => {
        const item = await uploadPdf("admin-errors");
        const credential = await sessionOf(reader.id, [reader.roleId]);
        const strangerSession = await sessionOf(stranger.id, [stranger.roleId]);
        await withoutPublicMedia(async () => {
          const answers = [
            // Refused: a person who may not read media, and a visitor.
            await getThroughMount(item.url, {
              gated: true,
              headers: strangerSession,
            }),
            await getThroughMount(item.url, { gated: true }),
            // Missing, under a key of the generated shape.
            await getThroughMount(item.url.replace(/\.pdf$/, "-gone.pdf"), {
              gated: true,
              headers: credential,
            }),
            // A span past the end of a file that is there.
            await getThroughMount(item.url, {
              gated: true,
              headers: { ...credential, range: "bytes=99999999-" },
            }),
          ];
          expect(answers.map(answer => answer.status)).toEqual([
            404, 404, 404, 416,
          ]);
          for (const answer of answers) {
            expect(answer.headers.get("cache-control") ?? "").not.toMatch(
              /immutable|max-age=31536000/
            );
          }
        });
      });

      it("refuses a person who may not read media, and a visitor, when visitors may not read it", async () => {
        const item = await uploadPdf("admin-refused");
        await withoutPublicMedia(async () => {
          const refused = await getThroughMount(item.url, {
            gated: true,
            headers: await sessionOf(stranger.id, [stranger.roleId]),
          });
          // Refused as if absent, as the uploads route refuses, and kept by
          // nobody: the same request may be allowed once the person may.
          expect(refused.status).toBe(404);
          expect(refused.headers.get("cache-control")).toBe("no-store");
          const visitor = await getThroughMount(item.url, { gated: true });
          expect(visitor.status).toBe(404);
          expect(visitor.headers.get("cache-control")).toBe("no-store");
        });

        // A public image of the site's own is no media file: it is sent on
        // to itself whoever asks, rather than refused for want of media.
        const logo = await getThroughMount("/images/logo.png", {
          gated: true,
          headers: await sessionOf(stranger.id, [stranger.roleId]),
        });
        expect(logo.status).toBe(302);
        expect(logo.headers.get("location")).toBe("/images/logo.png");
      });

      it("has no such path on the public mount", async () => {
        const item = await uploadPdf("public-mount");
        expect((await getThroughMount(item.url, { gated: false })).status).toBe(
          404
        );
      });

      it("sends an address no local storage holds on to itself, and never to another host", async () => {
        const credential = await sessionOf(reader.id, [reader.roleId]);
        const elsewhere = await getThroughMount("/images/logo.png", {
          gated: true,
          headers: credential,
        });
        expect(elsewhere.status).toBe(302);
        expect(elsewhere.headers.get("location")).toBe("/images/logo.png");

        // A same-site image whose address needs its query keeps it.
        const optimized = await createMediaHandlers({ requireAuth: true }).GET(
          new Request(
            `${ORIGIN}/admin/api/media/file/_next/image?url=%2Fimages%2Fhero.jpg&w=640&q=75`,
            { headers: { origin: ORIGIN, ...credential } }
          ),
          { params: Promise.resolve({ path: ["file", "_next", "image"] }) }
        );
        expect(optimized.status).toBe(302);
        expect(optimized.headers.get("location")).toBe(
          "/_next/image?url=%2Fimages%2Fhero.jpg&w=640&q=75"
        );

        // An empty first segment would make `//host/...`, another host.
        const offSite = await createMediaHandlers({ requireAuth: true }).GET(
          new Request(`${ORIGIN}/admin/api/media/file//evil.example/x.png`, {
            headers: { origin: ORIGIN, ...credential },
          }),
          {
            params: Promise.resolve({
              path: ["file", "", "evil.example", "x.png"],
            }),
          }
        );
        expect(offSite.status).toBe(404);
        expect(offSite.headers.get("location")).toBeNull();
      });
    });

    it("keeps answering a file an earlier version left in public/uploads, at its address", async () => {
      const stored = "2025/01/kept-from-before.pdf";
      const bytes = pdfDocument("before");
      await mkdir(join(t.basePath, "public/uploads/2025/01"), {
        recursive: true,
      });
      await writeFile(join(t.basePath, "public/uploads", stored), bytes);

      const answer = await getUploads(`/uploads/${stored}`);
      expect(answer.status).toBe(200);
      expect(answer.headers.get("content-type")).toBe("application/pdf");
      expect(Buffer.from(await answer.arrayBuffer()).equals(bytes)).toBe(true);
    });

    // Registered last: these storages change where files are routed.
    describe("a file another collection's local storage keeps", () => {
      async function storeIn(
        adapter: LocalStorageAdapter,
        name: string,
        folder?: string
      ): Promise<string> {
        const data = pdfDocument(name);
        return (
          await adapter.upload(data, {
            filename: `${name}.pdf`,
            mimeType: "application/pdf",
            ...(folder !== undefined ? { folder } : {}),
          })
        ).url;
      }

      it("asks that collection's read permission, not media's, on both routes", async () => {
        const documents = new LocalStorageAdapter({
          basePath: join(t.basePath, ".nextly/documents"),
          baseUrl: "/files",
        });
        getMediaStorage().registerPlugin({
          name: "documents-local",
          type: "local",
          collections: { documents: true },
          adapter: documents,
        });
        const url = await storeIn(documents, "contract");

        // Public reads media, as seeded, but not documents.
        const signedOut = await getUploads(url);
        expect(signedOut.status).toBe(404);
        expect(signedOut.headers.get("cache-control")).toBe("no-store");

        const docSession = await sessionOf(docReader.id, [docReader.roleId]);
        const allowed = await getUploads(url, docSession);
        expect(allowed.status).toBe(200);
        expect(allowed.headers.get("cache-control")).toBe("private, no-store");
        const mediaOnly = await sessionOf(reader.id, [reader.roleId]);
        expect((await getUploads(url, mediaOnly)).status).toBe(404);

        // The admin's file route asks the same.
        expect(
          (await getThroughMount(url, { gated: true, headers: docSession }))
            .status
        ).toBe(200);
        expect(
          (await getThroughMount(url, { gated: true, headers: mediaOnly }))
            .status
        ).toBe(404);
      });

      it("tells collections sharing one storage apart by their prefix, and asks every one it cannot", async () => {
        const shared = new LocalStorageAdapter({
          basePath: join(t.basePath, ".nextly/shared"),
          baseUrl: "/shared",
        });
        getMediaStorage().registerPlugin({
          name: "shared-local",
          type: "local",
          collections: { media: true, documents: { prefix: "docs/" } },
          adapter: shared,
        });
        const docUrl = await storeIn(shared, "under-prefix", "docs");
        const mediaUrl = await storeIn(shared, "no-prefix");

        // Under the documents prefix: the documents grant decides.
        expect((await getUploads(docUrl)).status).toBe(404);
        const docSession = await sessionOf(docReader.id, [docReader.roleId]);
        expect((await getUploads(docUrl, docSession)).status).toBe(200);
        // Outside it: media's, which visitors hold.
        const open = await getUploads(mediaUrl);
        expect(open.status).toBe(200);
        expect(open.headers.get("cache-control")).toBe(
          "public, max-age=31536000, immutable"
        );

        // A path spelled to look like it is under the documents prefix but
        // naming the media file is judged as the media file it opens: with
        // documents public and media not, it is refused.
        const mediaKey = mediaUrl.replace(/^\/shared\//, "");
        const disguised = `/shared/docs/....%2F%2F${mediaKey}`;
        const held = (
          await t.nextly.roles.getPermissions({ id: publicId })
        ).map(permission => permission.slug);
        await setPublic([
          ...held.filter(slug => slug !== "read-media"),
          "read-documents",
        ]);
        try {
          expect((await getUploads(docUrl)).status).toBe(200);
          expect((await getUploads(disguised)).status).toBe(404);
          expect((await getUploads(mediaUrl)).status).toBe(404);
        } finally {
          await setPublic(held);
        }
      });
    });
  }
);
