/**
 * Which rows of the Activity log each reader is shown, on every configured
 * dialect.
 *
 * One fixture holds a row of every kind the log keeps, from both of its
 * tables: content rows (an entry, a Single, a read naming no document, an
 * entry since deleted, a collection since removed, a collection closed to
 * super-admin), settings rows, sign-ins, role changes, preview links, file
 * downloads, a plugin's row, and rows nothing here knows. Four readers, each
 * holding "View activity log", read it:
 *
 * - an owner (a super admin);
 * - an Admin (the preset);
 * - a custom role that reads one collection;
 * - an Editor (the preset) given the permission.
 *
 * Each is asserted to see EXACTLY their rows, so a check that let one row
 * through too many, or held one back, fails. Then: a row is refused by id
 * exactly when the list leaves it out; a reader whose access cannot be worked
 * out sees no row, the owner included; and a sign-in row's IP address and
 * browser reach the owner alone, left out of the Admin's data.
 *
 * @module domains/audit/__tests__/activity-row-visibility.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, text } from "../../../config";
import { getDialectTables } from "../../../database/index";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { activityMetadataOf } from "../../../services/dashboard/activity-changes";
import {
  applyOwnerOnlyFields,
  resolveActivityViewer,
  visibleActivityRows,
  type ActivityLogRow,
  type ActivityViewer,
} from "../activity-log-access";

import { presetHolder, readerOf, session } from "./activity-log-viewers";

/**
 * The content registry lookup, made to fail on demand: the scope a reader is
 * judged against then cannot be worked out.
 */
const scopeLookup = vi.hoisted(() => ({
  fails: undefined as undefined | "throws" | "degraded",
}));

vi.mock("../../../services/lib/document-visibility", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("../../../services/lib/document-visibility")
    >();
  return {
    ...actual,
    resolveDocumentVisibilityScope: async () => {
      if (scopeLookup.fails === "throws") {
        throw new Error("the content registry could not be read");
      }
      const scope = await actual.resolveDocumentVisibilityScope();
      return scopeLookup.fails === "degraded"
        ? { ...scope, degraded: true }
        : scope;
    },
  };
});

const POSTS = "av_posts";
const PAGES = "av_pages";
/** Closed to super-admin in code: health or pay records, say. */
const CLOSED = "av_closed";
const HOME = "av-home";

/** The fields the closed collection's recorded change names. */
const CLOSED_FIELDS = ["title", "salary"];

let current: TestNextly | undefined;

afterEach(async () => {
  scopeLookup.fails = undefined;
  await current?.destroy();
  current = undefined;
});

beforeEach(() => {
  scopeLookup.fails = undefined;
});

/** A row read back from either table, labelled by what the fixture made it. */
interface Fixture {
  t: TestNextly;
  rows: ActivityLogRow[];
  labelOf: (entry: ActivityLogRow) => string;
  owner: string;
  admin: string;
  custom: string;
  editor: string;
}

/** Every activity row the fixture writes: label, collection, kind, entry. */
type ActivitySpec = [
  label: string,
  collection: string,
  kind: "collection" | "single" | "settings" | null,
  entryId: string | undefined,
];

/** Every security row the fixture writes: label (its id), kind, metadata. */
type AuditSpec = [
  label: string,
  kind: string,
  metadata: Record<string, unknown> | null,
];

const SIGN_IN = {
  ipAddress: "203.0.113.7",
  userAgent: "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0",
};

interface Inserts {
  insert(table: unknown): { values(row: unknown): Promise<unknown> };
}

interface Selects {
  select(): {
    from(table: unknown): Promise<Array<Record<string, unknown>>>;
  };
}

