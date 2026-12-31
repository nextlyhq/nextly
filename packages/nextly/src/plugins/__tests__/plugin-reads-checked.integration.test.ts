/**
 * A plugin's calls through `ctx.services.users`, the media reads and the
 * history reads are checked by default, as every other plugin service call is.
 * A history read as a person is judged as REST's history reads judge them:
 * `read-<slug>`, the document readable, and the fields their read rules
 * withhold left out of a snapshot.
 *
 * Each takes `ServiceOpts` where it took a request context. A call naming
 * nobody, or passing a request context that names nobody, is a signed-out
 * visitor's: a user call is refused, and a media read is answered as the
 * Public role answers it. A call as a person is judged as REST judges that
 * person: `read-users`, `update-users` and the rest, except that a person's
 * own account needs only a session, as `/api/me` asks. `{ as: "system" }`
 * is trusted. Signing in (`authenticate`) is judged as REST's sign-in route
 * judges it, which serves a signed-out caller and refuses wrong credentials.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { resetSessionStandingForTests } from "../../auth/session/session-standing";
import {
  account,
  role,
  seedPermissions,
} from "../../direct-api/__tests__/checked-access-fixtures";
import { Nextly } from "../../direct-api/nextly";
import { PUBLIC_ROLE_SLUG } from "../../domains/auth/services/public-role";
import { defineCollection, text } from "../../config";
import type { VersionRef } from "../../domains/versions/versions-repository";
import { definePlugin } from "../../plugins";
import { pdfDocument } from "../../services/upload-validation/__tests__/format-fixtures";
import type { AuthUserId } from "../../types/auth";
import type { ServiceOpts } from "../service-opts";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

const PDF = pdfDocument("plugin-reads");

/** The user calls this test relies on, as a plugin calls them. */
interface PluginUsers {
  findById(id: string, opts?: ServiceOpts): Promise<{ id: string }>;
  findByEmail(email: string, opts?: ServiceOpts): Promise<unknown>;
  listUsers(
    params: { pagination: { limit: number } },
    opts?: ServiceOpts
  ): Promise<{ pagination: { total: number } }>;
  listUsersByIds(ids: string[], opts?: ServiceOpts): Promise<unknown[]>;
  create(input: Record<string, unknown>, opts?: ServiceOpts): Promise<unknown>;
  update(
    id: string,
    input: Record<string, unknown>,
    opts?: ServiceOpts
  ): Promise<unknown>;
  updateProfile(
    id: string,
    input: Record<string, unknown>,
    opts?: ServiceOpts
  ): Promise<unknown>;
  delete(id: string, opts?: ServiceOpts): Promise<void>;
  hasPassword(id: string, opts?: ServiceOpts): Promise<boolean>;
  changePassword(
    id: string,
    current: string,
    next: string,
    opts?: ServiceOpts
  ): Promise<unknown>;
  authenticate(
    email: string,
    password: string,
    opts?: ServiceOpts
  ): Promise<{ id: string }>;
}

/** The media reads this test relies on, as a plugin calls them. */
interface PluginMediaReads {
  findById(id: string, opts?: ServiceOpts): Promise<{ id: string }>;
  listMedia(
    options: Record<string, unknown>,
    opts?: ServiceOpts
  ): Promise<{ data: { id: string }[] }>;
  listRootFolders(opts?: ServiceOpts): Promise<unknown[]>;
  isInUse(id: string, opts?: ServiceOpts): Promise<boolean>;
  readBytes(
    id: string,
    options: { maxBytes: number },
    opts?: ServiceOpts
  ): Promise<Buffer | null>;
}

