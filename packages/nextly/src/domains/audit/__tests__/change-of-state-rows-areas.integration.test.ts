/**
 * The changes of state recorded beside the people, roles, webhooks and site
 * settings: a permission's own definition made, changed or deleted through
 * the API; a sign-in provider unlinked from an account; the custom user
 * fields made, changed, deleted and reordered; the content languages saved;
 * and a private file's upload settled by its confirm.
 *
 * Each through the door a person uses (REST, as the admin sends it), in the
 * change's own transaction. Each row names who did it and what, by id, slug,
 * code and field NAME, never a value; reads as the Type its kind declares;
 * is shown to a reader of what it is about and not to a reader of the log
 * alone; and is absent where the change moved nothing or was the site's own.
 */

// Sessions sign with `env.NEXTLY_SECRET`; set before any module reads env.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, describe, expect, it, vi } from "vitest";

import { userWhoMay } from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, text } from "../../../config";
import { Nextly } from "../../../direct-api/nextly";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import {
  EXTERNAL_IDENTITIES_TABLE,
  externalIdentityKeyDigest,
} from "../../../schemas/external-identities";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { ServiceContainer } from "../../../services/index";
import { onWrittenOf, withOnWritten } from "../../../shared/lib/on-written";
import { VersionConflictError } from "../../versions/version-conflict";
import { MemoryPrivateStorage } from "../../files/__tests__/memory-private-storage";
import {
  resolveActivityViewer,
  visibleActivityRows,
  type ActivityLogRow,
} from "../activity-log-access";
import {
  activityRowKindReading,
  auditKindReading,
  type ActivityRowKind,
} from "../kind-readings";

import { readerOf, session } from "./activity-log-viewers";
import {
  makeRole,
  makeUser,
  securityRows,
  sessionCookie,
  type SecurityRow,
} from "./security-rows-fixture";

let handle: TestNextly | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await handle?.destroy();
  handle = undefined;
});

/** A collection whose entries are private files. */
const FILES = "contracts";
/** Private files read entry by entry: a reader sees only those noted `open`. */
const DOSSIERS = "dossiers";

/** Who and what each case acts on. */
interface Install {
  t: TestNextly;
  /** The install's first account, a super-admin. */
  admin: string;
  /** A second account, changed by the admin. */
  person: string;
  storage: MemoryPrivateStorage;
}

async function boot(dialect: TestDialect): Promise<Install> {
  const storage = new MemoryPrivateStorage();
  const options = {
    storagePlugins: [storage.plugin([FILES, DOSSIERS])],
    collections: [
      defineCollection({
        slug: FILES,
        files: {
          visibility: "private" as const,
          accept: ["application/pdf"],
          maxSize: 64 * 1024,
        },
        fields: [text({ name: "note" })],
      }),
      defineCollection({
        slug: DOSSIERS,
        files: {
          visibility: "private" as const,
          accept: ["application/pdf"],
          maxSize: 64 * 1024,
        },
        // A row-level rule: a reader of dossiers reads those noted `open`.
        access: {
          read: () => ({ note: { equals: "open" } }) as unknown as boolean,
        },
        fields: [text({ name: "note" })],
      }),
    ],
  };
  const t = await createTestNextly(
    dialect === "sqlite" ? options : { dialect, ...options }
  );
  handle = t;
  return {
    t,
    admin: await makeUser(t, "admin@example.com"),
    person: await makeUser(t, "person@example.com"),
    storage,
  };
}

/** One REST call as `userId`'s session sends it, through the route handler. */
async function call(
  userId: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string[],
  body?: unknown
): Promise<Response> {
  const response = await createDynamicHandlers()[method](
    new Request(`http://localhost/api/${path.join("/")}`, {
      method,
      headers: {
        cookie: await sessionCookie(userId),
        origin: "http://localhost",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ params: path }) }
  );
  return response;
}

async function ok(res: Response, status = 200): Promise<Response> {
  expect(res.status, await res.clone().text()).toBe(status);
  return res;
}

/** The parts of a security row the criteria name. */
function named(row: SecurityRow) {
  return {
    kind: row.kind,
    actorKind: row.actorKind,
    actorUserId: row.actorUserId,
    targetUserId: row.targetUserId,
    metadata: row.metadata,
  };
}

/** An activity row, decoded. */
interface ActivityRow {
  action: string;
  userId: string;
  collection: string;
  entryId: string;
  entryTitle: string | null;
  subjectKind: string | null;
  metadata: Record<string, unknown> | null;
  raw: Record<string, unknown>;
}

/** The activity rows filed under `collection`, in no set order. */
async function activityRows(
  t: TestNextly,
  collection: string
): Promise<ActivityRow[]> {
  const rows = await t.adapter.select<Record<string, unknown>>("activity_log", {
    where: { and: [{ column: "collection", op: "=", value: collection }] },
  });
  return rows.map(row => ({
    action: String(row.action),
    userId: String(row.userId),
    collection: String(row.collection),
    entryId: String(row.entryId),
    entryTitle: row.entryTitle == null ? null : String(row.entryTitle),
    subjectKind: row.subjectKind == null ? null : String(row.subjectKind),
    metadata:
      typeof row.metadata === "string"
        ? (JSON.parse(row.metadata) as Record<string, unknown>)
        : ((row.metadata as Record<string, unknown> | null) ?? null),
    raw: row,
  }));
}