async function boot(dialect: TestDialect): Promise<Fixture> {
  const opened = { presets: ["admin", "editor"] as ("admin" | "editor")[] };
  const t = await createTestNextly({
    dialect,
    seedPublic: true,
    collections: [
      defineCollection({
        slug: POSTS,
        grants: opened,
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: PAGES,
        grants: opened,
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: CLOSED,
        closedToSuperAdmin: true,
        grants: opened,
        fields: [text({ name: "title" })],
      }),
    ],
    singles: [
      defineSingle({ slug: HOME, fields: [text({ name: "headline" })] }),
    ],
  });
  current = t;

  const owner = await superAdminUser(t, "av-owner");
  const admin = await presetHolder(t, "admin");
  // Reads posts and the closed collection, whose closing keeps out
  // super-admin authority only: this role reads it whole.
  const custom = await userWhoMay(t, "av-custom", "read", [
    "activity-log",
    POSTS,
    CLOSED,
  ]);
  const editor = await presetHolder(t, "editor");
  await grantTo(t, editor, "read", ["activity-log"]);

  const create = async (collection: string) =>
    String(
      (await t.nextly.create({ collection, data: { title: collection } })).item
        .id
    );
  const post = await create(POSTS);
  const page = await create(PAGES);
  const closed = await create(CLOSED);
  const saved = await t
    .getService("singleEntryService")
    .update(
      HOME,
      { headline: "Hello", _overwrite: true },
      { overrideAccess: true, actor: { type: "user", id: owner } }
    );
  expect(saved.success, JSON.stringify(saved)).toBe(true);
  const home = (saved.data as { id: string }).id;

  const tables = getDialectTables(t.adapter.dialect);
  const db = t.adapter.getDrizzle() as unknown as Inserts & Selects;
  // Only the fixture's own rows: the writes above record theirs too.
  await t.adapter.delete("activity_log", {
    and: [
      { column: "collection", op: "IN", value: [POSTS, PAGES, CLOSED, HOME] },
    ],
  });

  const activity: ActivitySpec[] = [
    ["post", POSTS, "collection", post],
    ["page", PAGES, "collection", page],
    ["closed", CLOSED, "collection", closed],
    ["home", HOME, "single", home],
    // A read of the collection naming no document, as an agent's list read.
    ["posts-read", POSTS, null, undefined],
    ["providers", "email-providers", "settings", undefined],
    ["plugin-settings", "settings", "settings", "plugin:acme"],
    ["post-gone", POSTS, "collection", "av-deleted-post"],
    ["page-gone", PAGES, "collection", "av-deleted-page"],
    ["removed-collection", "av_removed", "collection", "x1"],
    ["unknown-namespace", "av_mystery", null, undefined],
  ];
  const service = t.getService("activityLogService");
  for (const [label, collection, subjectKind, entryId] of activity) {
    await service.logActivity({
      actorType: "user",
      userId: owner,
      action: "update",
      collection,
      subjectKind,
      ...(entryId === undefined ? {} : { entryId }),
      entryTitle: label,
      ...(label === "closed"
        ? { metadata: { changedFields: CLOSED_FIELDS } }
        : {}),
    });
  }

  const audit: AuditSpec[] = [
    ["sign-in", "login-succeeded", null],
    ["user-deleted", "user-deleted", null],
    ["role-assigned", "role-assigned", { role: "editor" }],
    ["csrf", "csrf-failed", { reason: "missing-token" }],
    [
      "preview-post",
      "preview-link-minted",
      { scope: "collection", collection: POSTS, entryId: post },
    ],
    [
      "preview-page",
      "preview-link-revoked",
      { scope: "collection", collection: PAGES, entryId: page },
    ],
    ["preview-home", "preview-link-minted", { scope: "single", single: HOME }],
    ["preview-site-wide", "preview-links-revoked", { revoked: 3 }],
    [
      "download-post",
      "file.downloaded",
      { collection: POSTS, id: post, delivery: "stream" },
    ],
    [
      "download-closed",
      "file.downloaded",
      { collection: CLOSED, id: closed, delivery: "stream" },
    ],
    [
      "closure",
      "collection-super-admin-access-changed",
      { collection: CLOSED, before: "open", after: "closed" },
    ],
    ["plugin", "acme.thing-done", { count: 1 }],
    ["unmapped", "agent-pass-created", null],
    // A download from an entry since deleted: its rule can no longer be asked.
    [
      "download-gone",
      "file.downloaded",
      { collection: POSTS, id: "av-deleted-post", delivery: "stream" },
    ],
  ];
  const encode = (metadata: Record<string, unknown> | null) =>
    metadata === null
      ? null
      : t.adapter.dialect === "sqlite"
        ? JSON.stringify(metadata)
        : metadata;
  for (const [label, kind, metadata] of audit) {
    await db.insert(tables.auditLog).values({
      id: `av-${label}`,
      kind,
      actorUserId: owner,
      metadata: encode(metadata),
      createdAt: new Date(),
      ...(label === "sign-in" ? SIGN_IN : {}),
    });
  }

  const labels = new Map<string, string>();
  const rows: ActivityLogRow[] = [];
  for (const row of await db.select().from(tables.activityLog)) {
    labels.set(String(row.id), String(row.entryTitle));
    rows.push({ source: "activity", row });
  }
  for (const row of await db.select().from(tables.auditLog)) {
    const id = String(row.id);
    if (!id.startsWith("av-")) continue;
    labels.set(id, id.slice("av-".length));
    rows.push({ source: "audit", row });
  }
  expect(rows).toHaveLength(activity.length + audit.length);

  return {
    t,
    rows,
    labelOf: entry => labels.get(String(entry.row.id)) ?? "?",
    owner,
    admin,
    custom,
    editor,
  };
}