/** The history reads this test relies on, as a plugin calls them. */
interface PluginHistoryReads {
  list(
    ref: VersionRef,
    options?: Record<string, unknown>,
    opts?: ServiceOpts
  ): Promise<
    {
      versionNo: number | null;
      fieldSources?: Record<string, number> | null;
    }[]
  >;
  get(
    ref: VersionRef,
    versionNo: number,
    opts?: ServiceOpts
  ): Promise<{
    snapshot: unknown;
    fieldSources?: Record<string, number> | null;
  }>;
  autosave(
    input: {
      ref: VersionRef;
      status: "draft";
      snapshot: unknown;
      createdBy?: string | null;
    },
    opts?: ServiceOpts
  ): Promise<unknown>;
  getAutosave(
    ref: VersionRef,
    createdBy: string | null,
    opts?: ServiceOpts
  ): Promise<unknown>;
  pendingEditRows(
    input: {
      readableSlugs: readonly string[];
      limit: number;
      order: "recency" | "identity";
    },
    opts?: ServiceOpts
  ): Promise<unknown[]>;
}

/** A collection with history, one of whose fields no reader may see. */
const HISTORY = "plugin_reads_history";
/** The same, kept without drafts, so each save is a version a restore names. */
const KEPT = "plugin_reads_kept";

/** What a refused call threw, by code, or "ran" when it was not refused. */
async function outcome(call: () => Promise<unknown>): Promise<string> {
  try {
    await call();
    return "ran";
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code;
    throw error;
  }
}

