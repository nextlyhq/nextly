/**
 * Private files on the local disk, end to end against a real database: a
 * plugin's own collection of files, stored and read by trusted server code
 * (`ctx.files`), and the browser's upload and download through the local
 * store's signed links.
 *
 * What separates a correct implementation from the plausible broken ones:
 * - a plugin's collection with `files` gets the file fields and is booted as
 *   a private collection, with no storage plugin configured at all;
 * - a stored file lands in the private folder, never below `public/`, and its
 *   entry carries no public address;
 * - `ctx.files` reaches only the calling plugin's own collections of files:
 *   another plugin's and the app's are refused, and nothing is written;
 * - a stored file is judged as an upload is, by its bytes, and a refused one
 *   leaves neither bytes nor an entry; nor does one whose entry cannot be
 *   written after its bytes were;
 * - the checked download answers a stored file as it answers an uploaded
 *   one: to staff who may read it, refused alike to staff who may not, with
 *   the audit row written;
 * - the local links take exactly the bytes they were signed for, and are
 *   refused once altered.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { grantTo } from "../../../__tests__/fixtures/permission-holders";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { resetSessionStandingForTests } from "../../../auth/session/session-standing";
import { defineCollection, text } from "../../../config";
import { container } from "../../../di/container";
import { Nextly } from "../../../direct-api/nextly";
import { NextlyError } from "../../../errors/nextly-error";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { registerHook, unregisterHook } from "../../../hooks";
import type { HookHandler } from "../../../hooks/types";
import type {
  PluginContext,
  PluginDefinition,
} from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { getMediaStorage } from "../../../storage/storage";
import { readStoredFile } from "../stored-files";

const VAULT = "vault-docs";
const VAULT_NOTES = "vault-notes";
const OTHER = "other-docs";
const APP = "app-docs";
const LINKED = "app-linked";
const ORIGIN = "http://localhost";

const FILES = {
  visibility: "private" as const,
  accept: ["application/pdf"],
  maxSize: 1024,
};

function pdf(note: string): Buffer {
  return Buffer.from(
    `%PDF-1.4\n% ${note}\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n`
  );
}

/** The context the vault plugin was started with. */
let vault: PluginContext | undefined;

const vaultPlugin = {
  name: "vault",
  version: "1.0.0",
  nextly: "*",
  contributes: {
    collections: [
      // A plain object, as a plugin may write one: no defineCollection.
      { slug: VAULT, files: FILES, fields: [{ type: "text", name: "note" }] },
      { slug: VAULT_NOTES, fields: [{ type: "text", name: "note" }] },
    ],
  },
  init(context: PluginContext) {
    vault = context;
  },
} as unknown as PluginDefinition;

const otherPlugin = {
  name: "other",
  version: "1.0.0",
  nextly: "*",
  contributes: {
    collections: [{ slug: OTHER, files: FILES, fields: [] }],
  },
} as unknown as PluginDefinition;

/** An `audit_log` row as read back (Drizzle camelCases the columns). */
interface AuditRow {
  kind: string;
  actorKind: string | null;
  actorUserId: string | null;
  metadata: Record<string, unknown> | string | null;
}

/** What `run` threw, or `undefined`. */
async function thrown(run: () => unknown): Promise<unknown> {
  try {
    await run();
    return undefined;
  } catch (error) {
    return error;
  }
}