const viewerOf = (userId: string): Promise<ActivityViewer> =>
  resolveActivityViewer(session(userId), readerOf(userId));

/** The labels of the rows `userId` is shown, sorted. */
async function seenBy(fixture: Fixture, userId: string): Promise<string[]> {
  const shown = await visibleActivityRows(fixture.rows, await viewerOf(userId));
  return shown.map(fixture.labelOf).sort();
}

/** What every content reader of the three collections and the Single sees. */
const CONTENT = [
  "post",
  "page",
  "closed",
  "home",
  "posts-read",
  "post-gone",
  "page-gone",
  "preview-post",
  "preview-page",
  "preview-home",
  "download-post",
  "download-closed",
];
/** The rows about the collection closed to super-admin's entries. */
const CLOSED_ROWS = ["closed", "download-closed"];

describe.each(getConfiguredTestDialects())(
  "which Activity log rows each reader sees (%s)",
  dialect => {
    it("shows four readers exactly their rows from one fixture of every kind", async () => {
      const f = await boot(dialect);

      const owner = [
        // The closed collection's rows included, without the entry: the
        // next case says what is left of them.
        ...CONTENT,
        // Settings, people, roles, a plugin's row.
        "providers",
        "plugin-settings",
        "sign-in",
        "user-deleted",
        "role-assigned",
        "closure",
        "plugin",
        // Nothing here can judge these, so they are an owner's alone.
        "download-gone",
        "removed-collection",
        "unknown-namespace",
        "csrf",
        "preview-site-wide",
        "unmapped",
      ].sort();
      const admin = [
        ...CONTENT,
        "providers",
        "plugin-settings",
        "sign-in",
        "user-deleted",
        "role-assigned",
        "closure",
        "plugin",
      ].sort();
      const custom = [
        "post",
        "posts-read",
        "post-gone",
        "preview-post",
        "download-post",
        ...CLOSED_ROWS,
      ].sort();
      const editor = [...CONTENT].sort();

      expect(await seenBy(f, f.owner)).toEqual(owner);
      expect(await seenBy(f, f.admin)).toEqual(admin);
      expect(await seenBy(f, f.custom)).toEqual(custom);
      expect(await seenBy(f, f.editor)).toEqual(editor);
    });

    it("shows an owner a closed collection's rows without the entry, and a reader of it the whole row", async () => {
      const f = await boot(dialect);
      const closedRows = (shown: ActivityLogRow[]) =>
        Object.fromEntries(
          shown
            .filter(entry => CLOSED_ROWS.includes(f.labelOf(entry)))
            .map(entry => [f.labelOf(entry), entry.row])
        );
      const asOwner = closedRows(
        await visibleActivityRows(f.rows, await viewerOf(f.owner))
      );
      const asReader = closedRows(
        await visibleActivityRows(f.rows, await viewerOf(f.custom))
      );
      const stored = closedRows(f.rows);

      // The owner: the collection, the actor, the action and the changed
      // field names; no title, no entry id, and the reason.
      expect(asOwner.closed).toMatchObject({
        collection: CLOSED,
        userId: f.owner,
        action: "update",
        entryTitle: null,
        entryId: null,
        closedToOwners: true,
      });
      expect(
        JSON.parse(String(asOwner.closed?.metadata)).changedFields
      ).toEqual(CLOSED_FIELDS);
      expect(JSON.stringify(asOwner.closed)).not.toContain(
        String(stored.closed?.entryId)
      );
      const download = asOwner["download-closed"];
      expect(download).toMatchObject({
        kind: "file.downloaded",
        closedToOwners: true,
      });
      const downloadMetadata = activityMetadataOf(download?.metadata);
      expect(downloadMetadata).toMatchObject({ collection: CLOSED });
      expect(downloadMetadata).not.toHaveProperty("id");

      // A role that reads the collection: the rows as stored, no mark.
      expect(asReader.closed).toEqual(stored.closed);
      expect(asReader["download-closed"]).toEqual(stored["download-closed"]);
      expect(asReader.closed).not.toHaveProperty("closedToOwners");
    });

    it("keeps a deleted entry's row for a reader of its collection, without its title, id or metadata", async () => {
      const f = await boot(dialect);
      const shown = await visibleActivityRows(f.rows, await viewerOf(f.custom));
      const gone = shown.find(entry => {
        const original = f.rows.find(r => r.row.id === entry.row.id);
        return original?.row.entryTitle === "post-gone";
      });
      expect(gone?.row).toMatchObject({
        collection: POSTS,
        entryId: null,
        entryTitle: null,
        metadata: null,
      });
      // The control: a readable entry's row keeps its title.
      expect(
        shown.some(
          entry =>
            entry.source === "activity" && entry.row.entryTitle === "post"
        )
      ).toBe(true);
    });

    it("refuses one row by id exactly when the list leaves it out", async () => {
      const f = await boot(dialect);
      const viewer = await viewerOf(f.custom);
      const listed = new Set(
        (await visibleActivityRows(f.rows, viewer)).map(f.labelOf)
      );
      for (const entry of f.rows) {
        const byId = await visibleActivityRows([entry], viewer);
        expect(byId.length, f.labelOf(entry)).toBe(
          listed.has(f.labelOf(entry)) ? 1 : 0
        );
      }
    });

    it("shows a role change only to a reader of both users and roles", async () => {
      // The four readers hold both or neither, so they cannot tell "both"
      // from "either"; these two hold one each.
      const f = await boot(dialect);
      const users = await userWhoMay(f.t, "av-users", "read", [
        "activity-log",
        "users",
      ]);
      const roles = await userWhoMay(f.t, "av-roles", "read", [
        "activity-log",
        "roles",
      ]);
      expect(await seenBy(f, users)).toEqual(["sign-in", "user-deleted"]);
      expect(await seenBy(f, roles)).toEqual(["closure"]);
    });

    it.each(["throws", "degraded"] as const)(
      "shows no rows, the owner's included, when the reader's scope lookup %s",
      async fails => {
        const f = await boot(dialect);
        // The control: with the lookup working, the owner sees rows.
        expect((await seenBy(f, f.owner)).length).toBeGreaterThan(0);

        scopeLookup.fails = fails;
        const viewer = await viewerOf(f.owner);
        expect(viewer).toEqual({ kind: "none" });
        expect(await visibleActivityRows(f.rows, viewer)).toEqual([]);
        const signIn = f.rows.find(r => f.labelOf(r) === "sign-in");
        expect(
          applyOwnerOnlyFields(signIn?.row ?? {}, viewer)
        ).not.toHaveProperty("ipAddress");
      }
    );

    it("gives a sign-in's IP address and browser to the owner, and leaves both out of the Admin's data", async () => {
      const f = await boot(dialect);
      const signIn = f.rows.find(entry => f.labelOf(entry) === "sign-in");
      expect(signIn).toBeDefined();
      const row = signIn?.row ?? {};

      const [owner] = await visibleActivityRows(
        signIn ? [signIn] : [],
        await viewerOf(f.owner)
      );
      const [admin] = await visibleActivityRows(
        signIn ? [signIn] : [],
        await viewerOf(f.admin)
      );
      // Both are shown the row itself.
      expect(owner?.row.kind).toBe("login-succeeded");
      expect(admin?.row.kind).toBe("login-succeeded");

      const asOwner = applyOwnerOnlyFields(row, await viewerOf(f.owner));
      const asAdmin = applyOwnerOnlyFields(row, await viewerOf(f.admin));
      expect(asOwner).toMatchObject(SIGN_IN);
      expect(Object.keys(asAdmin)).not.toContain("ipAddress");
      expect(Object.keys(asAdmin)).not.toContain("userAgent");
      expect(JSON.stringify(asAdmin)).not.toContain(SIGN_IN.ipAddress);
      // Everything else of the row is kept.
      expect(asAdmin).toMatchObject({
        id: "av-sign-in",
        kind: "login-succeeded",
      });
    });
  }
);