/** `list` sorted by what each records: MySQL returns uuid-keyed rows in no set order. */
function unordered<T>(list: readonly T[]): T[] {
  return [...list].sort((a, b) =>
    JSON.stringify(a).localeCompare(JSON.stringify(b))
  );
}

/** Every row of both logs, as the Activity log reads them. */
async function everyRow(t: TestNextly): Promise<ActivityLogRow[]> {
  return [
    ...(await t.adapter.select<Record<string, unknown>>("activity_log")).map(
      row => ({ source: "activity" as const, row })
    ),
    ...(await t.adapter.select<Record<string, unknown>>("audit_log")).map(
      row => ({ source: "audit" as const, row })
    ),
  ];
}

/** How many of the rows `pick` selects `userId` is shown. */
async function shownTo(
  t: TestNextly,
  userId: string,
  pick: (row: ActivityLogRow) => boolean
): Promise<number> {
  const rows = (await everyRow(t)).filter(pick);
  const { rows: shown } = await visibleActivityRows(
    rows,
    await resolveActivityViewer(session(userId), readerOf(userId))
  );
  return shown.length;
}

/**
 * Run `work` with the log table `table` out of reach, as a database that
 * refuses its row would leave it: renamed away for the call, then back. The
 * row's insert then fails with a real error of the database's own.
 */
async function withLogUnwritable<T>(
  t: TestNextly,
  table: "audit_log" | "activity_log",
  work: () => Promise<T>
): Promise<T> {
  await t.adapter.executeQuery(`ALTER TABLE ${table} RENAME TO ${table}_away`);
  try {
    return await work();
  } finally {
    await t.adapter.executeQuery(
      `ALTER TABLE ${table}_away RENAME TO ${table}`
    );
  }
}

/**
 * `handle` with every insert refused, as a database refusing the row would,
 * in any transaction opened through it too.
 */