describe.each(getConfiguredTestDialects())(
  "private files on the local disk, and a plugin's own (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    const ids: Record<string, string> = {};

    const files = () => {
      if (vault?.files === undefined) {
        throw new Error("the vault plugin was given no ctx.files");
      }
      return vault.files;
    };
    const privateRoot = () => join(t.basePath, ".nextly", "private");

    /** Every file below `dir`, by its path there; none when it is absent. */
    async function filesBelow(dir: string): Promise<string[]> {
      const entries = await readdir(dir, {
        recursive: true,
        withFileTypes: true,
      }).catch(() => []);
      return entries
        .filter(entry => entry.isFile())
        .map(entry => join(entry.parentPath, entry.name).slice(dir.length + 1))
        .sort();
    }

    async function staff(name: string): Promise<Record<string, string>> {
      const token = await signAccessToken(
        buildClaims({
          userId: ids[name],
          email: `${name}@example.com`,
          name,
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET!
      );
      return { cookie: `nextly_session=${token}` };
    }

    async function call(
      method: "GET" | "POST" | "PUT",
      path: string[],
      headers: Record<string, string>,
      body?: unknown
    ): Promise<Response> {
      const handlers = createDynamicHandlers();
      const raw = body instanceof Uint8Array;
      const request = new Request(`${ORIGIN}/admin/api/${path.join("/")}`, {
        method,
        headers: {
          origin: ORIGIN,
          ...(body === undefined || raw
            ? {}
            : { "content-type": "application/json" }),
          ...headers,
        },
        // Raw bytes copied into a plain ArrayBuffer-backed array, which is
        // what a request body is typed to take.
        ...(body === undefined
          ? {}
          : { body: raw ? Uint8Array.from(body) : JSON.stringify(body) }),
      });
      const context = { params: Promise.resolve({ params: path }) };
      if (method === "GET") return handlers.GET(request, context);
      if (method === "PUT") return handlers.PUT(request, context);
      return handlers.POST(request, context);
    }

    /** The path segments below `/admin/api/` of a link the store made. */
    const linkPath = (url: string) =>
      url.replace(/^\/admin\/api\//, "").split("/");

    async function entriesOf(slug: string): Promise<number> {
      // The test's own read, trusted: an instance is checked unless it asks.
      const found = await new Nextly({ overrideAccess: true }).find({
        collection: slug,
        limit: 100,
      } as never);
      return (found as { items: unknown[] }).items.length;
    }

    async function downloadsOf(id: string): Promise<AuditRow[]> {
      const rows = await t.adapter.select<AuditRow>("audit_log");
      return rows
        .filter(row => row.kind === "file.downloaded")
        .map(row => ({
          ...row,
          metadata:
            typeof row.metadata === "string"
              ? (JSON.parse(row.metadata) as Record<string, unknown>)
              : row.metadata,
        }))
        .filter(row => (row.metadata as { id?: unknown } | null)?.id === id);
    }

    beforeAll(async () => {
      vault = undefined;
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        plugins: [vaultPlugin, otherPlugin],
        // No storage plugin: every private collection is on the local disk.
        collections: [
          defineCollection({
            slug: APP,
            files: FILES,
            fields: [text({ name: "note" })],
          }),
          defineCollection({
            slug: LINKED,
            files: { ...FILES, delivery: "redirect" },
            fields: [text({ name: "note" })],
          }),
        ],
      });
      const users = (
        t.nextly as unknown as {
          users: {
            create(a: {
              email: string;
              password: string;
              data: Record<string, unknown>;
            }): Promise<{ item: { id: string } }>;
          };
        }
      ).users;
      for (const name of ["reader", "stranger", "uploader"]) {
        ids[name] = (
          await users.create({
            email: `${name}@example.com`,
            password: "Password123!",
            data: { name, isActive: true },
          })
        ).item.id;
      }
      await grantTo(t, ids.reader, "read", [VAULT, APP, LINKED]);
      await grantTo(t, ids.stranger, "create", [VAULT]);
      await grantTo(t, ids.uploader, "create", [APP, LINKED]);
    }, 120_000);

    afterAll(async () => {
      resetSessionStandingForTests();
      await t?.destroy();
    });

    it("stores, reads and deletes a file in the plugin's own collection, in the private folder", async () => {
      const bytes = pdf("stored by the plugin");
      const stored = await files().store(VAULT, {
        bytes,
        filename: "report.pdf",
        data: { note: "quarterly" },
      });
      expect(stored).toEqual({
        id: expect.any(String),
        filename: "report.pdf",
        mimeType: "application/pdf",
        size: bytes.length,
      });

      const entry = (await new Nextly({ overrideAccess: true }).findByID({
        collection: VAULT,
        id: stored.id,
      } as never)) as Record<string, unknown>;
      expect(entry).toMatchObject({
        note: "quarterly",
        fileStatus: "ready",
        filename: "report.pdf",
        mimeType: "application/pdf",
        size: bytes.length,
        uploadedByKind: "plugin",
        uploadedById: "vault",
      });
      const key = String(entry.storageKey);
      expect(key).toMatch(/^files\/vault-docs\/[0-9a-f-]{36}$/);
      // On disk in the private folder, and nowhere below public/.
      expect((await readFile(join(privateRoot(), key))).equals(bytes)).toBe(
        true
      );
      expect(await filesBelow(join(t.basePath, "public"))).toEqual([]);
      // No public address anywhere in the entry.
      expect(JSON.stringify(entry)).not.toContain("/uploads");
      expect(entry.url).toBeUndefined();

      const read = await files().read(VAULT, stored.id);
      expect(read).toMatchObject({
        filename: "report.pdf",
        mimeType: "application/pdf",
        size: bytes.length,
      });
      expect(Buffer.from(read?.bytes ?? []).equals(bytes)).toBe(true);

      await files().delete(VAULT, stored.id);
      expect(await files().read(VAULT, stored.id)).toBeNull();
      expect(
        await filesBelow(join(privateRoot(), "files", VAULT))
      ).not.toContain(key.slice(`files/${VAULT}/`.length));
      // Deleting it again is not an error.
      await files().delete(VAULT, stored.id);
    });

    it("downloads a stored file through the checked route to staff who may read it, and records it", async () => {
      const bytes = pdf("for the reader");
      const { id } = await files().store(VAULT, {
        bytes,
        filename: "letter.pdf",
      });
      const res = await call(
        "GET",
        ["files", VAULT, id, "download"],
        await staff("reader")
      );
      expect(res.status).toBe(200);
      expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
      expect(res.headers.get("content-disposition")).toBe(
        `attachment; filename="letter.pdf"; filename*=UTF-8''letter.pdf`
      );
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      const rows = await downloadsOf(id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actorKind: "staff",
        actorUserId: ids.reader,
        metadata: { collection: VAULT, id, delivery: "stream" },
      });

      // Staff without the read permission: the same 404 a missing file gets.
      const refused = await call(
        "GET",
        ["files", VAULT, id, "download"],
        await staff("stranger")
      );
      expect(refused.status).toBe(404);
      expect(refused.headers.get("content-disposition")).toBeNull();
      const missing = await call(
        "GET",
        ["files", VAULT, "00000000-0000-4000-8000-000000000000", "download"],
        await staff("reader")
      );
      expect(missing.status).toBe(404);
      // Signed out: refused before anything is read, as every file route does.
      const signedOut = await call("GET", ["files", VAULT, id, "download"], {});
      expect(signedOut.status).toBe(401);
      expect(signedOut.headers.get("content-disposition")).toBeNull();
      expect(await downloadsOf(id)).toHaveLength(1);
    });

    it("refuses another plugin's collection, the app's, and one of its own without files, writing nothing", async () => {
      const before = await filesBelow(privateRoot());
      const counts = {
        [OTHER]: await entriesOf(OTHER),
        [APP]: await entriesOf(APP),
        [VAULT_NOTES]: await entriesOf(VAULT_NOTES),
      };
      for (const slug of [OTHER, APP]) {
        const error = await thrown(() =>
          files().store(slug, { bytes: pdf("x"), filename: "x.pdf" })
        );
        expect(NextlyError.isForbidden(error), slug).toBe(true);
        expect(
          NextlyError.isForbidden(await thrown(() => files().read(slug, "1"))),
          slug
        ).toBe(true);
        expect(
          NextlyError.isForbidden(
            await thrown(() => files().delete(slug, "1"))
          ),
          slug
        ).toBe(true);
      }
      expect(
        NextlyError.isNotFound(
          await thrown(() =>
            files().store(VAULT_NOTES, { bytes: pdf("x"), filename: "x.pdf" })
          )
        )
      ).toBe(true);
      expect(await filesBelow(privateRoot())).toEqual(before);
      for (const [slug, count] of Object.entries(counts)) {
        expect(await entriesOf(slug), slug).toBe(count);
      }
      // Control: the plugin's own collection of files is accepted.
      const own = await files().store(VAULT, {
        bytes: pdf("own"),
        filename: "own.pdf",
      });
      await files().delete(VAULT, own.id);
    });

    it("refuses a read over the reader's own cap before reading the bytes", async () => {
      const bytes = pdf("larger than an email may carry");
      const stored = await files().store(VAULT, {
        bytes,
        filename: "big.pdf",
      });
      const read = vi.spyOn(getMediaStorage().getLocalPrivateStore(), "read");
      try {
        const refused = await thrown(() =>
          readStoredFile(VAULT, stored.id, { maxBytes: bytes.length - 1 })
        );
        expect((refused as NextlyError | undefined)?.code).toBe(
          "STORAGE_READ_TOO_LARGE"
        );
        // Judged by the size the entry records: nothing was read.
        expect(read).not.toHaveBeenCalled();
        // Control: a cap the file fits is read whole.
        const whole = await readStoredFile(VAULT, stored.id, {
          maxBytes: bytes.length,
        });
        expect(Buffer.from(whole?.bytes ?? []).equals(bytes)).toBe(true);
      } finally {
        read.mockRestore();
        await files().delete(VAULT, stored.id);
      }
    });

    it("says where its own collection's files are kept, and refuses to say for another's", async () => {
      // No storage plugin lists the collection, so the local private folder.
      expect(files().storageOf(VAULT)).toEqual({ type: "local", local: true });
      for (const slug of [OTHER, APP]) {
        expect(
          NextlyError.isForbidden(await thrown(() => files().storageOf(slug))),
          slug
        ).toBe(true);
      }
    });

    it("lets the plugin's sends attach its own collections' files, and no other's", async () => {
      const email = vault!.services.email;
      const send = (collection: string) =>
        thrown(() =>
          email.queue({
            to: "someone@example.com",
            subject: "A file",
            html: "<p>Attached.</p>",
            attachments: [{ file: { collection, id: "f1" } }],
          })
        );
      const codeOf = (error: unknown) =>
        (
          (error as NextlyError | undefined)?.publicData as
            | { errors?: Array<{ code?: string }> }
            | undefined
        )?.errors?.[0]?.code;
      for (const slug of [OTHER, APP]) {
        expect(codeOf(await send(slug)), slug).toBe(
          "EMAIL_ATTACHMENT_NOT_ALLOWED"
        );
      }
      // Control: its own collection is not refused for being another's.
      expect(codeOf(await send(VAULT))).not.toBe(
        "EMAIL_ATTACHMENT_NOT_ALLOWED"
      );
    });

    it("refuses a file whose bytes are not an accepted type, and one over the size, writing nothing", async () => {
      const before = await filesBelow(privateRoot());
      const entries = await entriesOf(VAULT);
      const cases: Array<[string, Buffer, string, string]> = [
        // HTML under a PDF's name: refused by what the bytes are.
        [
          "html named .pdf",
          Buffer.from("<html><body>hi</body></html>"),
          "page.pdf",
          "",
        ],
        // A PNG, a type the collection does not accept.
        [
          "png",
          Buffer.from(
            "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489",
            "hex"
          ),
          "image.png",
          "FILE_TYPE_NOT_ACCEPTED",
        ],
        [
          "over the size",
          Buffer.concat([pdf("big"), Buffer.alloc(2048)]),
          "big.pdf",
          "FILE_TOO_LARGE",
        ],
      ];
      for (const [name, bytes, filename, code] of cases) {
        const error = await thrown(() =>
          files().store(VAULT, { bytes, filename })
        );
        expect(NextlyError.isValidation(error), name).toBe(true);
        if (code !== "") expect(JSON.stringify(error), name).toContain(code);
      }
      expect(await filesBelow(privateRoot())).toEqual(before);
      expect(await entriesOf(VAULT)).toBe(entries);
    });

    it("removes the stored bytes when the entry cannot be written", async () => {
      const before = await filesBelow(privateRoot());
      const refuse: HookHandler = () => {
        throw NextlyError.validation({
          errors: [{ path: "note", code: "REFUSED", message: "No." }],
        });
      };
      registerHook("beforeCreate", VAULT, refuse);
      try {
        const error = await thrown(() =>
          files().store(VAULT, { bytes: pdf("refused"), filename: "r.pdf" })
        );
        expect(error).toBeDefined();
      } finally {
        unregisterHook("beforeCreate", VAULT, refuse);
      }
      expect(await filesBelow(privateRoot())).toEqual(before);
    });

    // A create that committed its row and then failed (the service reports
    // `committed: true`, as for a failure while preparing its answer after
    // the insert) has an entry naming the bytes: they are kept, not lost.
    it("keeps the stored bytes when the entry was written and the create still failed", async () => {
      const before = await filesBelow(privateRoot());
      const entriesBefore = await entriesOf(VAULT);
      const handler = container.get<CollectionsHandler>("collectionsHandler");
      const real = handler.createEntry.bind(handler);
      const spy = vi
        .spyOn(handler, "createEntry")
        .mockImplementationOnce(async (...args) => {
          const done = await real(...args);
          return {
            ...done,
            success: false,
            statusCode: 500,
            message: "The answer could not be prepared.",
            committed: true,
          };
        });
      try {
        const error = await thrown(() =>
          files().store(VAULT, { bytes: pdf("committed"), filename: "c.pdf" })
        );
        expect(error).toBeDefined();
      } finally {
        spy.mockRestore();
      }
      expect(await entriesOf(VAULT)).toBe(entriesBefore + 1);
      const after = await filesBelow(privateRoot());
      expect(after.length).toBe(before.length + 1);
    });

    it("takes a browser upload through the local link, and answers the checked download", async () => {
      const bytes = pdf("from the browser");
      const started = (await (
        await call("POST", ["files", APP, "uploads"], await staff("uploader"), {
          filename: "upload.pdf",
          mimeType: "application/pdf",
          size: bytes.length,
        })
      ).json()) as {
        item: {
          id: string;
          upload: {
            url: string;
            method: string;
            headers: Record<string, string>;
          };
        };
      };
      const { url, method, headers } = started.item.upload;
      expect(method).toBe("PUT");
      expect(url).toMatch(/^\/admin\/api\/files\/local\/[^/]+$/);

      // An altered link is refused, and writes nothing.
      const altered = `${url.slice(0, -1)}${url.endsWith("0") ? "1" : "0"}`;
      const forged = await call("PUT", linkPath(altered), headers, bytes);
      expect(forged.status).toBe(403);

      // More bytes than the link was signed for are refused.
      const over = await call(
        "PUT",
        linkPath(url),
        headers,
        Buffer.concat([bytes, Buffer.from("x")])
      );
      expect([403, 413]).toContain(over.status);

      const put = await call("PUT", linkPath(url), headers, bytes);
      expect(put.status).toBe(204);
      const done = await call(
        "POST",
        ["files", APP, "uploads", started.item.id, "complete"],
        await staff("uploader")
      );
      expect(done.status).toBe(200);
      expect(await filesBelow(join(t.basePath, "public"))).toEqual([]);

      const res = await call(
        "GET",
        ["files", APP, started.item.id, "download"],
        await staff("reader")
      );
      expect(res.status).toBe(200);
      expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
    });

    it("answers a redirecting collection with a short local link that serves the file once checked", async () => {
      const bytes = pdf("linked");
      const started = (await (
        await call(
          "POST",
          ["files", LINKED, "uploads"],
          await staff("uploader"),
          {
            filename: "linked.pdf",
            mimeType: "application/pdf",
            size: bytes.length,
          }
        )
      ).json()) as {
        item: {
          id: string;
          upload: { url: string; headers: Record<string, string> };
        };
      };
      await call(
        "PUT",
        linkPath(started.item.upload.url),
        started.item.upload.headers,
        bytes
      );
      await call(
        "POST",
        ["files", LINKED, "uploads", started.item.id, "complete"],
        await staff("uploader")
      );
      const res = await call(
        "GET",
        ["files", LINKED, started.item.id, "download"],
        await staff("reader")
      );
      expect(res.status).toBe(303);
      const location = res.headers.get("location") ?? "";
      expect(location).toMatch(/^\/admin\/api\/files\/local\/[^/]+$/);
      expect(await downloadsOf(started.item.id)).toHaveLength(1);

      // The link itself, with no session: the file as an attachment.
      const fetched = await call("GET", linkPath(location), {});
      expect(fetched.status).toBe(200);
      expect(Buffer.from(await fetched.arrayBuffer()).equals(bytes)).toBe(true);
      expect(fetched.headers.get("content-disposition")).toBe(
        `attachment; filename="linked.pdf"; filename*=UTF-8''linked.pdf`
      );
      expect(fetched.headers.get("cache-control")).toBe("private, no-store");
      expect(fetched.headers.get("x-content-type-options")).toBe("nosniff");
      // A download link is not an upload link.
      const reused = await call("PUT", linkPath(location), {}, bytes);
      expect(reused.status).toBe(403);
    });
  }
);