describe.each(getConfiguredTestDialects())(
  "a plugin's user calls and media reads are checked by default (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let trusted: Nextly;
    let users: PluginUsers;
    let media: PluginMediaReads;
    let history: PluginHistoryReads;
    /** Holds read-<HISTORY> only. */
    let historyReaderId: string;
    let historyRef: VersionRef;
    let publicId: string;
    let fileId: string;
    let ownerId: string;
    /** Holds read-users only. */
    let readerId: string;
    /** Holds update-users only. */
    let updaterId: string;
    /** Holds nothing. */
    let plainId: string;

    const probe = definePlugin({
      name: "@acme/reads-probe",
      version: "1.0.0",
      nextly: ">=0.0.1",
      init: ctx => {
        users = ctx.services.users as unknown as PluginUsers;
        media = ctx.services.media as unknown as PluginMediaReads;
        history = ctx.services.versions as unknown as PluginHistoryReads;
      },
    });

    const asUser = (id: string): ServiceOpts => ({
      user: { id: id as AuthUserId, email: `${id}@example.com` },
    });
    const system: ServiceOpts = { as: "system" };

    /** Sets the Public role's permissions to exactly `slugs`. */
    async function setPublic(slugs: string[]): Promise<void> {
      const ids = (await trusted.permissions.find({ limit: 1000 })).items
        .filter(permission => slugs.includes(permission.slug))
        .map(permission => String(permission.id));
      await trusted.roles.setPermissions({
        roleId: publicId,
        permissionIds: ids,
      });
    }

    async function publicHolds(): Promise<string[]> {
      return (await trusted.roles.getPermissions({ id: publicId })).map(
        permission => permission.slug
      );
    }

    async function accountCount(): Promise<number> {
      return (await trusted.users.find({ limit: 1000 })).items.length;
    }

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        plugins: [probe],
        seedPublic: true,
        collections: [
          defineCollection({
            slug: KEPT,
            status: true,
            versions: true,
            fields: [
              text({ name: "title" }),
              text({ name: "internal", access: { read: () => false } }),
            ],
          }),
          defineCollection({
            slug: HISTORY,
            status: true,
            versions: { drafts: { autosave: true } },
            fields: [
              text({ name: "title" }),
              text({ name: "internal", access: { read: () => false } }),
            ],
          }),
        ],
      });
      trusted = new Nextly({ overrideAccess: true });
      await seedPermissions(t);
      ownerId = await account(t, "owner@example.com");
      readerId = await account(t, "reader@example.com", [
        await role(t, "plugin-user-readers", ["read-users"]),
      ]);
      updaterId = await account(t, "updater@example.com", [
        await role(t, "plugin-user-updaters", ["update-users"]),
      ]);
      plainId = await account(t, "plain@example.com");
      historyReaderId = await account(t, "history-reader@example.com", [
        await role(t, "plugin-history-readers", [
          `read-${HISTORY}`,
          `read-${KEPT}`,
        ]),
      ]);
      const entry = await trusted.create({
        collection: HISTORY,
        data: { title: "First", internal: "held back", status: "published" },
      });
      historyRef = {
        scopeKind: "collection",
        scopeSlug: HISTORY,
        entryId: String((entry.item as { id: unknown }).id),
      };
      const publicRole = (await trusted.roles.find({ limit: 100 })).items.find(
        found => found.slug === PUBLIC_ROLE_SLUG
      );
      if (!publicRole) throw new Error("boot seeding made no Public role");
      publicId = String(publicRole.id);
      fileId = (
        await trusted.media.upload({
          file: {
            data: PDF,
            name: "plugin-read.pdf",
            mimetype: "application/pdf",
            size: PDF.length,
          },
        })
      ).id;
    });

    afterAll(async () => {
      resetSessionStandingForTests();
      await t?.destroy();
    });

    describe("ctx.services.users", () => {
      it("refuses a call naming nobody, or a request context naming nobody, as a visitor's", async () => {
        const before = await accountCount();
        expect(await outcome(() => users.findById(ownerId))).toBe(
          "AUTH_REQUIRED"
        );
        expect(await outcome(() => users.findById(ownerId, {}))).toBe(
          "AUTH_REQUIRED"
        );
        expect(
          await outcome(() => users.listUsers({ pagination: { limit: 5 } }, {}))
        ).toBe("AUTH_REQUIRED");
        expect(await outcome(() => users.hasPassword(ownerId))).toBe(
          "AUTH_REQUIRED"
        );
        expect(
          await outcome(() =>
            users.create(
              {
                email: "visitor-made@example.com",
                password: "Password123!",
                name: "Visitor made",
              },
              {}
            )
          )
        ).toBe("AUTH_REQUIRED");
        expect(await accountCount()).toBe(before);
      });

      it("runs a call that asks for the system", async () => {
        expect((await users.findById(ownerId, system)).id).toBe(ownerId);
        const listed = await users.listUsers(
          { pagination: { limit: 5 } },
          system
        );
        expect(listed.pagination.total).toBeGreaterThanOrEqual(4);
        expect(await users.hasPassword(ownerId, system)).toBe(true);
      });

      it("judges a call made as a person as REST judges them", async () => {
        // Another account takes the users grant.
        expect(
          await outcome(() => users.findById(ownerId, asUser(readerId)))
        ).toBe("ran");
        expect(
          await outcome(() => users.findById(ownerId, asUser(plainId)))
        ).toBe("FORBIDDEN");
        expect(
          await outcome(() =>
            users.listUsers({ pagination: { limit: 5 } }, asUser(plainId))
          )
        ).toBe("FORBIDDEN");
        expect(
          await outcome(() =>
            users.update(updaterId, { name: "Renamed" }, asUser(readerId))
          )
        ).toBe("FORBIDDEN");
        expect(
          await outcome(() =>
            users.updateProfile(readerId, { name: "Renamed" }, asUser(plainId))
          )
        ).toBe("FORBIDDEN");
        expect(
          await outcome(() =>
            users.updateProfile(
              plainId,
              { name: "Their own" },
              asUser(updaterId)
            )
          )
        ).toBe("ran");
      });

      it("lets a person read and update their own account with a session alone, as /api/me does", async () => {
        expect((await users.findById(plainId, asUser(plainId))).id).toBe(
          plainId
        );
        expect(await users.hasPassword(plainId, asUser(plainId))).toBe(true);
        expect(
          await outcome(() =>
            users.updateProfile(
              plainId,
              { name: "Plain, renamed" },
              asUser(plainId)
            )
          )
        ).toBe("ran");
        expect(
          await outcome(() =>
            users.changePassword(
              plainId,
              "Password123!",
              "Password456!",
              asUser(plainId)
            )
          )
        ).toBe("ran");
        // The general update is the users route's, which takes the grant even
        // for one's own account.
        expect(
          await outcome(() =>
            users.update(plainId, { name: "Not this way" }, asUser(plainId))
          )
        ).toBe("FORBIDDEN");
      });

      it("judges signing in as REST's sign-in does: served whoever the call names, refused for wrong credentials", async () => {
        // A signed-out caller signs in, as REST's sign-in serves one.
        expect(
          (await users.authenticate("reader@example.com", "Password123!")).id
        ).toBe(readerId);
        expect(
          (
            await users.authenticate(
              "reader@example.com",
              "Password123!",
              asUser(plainId)
            )
          ).id
        ).toBe(readerId);
        expect(
          (
            await users.authenticate(
              "reader@example.com",
              "Password123!",
              system
            )
          ).id
        ).toBe(readerId);
        // Wrong credentials are refused with REST's own refusal, whoever asks.
        expect(
          await outcome(() =>
            users.authenticate("reader@example.com", "WrongPassword1!")
          )
        ).toBe("AUTH_INVALID_CREDENTIALS");
        expect(
          await outcome(() =>
            users.authenticate("reader@example.com", "WrongPassword1!", system)
          )
        ).toBe("AUTH_INVALID_CREDENTIALS");
      });
    });

    describe("ctx.services.media reads", () => {
      it("answers a call naming nobody as the Public role answers a visitor", async () => {
        const held = await publicHolds();
        expect(held).toContain("read-media");
        expect((await media.findById(fileId)).id).toBe(fileId);
        try {
          await setPublic(held.filter(slug => slug !== "read-media"));
          expect(await outcome(() => media.findById(fileId))).toBe(
            "AUTH_REQUIRED"
          );
          expect(await outcome(() => media.findById(fileId, {}))).toBe(
            "AUTH_REQUIRED"
          );
          expect(await outcome(() => media.listMedia({}, {}))).toBe(
            "AUTH_REQUIRED"
          );
          expect(await outcome(() => media.listRootFolders())).toBe(
            "AUTH_REQUIRED"
          );
          expect(await outcome(() => media.isInUse(fileId))).toBe(
            "AUTH_REQUIRED"
          );
          expect(
            await outcome(() =>
              media.readBytes(fileId, { maxBytes: PDF.length })
            )
          ).toBe("AUTH_REQUIRED");
          // The plugin asking for the system still reads.
          expect((await media.findById(fileId, system)).id).toBe(fileId);
          expect(await media.isInUse(fileId, system)).toBe(false);
          const bytes = await media.readBytes(
            fileId,
            { maxBytes: PDF.length },
            system
          );
          expect(Buffer.from(bytes ?? []).equals(PDF)).toBe(true);
        } finally {
          await setPublic(held);
        }
      });

      it("judges a call made as a person by read-media", async () => {
        expect(
          await outcome(() => media.findById(fileId, asUser(plainId)))
        ).toBe("FORBIDDEN");
        expect(await outcome(() => media.listMedia({}, asUser(plainId)))).toBe(
          "FORBIDDEN"
        );
        expect(
          await outcome(() =>
            media.readBytes(fileId, { maxBytes: PDF.length }, asUser(plainId))
          )
        ).toBe("FORBIDDEN");
        expect((await media.findById(fileId, asUser(ownerId))).id).toBe(fileId);
      });
    });

    describe("ctx.services.versions reads", () => {
      it("refuses a read naming nobody as a visitor's", async () => {
        expect(await outcome(() => history.list(historyRef))).toBe(
          "AUTH_REQUIRED"
        );
        expect(await outcome(() => history.get(historyRef, 1))).toBe(
          "AUTH_REQUIRED"
        );
        expect(
          await outcome(() => history.getAutosave(historyRef, ownerId))
        ).toBe("AUTH_REQUIRED");
        expect(
          await outcome(() =>
            history.pendingEditRows({
              readableSlugs: [HISTORY],
              limit: 5,
              order: "recency",
            })
          )
        ).toBe("AUTH_REQUIRED");
      });

      it("runs a read that asks for the system, the whole snapshot included", async () => {
        const rows = await history.list(historyRef, {}, system);
        expect(rows.length).toBeGreaterThanOrEqual(1);
        const version = await history.get(historyRef, 1, system);
        expect(version.snapshot).toMatchObject({ internal: "held back" });
      });

      it("names only the restored fields a person may read, and lists no one's recovery point", async () => {
        // A save that puts back the first version's title and its withheld
        // field, naming where each came from.
        const kept = await trusted.create({
          collection: KEPT,
          data: { title: "One", internal: "held back", status: "published" },
        });
        const keptRef: VersionRef = {
          scopeKind: "collection",
          scopeSlug: KEPT,
          entryId: String((kept.item as { id: unknown }).id),
        };
        await trusted.update({
          collection: KEPT,
          id: keptRef.entryId,
          data: { title: "Two", internal: "changed", _overwrite: true },
        });
        const handler = t.getService("collectionsHandler") as unknown as {
          updateEntry(
            target: Record<string, unknown>,
            data: Record<string, unknown>
          ): Promise<{ success: boolean }>;
        };
        const saved = await handler.updateEntry(
          {
            collectionName: KEPT,
            entryId: keptRef.entryId,
            overrideAccess: true,
          },
          {
            title: "One",
            internal: "held back",
            _restoredFrom: { title: 1, internal: 1 },
            _overwrite: true,
          }
        );
        expect(saved.success, JSON.stringify(saved)).toBe(true);
        // Another author's recovery point on the same document.
        await history.autosave(
          {
            ref: historyRef,
            status: "draft",
            snapshot: { title: "Unsaved" },
            createdBy: ownerId,
          },
          system
        );
        const restoredIn = (rows: Awaited<ReturnType<typeof history.list>>) =>
          rows.find(row => row.fieldSources != null);

        // The control: the plugin itself is told both.
        const whole = restoredIn(await history.list(keptRef, {}, system));
        expect(whole?.fieldSources).toEqual({ title: 1, internal: 1 });

        const asReader = asUser(historyReaderId);
        expect(
          restoredIn(await history.list(keptRef, {}, asReader))?.fieldSources
        ).toEqual({ title: 1 });
        const version = await history.get(keptRef, whole!.versionNo!, asReader);
        expect(version.fieldSources).toEqual({ title: 1 });

        // The control: the plugin itself may list recovery points.
        const withAutosave = await history.list(
          historyRef,
          { includeAutosave: true },
          system
        );
        expect(withAutosave.some(row => row.versionNo === null)).toBe(true);
        const listed = await history.list(
          historyRef,
          { includeAutosave: true },
          asReader
        );
        expect(listed.some(row => row.versionNo === null)).toBe(false);
      });

      it("judges a read made as a person as REST's history reads judge them", async () => {
        expect(
          (await history.list(historyRef, {}, asUser(historyReaderId))).length
        ).toBeGreaterThanOrEqual(1);
        const version = await history.get(
          historyRef,
          1,
          asUser(historyReaderId)
        );
        expect(version.snapshot).toMatchObject({ title: "First" });
        expect(version.snapshot).not.toHaveProperty("internal");
        expect(
          await outcome(() => history.list(historyRef, {}, asUser(plainId)))
        ).toBe("FORBIDDEN");
        // Only the reader's own recovery point, as REST's autosave read.
        expect(
          await outcome(() =>
            history.getAutosave(historyRef, ownerId, asUser(historyReaderId))
          )
        ).toBe("FORBIDDEN");
        // No REST read to be judged as: refused rather than guessed at.
        expect(
          await outcome(() =>
            history.pendingEditRows(
              { readableSlugs: [HISTORY], limit: 5, order: "recency" },
              asUser(historyReaderId)
            )
          )
        ).toBe("FORBIDDEN");
      });
    });
  }
);