function refusingInserts(handle: object): object {
  return new Proxy(handle, {
    get(target, property) {
      if (property === "insert") {
        return () => ({
          values: async () => {
            throw new Error("row refused in test");
          },
        });
      }
      if (property === "transaction") {
        const open = Reflect.get(target, property) as (
          work: (inner: object) => Promise<unknown>,
          ...rest: unknown[]
        ) => Promise<unknown>;
        return (
          work: (inner: object) => Promise<unknown>,
          ...rest: unknown[]
        ) => open.call(target, inner => work(refusingInserts(inner)), ...rest);
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** The transaction `tx`, with every row written through it refused. */
function refusingRows(tx: TransactionContext): TransactionContext {
  return new Proxy(tx, {
    get(target, property) {
      if (property === "getDrizzle") {
        return () => refusingInserts(target.getDrizzle());
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Every row of `table`, as stored, for a before-and-after comparison. */
async function stored(t: TestNextly, table: string): Promise<string[]> {
  return (await t.adapter.select<Record<string, unknown>>(table))
    .map(row => JSON.stringify(row))
    .sort();
}

/** A small file that is a PDF by its bytes. */
const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n"
);

/** An upload started by `userId` and its bytes sent; its entry's id. */
async function startedUpload(
  i: Install,
  userId: string,
  bytes: Buffer = PDF
): Promise<string> {
  const started = (await (
    await ok(
      await call(userId, "POST", ["files", FILES, "uploads"], {
        filename: "note.pdf",
        mimeType: "application/pdf",
        size: bytes.length,
      }),
      201
    )
  ).json()) as {
    item: {
      id: string;
      upload: Parameters<MemoryPrivateStorage["browserPut"]>[0];
    };
  };
  expect(i.storage.browserPut(started.item.upload, bytes).ok).toBe(true);
  return started.item.id;
}

const PERMISSION_KINDS = [
  "permission-created",
  "permission-updated",
  "permission-deleted",
] as const;

describe.each(getConfiguredTestDialects())(
  "the changes of state beside people and settings are recorded (%s)",
  dialect => {
    it("records a permission's definition made, changed and deleted through the API, by slug, and none for the site's own", async () => {
      const i = await boot(dialect);
      const made = (await (
        await ok(
          await call(i.admin, "POST", ["permissions"], {
            action: "delete",
            resource: "widgets",
            name: "Delete widgets",
            slug: "delete-widgets",
            description: "Takes widgets away",
          })
        )
      ).json()) as { item: { id: string } };
      const id = made.item.id;
      // The name resent as it stands, beside the description that moves.
      await ok(
        await call(i.admin, "PATCH", ["permissions", id], {
          name: "Delete widgets",
          description: "Removes widgets",
        })
      );
      // Resent whole as it stands: nothing moves, and no row is written.
      await ok(
        await call(i.admin, "PATCH", ["permissions", id], {
          name: "Delete widgets",
          description: "Removes widgets",
        })
      );
      await ok(await call(i.admin, "DELETE", ["permissions", id]));
      // The site declaring a permission of its own writes none.
      await new ServiceContainer(i.t.adapter).permissions.ensurePermission(
        "archive",
        "widgets",
        "Archive widgets",
        "archive-widgets"
      );

      const rows = await securityRows(i.t, PERMISSION_KINDS);
      expect(rows.map(named)).toEqual([
        {
          kind: "permission-created",
          actorKind: "staff",
          actorUserId: i.admin,
          targetUserId: null,
          metadata: { permissionId: id, permission: "delete-widgets" },
        },
        {
          kind: "permission-updated",
          actorKind: "staff",
          actorUserId: i.admin,
          targetUserId: null,
          metadata: {
            permissionId: id,
            permission: "delete-widgets",
            changed: ["description"],
          },
        },
        {
          kind: "permission-deleted",
          actorKind: "staff",
          actorUserId: i.admin,
          targetUserId: null,
          metadata: { permissionId: id, permission: "delete-widgets" },
        },
      ]);
      for (const row of rows) {
        expect(JSON.stringify(row.raw)).not.toMatch(
          /Takes widgets|Removes widgets/
        );
        expect(auditKindReading(row.kind).type).toBe("people");
      }

      // Shown to a reader of roles, whose screen lists the permissions, and
      // whose read opens the permissions list; not to a reader of the log
      // alone, nor to a reader of users.
      // The rows above: the readers below are given their permissions
      // through the Direct API, whose own rows are core's.
      const isPermissionRow = (row: ActivityLogRow) =>
        row.source === "audit" &&
        (PERMISSION_KINDS as readonly string[]).includes(
          String(row.row.kind)
        ) &&
        row.row.actorUserId === i.admin;
      const usersReader = await userWhoMay(i.t, "users-reader", "read", [
        "activity-log",
        "users",
      ]);
      const rolesReader = await userWhoMay(i.t, "roles-reader", "read", [
        "activity-log",
        "roles",
      ]);
      const logOnly = await userWhoMay(i.t, "log-reader", "read", [
        "activity-log",
      ]);
      expect(await shownTo(i.t, rolesReader, isPermissionRow)).toBe(3);
      expect(await shownTo(i.t, usersReader, isPermissionRow)).toBe(0);
      expect(await shownTo(i.t, logOnly, isPermissionRow)).toBe(0);
    });

    // Two people making the same permission at once: the one whose insert
    // loses read before the other's row committed, then meets it at the
    // unique index. Made certain here by pointing the loser's first read at a
    // permission no one has, and committing the winner's row only once that
    // read is made, so on MySQL the loser's snapshot is from before it. SQLite
    // runs one transaction at a time, so there the winner's row is stored
    // before the loser's transaction opens.
    it("answers an ensure that lost to one made at the same moment with the row that won, and records nothing for it", async () => {
      const i = await boot(dialect);
      const permissions = new ServiceContainer(i.t.adapter).permissions;
      const won = randomUUID();
      const winner = {
        id: won,
        name: "Delete widgets",
        slug: "delete-widgets",
        action: "delete",
        resource: "widgets",
      };
      const oneAtATime = dialect === "sqlite";
      if (oneAtATime) await i.t.adapter.insert("permissions", winner);
      // Stored from the test's own flow, outside the loser's transaction, on
      // a connection of its own.
      let firstReadMade!: () => void;
      const winnerStored = new Promise<void>(resolve => {
        firstReadMade = resolve;
      }).then(() =>
        oneAtATime ? undefined : i.t.adapter.insert("permissions", winner)
      );
      const reads = permissions as unknown as {
        byActionResource(
          db: unknown,
          action: string,
          resource: string
        ): PromiseLike<unknown[]>;
      };
      const read = reads.byActionResource.bind(permissions);
      vi.spyOn(reads, "byActionResource").mockImplementationOnce(db =>
        Promise.resolve(read(db, "delete", "no-such-resource")).then(
          async rows => {
            firstReadMade();
            await winnerStored;
            return rows;
          }
        )
      );
      const lost = await permissions.ensurePermission(
        "delete",
        "widgets",
        "Delete widgets",
        "delete-widgets",
        undefined,
        undefined,
        { userId: i.admin, actor: { type: "user", id: i.admin } }
      );
      expect(lost).toEqual({ id: won, created: false });
      // It made nothing, so it records nothing.
      expect(await securityRows(i.t, PERMISSION_KINDS)).toEqual([]);
    });

    // A change made by a person commits with its row or not at all, on every
    // dialect: a row the database refuses fails the change, which leaves
    // what it would have changed as it was.
    it("fails a change whose row the database refuses, leaving what it would have changed as it was", async () => {
      const i = await boot(dialect);
      const identity = randomUUID();
      await i.t.adapter.insert(EXTERNAL_IDENTITIES_TABLE, {
        id: identity,
        providerKey: "acme-sso",
        issuer: "https://sso.example.com",
        subject: "subject-1",
        keyDigest: externalIdentityKeyDigest(
          "acme-sso",
          "https://sso.example.com",
          "subject-1"
        ),
        userId: i.person,
        createdAt: new Date("2020-01-01T00:00:00Z"),
      });
      const permission = randomUUID();
      await i.t.adapter.insert("permissions", {
        id: permission,
        name: "Read widgets",
        slug: "read-widgets",
        action: "read",
        resource: "widgets",
      });
      const refused: Array<[string, string, () => Promise<Response>]> = [
        [
          "a role made",
          "roles",
          () =>
            call(i.admin, "POST", ["roles"], {
              name: "Desk lead",
              slug: "desk-lead",
              permissionIds: [permission],
            }),
        ],
        [
          "a permission made",
          "permissions",
          () =>
            call(i.admin, "POST", ["permissions"], {
              action: "delete",
              resource: "widgets",
              name: "Delete widgets",
              slug: "delete-widgets",
            }),
        ],
        [
          "an identity unlinked",
          EXTERNAL_IDENTITIES_TABLE,
          () =>
            call(i.admin, "DELETE", [
              "users",
              i.person,
              "identities",
              identity,
            ]),
        ],
      ];
      for (const [change, table, work] of refused) {
        const before = await stored(i.t, table);
        const res = await withLogUnwritable(i.t, "audit_log", work);
        expect(res.status, `${change}: ${await res.clone().text()}`).toBe(500);
        expect(await stored(i.t, table), change).toEqual(before);
      }
      const refusedActivity: Array<[string, string, () => Promise<Response>]> =
        [
          [
            "a user field made",
            "user_field_definitions",
            () =>
              call(i.admin, "POST", ["user-fields"], {
                name: "deskPhone",
                label: "Desk phone",
                type: "text",
              }),
          ],
          [
            "a language added",
            "nextly_languages",
            () =>
              call(i.admin, "POST", ["languages"], {
                kind: "add",
                code: "de",
                label: "Deutsch",
              }),
          ],
        ];
      for (const [change, table, work] of refusedActivity) {
        const before = await stored(i.t, table);
        const res = await withLogUnwritable(i.t, "activity_log", work);
        expect(res.status, `${change}: ${await res.clone().text()}`).toBe(500);
        expect(await stored(i.t, table), change).toEqual(before);
      }
    });

    // A permission's deletion locks the rows it changes and no others: on
    // MySQL a locking read that uses no index locks every row of its table.
    // Here another transaction holds one permission's row and an uncommitted
    // grant of it, as a role's save in flight does; deleting a different
    // permission, by its action and resource and by its id, finishes rather
    // than waiting on either. SQLite runs one writer at a time, so has no
    // such case.
    it.skipIf(dialect === "sqlite")(
      "deletes a permission while another's row and a grant of it are held, waiting on neither",
      async () => {
        const i = await boot(dialect);
        const permission = async (action: string) => {
          const id = randomUUID();
          await i.t.adapter.insert("permissions", {
            id,
            name: `${action} widgets`,
            slug: `${action}-widgets`,
            action,
            resource: "widgets",
          });
          return id;
        };
        const held = await permission("read");
        const byName = await permission("archive");
        const byId = await permission("publish");
        const role = await makeRole(i.t, "desk-editor");
        let holding!: () => void;
        const holds = new Promise<void>(resolve => (holding = resolve));
        let release!: () => void;
        const released = new Promise<void>(resolve => (release = resolve));
        const holder = i.t.adapter
          .transaction(async tx => {
            await tx.select("permissions", {
              where: { and: [{ column: "id", op: "=", value: held }] },
              forUpdate: true,
            });
            await tx.insert("role_permissions", {
              id: randomUUID(),
              roleId: role,
              permissionId: held,
            });
            holding();
            await released;
            // Taken back, so nothing it held is kept.
            throw new Error("held only for the test");
          })
          .catch(() => undefined);
        await holds;
        const permissions = new ServiceContainer(i.t.adapter).permissions;
        const by = {
          userId: i.admin,
          actor: { type: "user" as const, id: i.admin },
        };
        const within = (work: Promise<void>) =>
          Promise.race([
            work.then(() => "done"),
            new Promise<string>(resolve =>
              setTimeout(() => resolve("waited"), 5_000)
            ),
          ]);
        const deletions = [
          permissions.deletePermission("archive", "widgets", by),
          permissions.deletePermissionById(byId, by),
        ];
        const outcomes: string[] = [];
        for (const deletion of deletions) outcomes.push(await within(deletion));
        release();
        await holder;
        await Promise.allSettled(deletions);
        expect(outcomes).toEqual(["done", "done"]);
        expect(
          (await stored(i.t, "permissions")).filter(
            row => row.includes(byName) || row.includes(byId)
          )
        ).toEqual([]);
      },
      60_000
    );

    // A permission's deletion and a grant of it, at the same moment, on every
    // dialect. The grant's writer holds the permission's row, as every writer
    // of a grant takes it first, and commits while the deletion waits for that
    // row: the deletion then finds the grant and is refused, leaving no grant
    // of a permission that is gone. It can fail only on MySQL, where a
    // transaction's plain reads answer from the snapshot its first one took:
    // taken before the permission's lock, it would predate the grant. On
    // PostgreSQL each statement reads afresh, and SQLite runs one transaction
    // at a time, so there it passes either way.
    it("refuses deleting a permission granted while the deletion waited for its row", async () => {
      const i = await boot(dialect);
      const permission = randomUUID();
      await i.t.adapter.insert("permissions", {
        id: permission,
        name: "Archive widgets",
        slug: "archive-widgets",
        action: "archive",
        resource: "widgets",
      });
      const role = await makeRole(i.t, "desk-archivist");
      let holding!: () => void;
      const holds = new Promise<void>(resolve => (holding = resolve));
      let release!: () => void;
      const released = new Promise<void>(resolve => (release = resolve));
      const grant = i.t.adapter.transaction(async tx => {
        await tx.lockRow("permissions", permission);
        // Its time given, as SQLite's table sets none of its own.
        await tx.insert("role_permissions", {
          id: randomUUID(),
          roleId: role,
          permissionId: permission,
          createdAt: new Date(),
        });
        holding();
        await released;
      });
      await holds;
      // Sent from the test's own flow, outside the grant's transaction.
      const permissions = new ServiceContainer(i.t.adapter).permissions;
      const deletion = permissions
        .deletePermissionById(permission, {
          userId: i.admin,
          actor: { type: "user", id: i.admin },
        })
        .then(
          () => undefined,
          (error: unknown) => error
        );
      // Long enough for the deletion to read and then wait for the row.
      await new Promise(resolve => setTimeout(resolve, 1_500));
      release();
      await grant;
      expect(await deletion).toMatchObject({
        code: "BUSINESS_RULE_VIOLATION",
      });
      expect(
        (await stored(i.t, "permissions")).filter(row =>
          row.includes(permission)
        )
      ).toHaveLength(1);
      expect(await securityRows(i.t, PERMISSION_KINDS)).toEqual([]);
    }, 60_000);

    // The other order: a deletion holds the permission's row and commits
    // while a grant of it waits. The grant then finds the permission gone and
    // writes nothing. It can fail only on MySQL, whose grants table declares
    // no foreign key, so only the grant's own lock of the permission stops
    // it: on PostgreSQL the foreign key refuses the grant, and SQLite runs one
    // transaction at a time, so there it passes either way.
    it("writes no grant of a permission deleted while the grant waited for its row", async () => {
      const i = await boot(dialect);
      const permission = randomUUID();
      await i.t.adapter.insert("permissions", {
        id: permission,
        name: "Archive widgets",
        slug: "archive-widgets",
        action: "archive",
        resource: "widgets",
      });
      const role = await makeRole(i.t, "desk-archivist");
      let holding!: () => void;
      const holds = new Promise<void>(resolve => (holding = resolve));
      let release!: () => void;
      const released = new Promise<void>(resolve => (release = resolve));
      const deletion = i.t.adapter.transaction(async tx => {
        await tx.lockRow("permissions", permission);
        await tx.delete("permissions", {
          and: [{ column: "id", op: "=", value: permission }],
        });
        holding();
        await released;
      });
      await holds;
      // Sent from the test's own flow, outside the deletion's transaction.
      const roles = new ServiceContainer(i.t.adapter).rolePermissions;
      const grant = roles
        .addPermissionToRole(
          role,
          { action: "archive", resource: "widgets" },
          { userId: i.admin, actor: { type: "user", id: i.admin } }
        )
        .then(
          () => undefined,
          (error: unknown) => error
        );
      // Given that long to finish before the deletion commits.
      await Promise.race([
        grant,
        new Promise(resolve => setTimeout(resolve, 3_000)),
      ]);
      release();
      await deletion;
      await grant;
      expect(
        (await stored(i.t, "role_permissions")).filter(row =>
          row.includes(permission)
        )
      ).toEqual([]);
    }, 60_000);

    it("records a sign-in provider unlinked from an account, never the subject it named", async () => {
      const i = await boot(dialect);
      const identity = randomUUID();
      await i.t.adapter.insert(EXTERNAL_IDENTITIES_TABLE, {
        id: identity,
        providerKey: "acme-sso",
        issuer: "https://sso.example.com",
        subject: "subject-4d2a",
        keyDigest: externalIdentityKeyDigest(
          "acme-sso",
          "https://sso.example.com",
          "subject-4d2a"
        ),
        address: "linked-4d2a@example.com",
        userId: i.person,
        createdAt: new Date("2020-01-01T00:00:00Z"),
      });
      await ok(
        await call(i.admin, "DELETE", [
          "users",
          i.person,
          "identities",
          identity,
        ])
      );

      const rows = await securityRows(i.t, ["identity-unlinked"]);
      expect(rows.map(named)).toEqual([
        {
          kind: "identity-unlinked",
          actorKind: "staff",
          actorUserId: i.admin,
          targetUserId: i.person,
          metadata: { identityId: identity, provider: "acme-sso" },
        },
      ]);
      expect(JSON.stringify(rows[0]!.raw)).not.toMatch(/4d2a|sso\.example/);
      expect(auditKindReading("identity-unlinked").type).toBe("people");

      const isUnlink = (row: ActivityLogRow) =>
        row.source === "audit" && row.row.kind === "identity-unlinked";
      const usersReader = await userWhoMay(i.t, "users-reader", "read", [
        "activity-log",
        "users",
      ]);
      const logOnly = await userWhoMay(i.t, "log-reader", "read", [
        "activity-log",
      ]);
      expect(await shownTo(i.t, usersReader, isUnlink)).toBe(1);
      expect(await shownTo(i.t, logOnly, isUnlink)).toBe(0);
    });

    it("records user fields made, changed, reordered and deleted under the site's settings, by name", async () => {
      const i = await boot(dialect);
      const create = async (name: string, label: string) =>
        (
          (await (
            await ok(
              await call(i.admin, "POST", ["user-fields"], {
                name,
                label,
                type: "text",
              }),
              201
            )
          ).json()) as { item: { id: string } }
        ).item.id;
      const phone = await create("deskPhone", "Desk phone 9e1b");
      const pager = await create("pager", "Pager 9e1b");
      // `required` resent as it stands, beside the label that moves.
      await ok(
        await call(i.admin, "PATCH", ["user-fields", phone], {
          label: "Office phone 9e1b",
          required: false,
        })
      );
      // Resent as it stands: no row.
      await ok(
        await call(i.admin, "PATCH", ["user-fields", phone], {
          label: "Office phone 9e1b",
        })
      );
      await ok(
        await call(i.admin, "PATCH", ["user-fields", "reorder"], {
          fieldIds: [pager, phone],
        })
      );
      // The same order again moves nothing.
      await ok(
        await call(i.admin, "PATCH", ["user-fields", "reorder"], {
          fieldIds: [pager, phone],
        })
      );
      await ok(await call(i.admin, "DELETE", ["user-fields", pager]));

      const rows = (await activityRows(i.t, "settings")).filter(
        row => row.metadata?.area === "user-fields"
      );
      expect(
        unordered(
          rows.map(row => [
            row.action,
            row.userId,
            row.entryId,
            row.entryTitle,
            row.metadata,
          ])
        )
      ).toEqual(
        unordered([
          ["create", i.admin, phone, "deskPhone", { area: "user-fields" }],
          ["create", i.admin, pager, "pager", { area: "user-fields" }],
          [
            "update",
            i.admin,
            phone,
            "deskPhone",
            { area: "user-fields", changedFields: ["label"] },
          ],
          [
            "update",
            i.admin,
            "user-fields",
            "User fields",
            { area: "user-fields", changedFields: ["deskPhone", "pager"] },
          ],
          ["delete", i.admin, pager, "pager", { area: "user-fields" }],
        ])
      );
      expect(JSON.stringify(rows.map(row => row.raw))).not.toMatch(/9e1b/);
      for (const row of rows) {
        expect(
          activityRowKindReading(row.raw as unknown as ActivityRowKind).type
        ).toBe("settings");
      }

      const isUserFieldRow = (row: ActivityLogRow) =>
        row.source === "activity" &&
        row.row.collection === "settings" &&
        JSON.stringify(row.row.metadata ?? "").includes("user-fields");
      const settingsReader = await userWhoMay(i.t, "settings-reader", "read", [
        "activity-log",
        "settings",
      ]);
      const logOnly = await userWhoMay(i.t, "log-reader", "read", [
        "activity-log",
      ]);
      expect(await shownTo(i.t, settingsReader, isUserFieldRow)).toBe(5);
      expect(await shownTo(i.t, logOnly, isUserFieldRow)).toBe(0);
    });

    // Through the Direct API as through REST: a call naming a user is that
    // person's change; trusted server code naming none writes no row.
    it("records a user field made through the Direct API as the user the call names, and none for trusted code", async () => {
      const i = await boot(dialect);
      const fields = (
        i.t.nextly as unknown as {
          userFields: {
            create(args: unknown): Promise<{ item: { id: string } }>;
          };
        }
      ).userFields;
      const named = await fields.create({
        data: { name: "deskPhone", label: "Desk phone", type: "text" },
        user: { id: i.admin },
      });
      await fields.create({
        data: { name: "pager", label: "Pager", type: "text" },
        overrideAccess: true,
      });
      const rows = (await activityRows(i.t, "settings")).filter(
        row => row.metadata?.area === "user-fields"
      );
      expect(rows.map(row => [row.action, row.entryId, row.userId])).toEqual([
        ["create", named.item.id, i.admin],
      ]);
    });

    it("records the languages saved, naming the change and the codes, never a label", async () => {
      const i = await boot(dialect);
      await ok(
        await call(i.admin, "POST", ["languages"], {
          kind: "add",
          code: "de",
          label: "Deutsch 5c7e",
        })
      );
      // Saved as it stands: nothing moves, and no row is written.
      await ok(
        await call(i.admin, "POST", ["languages"], {
          kind: "update",
          code: "de",
          label: "Deutsch 5c7e",
        })
      );
      await ok(
        await call(i.admin, "POST", ["languages"], {
          kind: "update",
          code: "de",
          label: "German 5c7e",
        })
      );

      const rows = (await activityRows(i.t, "settings")).filter(
        row => row.metadata?.area === "languages"
      );
      expect(
        unordered(rows.map(row => [row.action, row.userId, row.metadata]))
      ).toEqual(
        unordered([
          [
            "update",
            i.admin,
            {
              area: "languages",
              operation: "add",
              // English, which stood only implied until the first change,
              // is stored with it.
              languages: ["de", "en"],
              changedFields: [
                "active",
                "direction",
                "fallback",
                "isDefault",
                "label",
                "position",
              ],
            },
          ],
          [
            "update",
            i.admin,
            {
              area: "languages",
              operation: "update",
              languages: ["de"],
              changedFields: ["label"],
            },
          ],
        ])
      );
      expect(JSON.stringify(rows.map(row => row.raw))).not.toMatch(/5c7e/);

      const isLanguageRow = (row: ActivityLogRow) =>
        row.source === "activity" &&
        JSON.stringify(row.row.metadata ?? "").includes("languages");
      const settingsReader = await userWhoMay(i.t, "settings-reader", "read", [
        "activity-log",
        "settings",
      ]);
      const logOnly = await userWhoMay(i.t, "log-reader", "read", [
        "activity-log",
      ]);
      expect(await shownTo(i.t, settingsReader, isLanguageRow)).toBe(2);
      expect(await shownTo(i.t, logOnly, isLanguageRow)).toBe(0);
    });

    // The confirm opens no transaction of its own around the entry's write:
    // a write made in one cannot read the definitions afresh and try again
    // after a Schema Builder save, as an entry write does. Its row is written
    // in the write's own transaction, on each attempt, so a retried attempt's
    // row goes with it and one row stands.
    it("records an upload in the entry write's own transaction, opening none around it, with one row through a retried attempt", async () => {
      const i = await boot(dialect);
      const id = await startedUpload(i, i.admin);
      const handler = i.t.getService(
        "collectionsHandler"
      ) as unknown as CollectionsHandler;
      const update = handler.updateEntry.bind(handler);
      const openAtWrite: boolean[] = [];
      let attempts = 0;
      vi.spyOn(handler, "updateEntry").mockImplementation((params, body) => {
        const onWritten = onWrittenOf(params);
        if (onWritten === undefined) return update(params, body);
        openAtWrite.push(i.t.adapter.transactionOpenInFlow());
        return update(
          withOnWritten(params, async (tx, written) => {
            attempts += 1;
            await onWritten(tx, written);
            // The first attempt loses the race for its version's number.
            if (attempts === 1) throw new VersionConflictError();
          }),
          body
        );
      });
      await ok(
        await call(i.admin, "POST", ["files", FILES, "uploads", id, "complete"])
      );
      expect(openAtWrite).toEqual([false]);
      expect(attempts).toBe(2);
      const rows = (await securityRows(i.t, ["file.uploaded"])).filter(
        row => row.metadata?.id === id
      );
      expect(rows.map(row => row.metadata)).toEqual([
        { collection: FILES, id, outcome: "ready" },
      ]);
    });

    // Two confirms of one upload overlap, and the entry write of the one
    // that got the entry first fails once it has stored the checked copy.
    // Its clean-up must not take the copy the other confirm's entry then
    // points at: the file is ready with its bytes there to read. Not on
    // SQLite, where every statement of the process runs on one connection:
    // the second confirm's first read there sees the first's write before
    // it commits, so the two cannot overlap as they do on a server.
    it.skipIf(dialect === "sqlite")(
      "keeps the copy an overlapping confirm's entry points at when the other's entry write fails",
      async () => {
        const i = await boot(dialect);
        const id = await startedUpload(i, i.admin);
        const handler = i.t.getService(
          "collectionsHandler"
        ) as unknown as CollectionsHandler;
        const update = handler.updateEntry.bind(handler);
        let writes = 0;
        vi.spyOn(handler, "updateEntry").mockImplementation((params, body) => {
          const onWritten = onWrittenOf(params);
          writes += 1;
          if (onWritten === undefined || writes > 1)
            return update(params, body);
          // The first confirm's row is refused, after its copy is stored.
          return update(
            withOnWritten(params, (tx, written) =>
              onWritten(refusingRows(tx), written)
            ),
            body
          );
        });
        // The second confirm, sent from the test's own flow once the first
        // removes something, and given that long to finish before it does.
        let sendSecond!: () => void;
        const second = new Promise<void>(resolve => {
          sendSecond = resolve;
        }).then(() =>
          call(i.admin, "POST", ["files", FILES, "uploads", id, "complete"])
        );
        const remove = i.storage.adapter.delete.bind(i.storage.adapter);
        let removals = 0;
        vi.spyOn(i.storage.adapter, "delete").mockImplementation(async key => {
          removals += 1;
          if (removals === 1) {
            sendSecond();
            await Promise.race([
              second,
              new Promise(resolve => setTimeout(resolve, 3000)),
            ]);
          }
          return remove(key);
        });

        const first = await call(i.admin, "POST", [
          "files",
          FILES,
          "uploads",
          id,
          "complete",
        ]);
        expect([200, 500]).toContain(first.status);
        await ok(await second);
        const entry = (await new Nextly({ overrideAccess: true }).findByID({
          collection: FILES,
          id,
        } as never)) as unknown as Record<string, unknown>;
        expect(entry.fileStatus).toBe("ready");
        expect(i.storage.objects.get(String(entry.storageKey))?.bytes).toEqual(
          PDF
        );
      }
    );

    // A row the database refuses fails the confirm, made ready or rejected,
    // and takes no bytes: the upload stays pending with its own, to be
    // confirmed again, and no checked copy is left behind.
    it("fails a confirm whose row the database refuses, leaving the upload pending with its bytes", async () => {
      const i = await boot(dialect);
      const ready = await startedUpload(i, i.admin);
      const fake = await startedUpload(
        i,
        i.admin,
        Buffer.from("<html></html>")
      );
      const objectsBefore = [...i.storage.objects.keys()].sort();
      for (const id of [ready, fake]) {
        const res = await withLogUnwritable(i.t, "audit_log", () =>
          call(i.admin, "POST", ["files", FILES, "uploads", id, "complete"])
        );
        expect(res.status, await res.clone().text()).toBe(500);
        const entry = (await new Nextly({ overrideAccess: true }).findByID({
          collection: FILES,
          id,
        } as never)) as unknown as Record<string, unknown>;
        expect(entry.fileStatus).toBe("pending");
      }
      expect([...i.storage.objects.keys()].sort()).toEqual(objectsBefore);
      // Confirmed again once the row can be written, as nothing was settled.
      await ok(
        await call(i.admin, "POST", [
          "files",
          FILES,
          "uploads",
          ready,
          "complete",
        ])
      );
    });

    // An upload's row is the entry's: shown to whoever may read that entry,
    // so an entry a row-level rule hides from a reader hides its row too, and
    // the row of an entry deleted since is an owner's alone.
    it("shows an upload's row only to who may read its entry, and a deleted entry's to owners alone", async () => {
      const i = await boot(dialect);
      const upload = async (note: string) => {
        const started = (await (
          await ok(
            await call(i.admin, "POST", ["files", DOSSIERS, "uploads"], {
              filename: "note.pdf",
              mimeType: "application/pdf",
              size: PDF.length,
              data: { note },
            }),
            201
          )
        ).json()) as {
          item: {
            id: string;
            upload: Parameters<MemoryPrivateStorage["browserPut"]>[0];
          };
        };
        expect(i.storage.browserPut(started.item.upload, PDF).ok).toBe(true);
        await ok(
          await call(i.admin, "POST", [
            "files",
            DOSSIERS,
            "uploads",
            started.item.id,
            "complete",
          ])
        );
        return started.item.id;
      };
      const open = await upload("open");
      const hidden = await upload("hidden");
      const deleted = await upload("open");
      await new Nextly({ overrideAccess: true }).delete({
        collection: DOSSIERS,
        id: deleted,
      } as never);
      const uploadsOf = (row: ActivityLogRow) =>
        row.source === "audit" &&
        row.row.kind === "file.uploaded" &&
        JSON.stringify(row.row.metadata ?? "").includes(DOSSIERS);
      const reader = await userWhoMay(i.t, "dossiers-reader", "read", [
        "activity-log",
        DOSSIERS,
      ]);
      const seen = async (userId: string) =>
        (
          await visibleActivityRows(
            (await everyRow(i.t)).filter(uploadsOf),
            await resolveActivityViewer(session(userId), readerOf(userId))
          )
        ).rows.map(row => {
          const metadata =
            typeof row.row.metadata === "string"
              ? (JSON.parse(row.row.metadata) as Record<string, unknown>)
              : (row.row.metadata as Record<string, unknown> | null);
          return metadata?.id;
        });
      // Three rows to be shown, so the readings below are of rows that exist.
      expect((await everyRow(i.t)).filter(uploadsOf)).toHaveLength(3);
      expect(await seen(reader)).toEqual([open]);
      expect((await seen(i.admin)).length).toBe(3);
      expect(hidden).not.toBe(open);
    });

    it("records a private file's upload confirmed by who confirmed it, never its name, digest or key", async () => {
      const i = await boot(dialect);
      const upload = async (bytes: Buffer, mimeType = "application/pdf") => {
        const started = (await (
          await ok(
            await call(i.admin, "POST", ["files", FILES, "uploads"], {
              filename: "contract-3b8f.pdf",
              mimeType,
              size: bytes.length,
            }),
            201
          )
        ).json()) as {
          item: {
            id: string;
            upload: Parameters<MemoryPrivateStorage["browserPut"]>[0];
          };
        };
        expect(i.storage.browserPut(started.item.upload, bytes).ok).toBe(true);
        return started.item.id;
      };
      const ready = await upload(
        Buffer.from(
          "%PDF-1.4\n% marker 3b8f\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n"
        )
      );
      await ok(
        await call(i.admin, "POST", [
          "files",
          FILES,
          "uploads",
          ready,
          "complete",
        ])
      );
      // A file that is not what it claims: the confirm rejects it, and the
      // row says so and why.
      const fake = await upload(Buffer.from("<html>3b8f</html>"));
      expect(
        (
          await call(i.admin, "POST", [
            "files",
            FILES,
            "uploads",
            fake,
            "complete",
          ])
        ).status
      ).toBe(400);

      const rows = await securityRows(i.t, ["file.uploaded"]);
      expect(unordered(rows.map(named))).toEqual(
        unordered([
          {
            kind: "file.uploaded",
            actorKind: "staff",
            actorUserId: i.admin,
            targetUserId: null,
            metadata: { collection: FILES, id: ready, outcome: "ready" },
          },
          {
            kind: "file.uploaded",
            actorKind: "staff",
            actorUserId: i.admin,
            targetUserId: null,
            metadata: {
              collection: FILES,
              id: fake,
              outcome: "rejected",
              reason: "type-mismatch",
            },
          },
        ])
      );
      const entry = (await new Nextly({ overrideAccess: true }).findByID({
        collection: FILES,
        id: ready,
      } as never)) as unknown as Record<string, unknown>;
      const stored = JSON.stringify(rows.map(row => row.raw));
      for (const value of [entry.sha256, entry.storageKey]) {
        expect(typeof value).toBe("string");
        expect(stored).not.toContain(String(value));
      }
      expect(stored).not.toMatch(/3b8f/);
      expect(auditKindReading("file.uploaded").type).toBe("security");

      // Shown to a reader of the collection, as a download's row is.
      const isUpload = (row: ActivityLogRow) =>
        row.source === "audit" && row.row.kind === "file.uploaded";
      const filesReader = await userWhoMay(i.t, "files-reader", "read", [
        "activity-log",
        FILES,
      ]);
      const logOnly = await userWhoMay(i.t, "log-reader", "read", [
        "activity-log",
      ]);
      expect(await shownTo(i.t, filesReader, isUpload)).toBe(2);
      expect(await shownTo(i.t, logOnly, isUpload)).toBe(0);
    });
  }
);
