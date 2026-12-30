/**
 * An API key created, changed or revoked is recorded in the security log, in
 * the same transaction as the change, naming who did it and the key by name,
 * id, access and expiry, and never holding any part of the key.
 *
 * Each row is scanned, every column, for the key itself, its prefix and its
 * hash: the prefix is what the keys list shows, so a row that copied the key's
 * listing would carry it. A changed description is named as a field that
 * changed, never by its text.
 */

// Sessions sign with `env.NEXTLY_SECRET`; set before any module reads env.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createHash } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { getDialectTables } from "../../../database/index";
import { Nextly } from "../../../direct-api/nextly";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  makeRole,
  makeUser,
  rest,
  rolledBack,
  securityRows,
  type SecurityRow,
} from "../../audit/__tests__/security-rows-fixture";
import { apiKeyPermissionSlugsFor } from "../api-key-policy";
import type { ApiKeyService } from "../services/api-key-service";
import { grantsNamed } from "../../../auth/__tests__/helpers/grants-named";

const KEY_KINDS = [
  "api-key-created",
  "api-key-updated",
  "api-key-revoked",
] as const;

let handle: TestNextly | undefined;
afterEach(async () => {
  await handle?.destroy();
  handle = undefined;
});

/** A key as the create route answers it. */
interface Created {
  key: string;
  doc: {
    id: string;
    keyPrefix: string;
    expiresAt: string | null;
  };
}

async function boot(dialect: TestDialect): Promise<{ admin: string }> {
  handle = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
  // The install's first account is made super-admin by its creation.
  return { admin: await makeUser(handle, "admin@example.com") };
}

function keyRows(): Promise<SecurityRow[]> {
  return securityRows(handle!, KEY_KINDS);
}

async function create(
  admin: string,
  body: Record<string, unknown>
): Promise<Created> {
  const res = await rest({ session: admin }, "POST", ["api-keys"], body);
  expect(res.status, await res.clone().text()).toBe(201);
  return ((await res.json()) as { item: Created }).item;
}

/**
 * Every part of the key a row must not hold: the key, its prefix, its stored
 * hash, the public id it carries and its secret.
 */
function keyParts(created: Created): string[] {
  const parts = /^nx_live_([0-9a-f]{24})_(.+)$/.exec(created.key);
  expect(parts, "a key carrying an id").not.toBeNull();
  return [
    created.key,
    created.doc.keyPrefix,
    createHash("sha256").update(created.key).digest("hex"),
    parts![1],
    parts![2],
  ];
}

/** Whether any column of the row holds any of `parts`. */
function holdsAny(row: SecurityRow, parts: string[]): string[] {
  const text = Object.values(row.raw)
    .map(value =>
      typeof value === "string" ? value : JSON.stringify(value ?? null)
    )
    .join("\n");
  return parts.filter(part => text.includes(part));
}

/** The parts of a row the criteria name, for one comparison. */
function named(row: SecurityRow) {
  return {
    kind: row.kind,
    actorKind: row.actorKind,
    actorUserId: row.actorUserId,
    metadata: row.metadata,
  };
}

/**
 * Run `statement` in a transaction of its own and hold it open, its locks
 * taken, until `release` is called; `done` settles when it has committed.
 * Should the transaction fail before its statement holds its locks, that
 * failure rejects at once rather than leave the wait to time out.
 */
async function holdThen(
  statement: unknown
): Promise<{ release: () => void; done: Promise<void> }> {
  const db = handle!.adapter.getDrizzle() as unknown as {
    transaction: <T>(
      work: (tx: { execute: (q: unknown) => Promise<unknown> }) => Promise<T>
    ) => Promise<T>;
  };
  let held!: () => void;
  const taken = new Promise<void>(resolve => (held = resolve));
  let release!: () => void;
  const mayCommit = new Promise<void>(resolve => (release = resolve));
  const done = db.transaction(async tx => {
    await tx.execute(statement);
    held();
    await mayCommit;
  });
  // `done` settles only after `release`, unless the transaction failed.
  await Promise.race([taken, done]);
  return { release, done };
}

/** Resolves once a statement on this test's database waits for a lock. */
async function untilAnotherWaitsOnALock(timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await handle!.adapter.executeQuery<{ n: number | string }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`
    );
    if (Number(rows[0]?.n ?? 0) > 0) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error("no statement waited for a lock");
}

/**
 * Wait until a statement waits on a lock, then `release` the transaction
 * holding it. Should no statement come to wait, the hold is released
 * anyway and everything `started` is let settle before the failure is
 * thrown, so no transaction is left holding its locks into teardown.
 */
async function releaseOnceWaitedOn(
  release: () => void,
  started: Promise<unknown>[]
): Promise<void> {
  try {
    await untilAnotherWaitsOnALock();
  } catch (error) {
    release();
    await Promise.allSettled(started);
    throw error;
  }
  release();
}

function apiKeys(): ApiKeyService {
  return handle!.getService("apiKeyService") as unknown as ApiKeyService;
}

describe.each(getConfiguredTestDialects())(
  "API key changes are recorded in the security log (%s)",
  dialect => {
    it("records a key created, renamed and revoked, and no part of the key", async () => {
      const { admin } = await boot(dialect);

      const created = await create(admin, {
        name: "frontend",
        description: "the shop's build",
        tokenType: "read-only",
        expiresIn: "30d",
      });
      const id = created.doc.id;
      const renamed = await rest(
        { session: admin },
        "PATCH",
        ["api-keys", id],
        { name: "storefront", description: "the shop's nightly build" }
      );
      expect(renamed.status, await renamed.clone().text()).toBe(200);
      const revoked = await rest({ session: admin }, "DELETE", [
        "api-keys",
        id,
      ]);
      expect(revoked.status, await revoked.clone().text()).toBe(200);

      // An ordinary key: each row says it is not an agent's.
      const key = {
        apiKeyId: id,
        tokenType: "read-only",
        expiresAt: created.doc.expiresAt,
        forAgent: false,
      };
      expect(created.doc.expiresAt).not.toBeNull();
      const rows = await keyRows();
      expect(rows.map(named)).toEqual([
        {
          kind: "api-key-created",
          actorKind: "staff",
          actorUserId: admin,
          metadata: { ...key, name: "frontend" },
        },
        {
          kind: "api-key-updated",
          actorKind: "staff",
          actorUserId: admin,
          metadata: {
            ...key,
            name: "storefront",
            changed: ["name", "description"],
          },
        },
        {
          kind: "api-key-revoked",
          actorKind: "staff",
          actorUserId: admin,
          metadata: { ...key, name: "storefront" },
        },
      ]);

      // The positive control for the scan below: the key's own row in the
      // keys table does hold its prefix and hash.
      const { apiKeys: table } = getDialectTables();
      const [stored] = (await (
        handle!.adapter.getDrizzle() as unknown as {
          select: () => {
            from: (t: unknown) => {
              where: (c: unknown) => Promise<Record<string, unknown>[]>;
            };
          };
        }
      )
        .select()
        .from(table)
        .where(eq(table.id, id))) as Record<string, unknown>[];
      expect(
        holdsAny(
          {
            ...rows[0],
            raw: stored,
          },
          keyParts(created)
        )
      ).toEqual(keyParts(created).slice(1, 3));

      for (const row of rows) {
        expect(holdsAny(row, keyParts(created)), row.kind).toEqual([]);
        expect(holdsAny(row, ["the shop's"]), row.kind).toEqual([]);
      }
    });

    it("names a role-based key's role, and a key that never expires", async () => {
      const { admin } = await boot(dialect);
      const role = await makeRole(handle!, "build-bot");

      const created = await create(admin, {
        name: "builder",
        tokenType: "role-based",
        roleId: role,
        expiresIn: "unlimited",
      });

      expect((await keyRows()).map(named)).toEqual([
        {
          kind: "api-key-created",
          actorKind: "staff",
          actorUserId: admin,
          metadata: {
            apiKeyId: created.doc.id,
            name: "builder",
            tokenType: "role-based",
            roleId: role,
            expiresAt: null,
            forAgent: false,
          },
        },
      ]);
    });

    it("records a revocation once: revoking a revoked key records nothing", async () => {
      const { admin } = await boot(dialect);
      const created = await create(admin, {
        name: "once",
        tokenType: "read-only",
        expiresIn: "7d",
      });

      const revoke = () =>
        apiKeys().revokeApiKey(created.doc.id, admin, { allUsers: true });
      // Each says whether it was the one that turned the key off.
      expect([await revoke(), await revoke()]).toEqual([true, false]);

      expect((await keyRows()).map(row => row.kind)).toEqual([
        "api-key-created",
        "api-key-revoked",
      ]);
    });

    it("records one revocation when two arrive together", async () => {
      const { admin } = await boot(dialect);
      const created = await create(admin, {
        name: "raced",
        tokenType: "read-only",
        expiresIn: "7d",
      });

      // Both read the key as active before either revokes it.
      await Promise.all([
        apiKeys().revokeApiKey(created.doc.id, admin, { allUsers: true }),
        apiKeys().revokeApiKey(created.doc.id, admin, { allUsers: true }),
      ]);

      expect((await keyRows()).map(row => row.kind)).toEqual([
        "api-key-created",
        "api-key-revoked",
      ]);
    });

    // A deletion locks the account and then the key rows its foreign keys
    // reach. A key change that locked its key row first and its maker's
    // account only for its security row would wait on the deletion while
    // the deletion waited on it. PostgreSQL alone here: its waits can be
    // watched, and a lock that is never granted fails fast.
    it.runIf(dialect === "postgresql")(
      "locks its maker's account before the key, as a deletion does",
      async () => {
        const { admin } = await boot(dialect);
        const created = await create(admin, {
          name: "contested",
          tokenType: "read-only",
          expiresIn: "7d",
        });
        const db = handle!.adapter.getDrizzle() as unknown as {
          transaction: <T>(
            work: (tx: {
              execute: (q: unknown) => Promise<unknown>;
            }) => Promise<T>
          ) => Promise<T>;
        };
        let accountHeld!: () => void;
        const held = new Promise<void>(resolve => (accountHeld = resolve));
        let release!: () => void;
        const mayGoOn = new Promise<void>(resolve => (release = resolve));

        // Stands in for a deletion of the maker: the account first, then the
        // key row, failing rather than waiting long for it.
        const deletion = db.transaction(async tx => {
          await tx.execute(
            sql`select id from users where id = ${admin} for update`
          );
          accountHeld();
          await mayGoOn;
          await tx.execute(sql`set local lock_timeout = '3s'`);
          await tx.execute(
            sql`update api_keys set name = 'held' where id = ${created.doc.id}`
          );
        });
        await held;
        const change = apiKeys().updateApiKey(
          created.doc.id,
          admin,
          { name: "renamed" },
          { allUsers: true }
        );
        await releaseOnceWaitedOn(release, [deletion, change]);

        await expect(deletion).resolves.toBeUndefined();
        await expect(change).resolves.toMatchObject({ name: "renamed" });
      }
    );

    // A key gone between the read that found it and the update (its maker's
    // account deleted, which takes the key with it) was not changed. The
    // deletion holds the account; the update reads the key, then waits for
    // the account, and goes on once the deletion has committed.
    it.runIf(dialect === "postgresql")(
      "records no change to a key deleted with its maker during the update",
      async () => {
        await boot(dialect);
        const owner = await makeUser(handle!, "owner@example.com");
        const { meta } = await apiKeys().createApiKey(owner, {
          name: "doomed",
          tokenType: "read-only",
          expiresIn: "7d",
        });
        const deletion = await holdThen(
          sql`delete from users where id = ${owner}`
        );
        const change = apiKeys().updateApiKey(
          meta.id,
          owner,
          { name: "renamed" },
          { allUsers: true }
        );
        await releaseOnceWaitedOn(deletion.release, [deletion.done, change]);

        await expect(deletion.done).resolves.toBeUndefined();
        await expect(change).rejects.toThrow();
        expect(
          (await keyRows())
            .map(row => row.kind)
            .filter(k => k !== "api-key-created")
        ).toEqual([]);
      }
    );

    // A description-only change waits on a rename holding the key, and its
    // row names the key as the change leaves it: renamed.
    it.runIf(dialect === "postgresql")(
      "names a key as the change leaves it, after a rename it waited on",
      async () => {
        const { admin } = await boot(dialect);
        const created = await create(admin, {
          name: "frontend",
          tokenType: "read-only",
          expiresIn: "7d",
        });
        const rename = await holdThen(
          sql`update api_keys set name = 'storefront' where id = ${created.doc.id}`
        );
        const change = apiKeys().updateApiKey(
          created.doc.id,
          admin,
          { description: "nightly" },
          { allUsers: true }
        );
        await releaseOnceWaitedOn(rename.release, [rename.done, change]);

        await expect(rename.done).resolves.toBeUndefined();
        await expect(change).resolves.toMatchObject({ name: "storefront" });
        const updated = (await keyRows()).filter(
          row => row.kind === "api-key-updated"
        );
        expect(updated.map(row => row.metadata?.name)).toEqual(["storefront"]);
      }
    );

    // A change waits on a transaction taking the key's role from it, as a
    // deletion of the role does (`on delete set null`), and its row names the
    // key as the change leaves it: with no role.
    it.runIf(dialect === "postgresql")(
      "names a key's role as the change leaves it, after its role was taken while the change waited",
      async () => {
        const { admin } = await boot(dialect);
        const role = await makeRole(handle!, "build-bot");
        const created = await create(admin, {
          name: "builder",
          tokenType: "role-based",
          roleId: role,
          expiresIn: "7d",
        });
        const unrole = await holdThen(
          sql`update api_keys set role_id = null where id = ${created.doc.id}`
        );
        const change = apiKeys().updateApiKey(
          created.doc.id,
          admin,
          { description: "nightly" },
          { allUsers: true }
        );
        await releaseOnceWaitedOn(unrole.release, [unrole.done, change]);

        await expect(unrole.done).resolves.toBeUndefined();
        await expect(change).resolves.toBeDefined();
        const updated = (await keyRows()).filter(
          row => row.kind === "api-key-updated"
        );
        expect(updated.map(row => row.metadata?.roleId ?? null)).toEqual([
          null,
        ]);
      }
    );

    // A revocation waits on a rename holding the key, and its row names the
    // key as the revocation leaves it: renamed.
    it.runIf(dialect === "postgresql")(
      "names a revoked key as the revocation leaves it, after a rename it waited on",
      async () => {
        const { admin } = await boot(dialect);
        const created = await create(admin, {
          name: "frontend",
          tokenType: "read-only",
          expiresIn: "7d",
        });
        const rename = await holdThen(
          sql`update api_keys set name = 'storefront' where id = ${created.doc.id}`
        );
        const change = apiKeys().revokeApiKey(created.doc.id, admin, {
          allUsers: true,
        });
        await releaseOnceWaitedOn(rename.release, [rename.done, change]);

        await expect(rename.done).resolves.toBeUndefined();
        // It turned the key off itself, once the rename let it go.
        await expect(change).resolves.toBe(true);
        const revoked = (await keyRows()).filter(
          row => row.kind === "api-key-revoked"
        );
        expect(revoked.map(row => row.metadata?.name)).toEqual(["storefront"]);
      }
    );

    it("names the checked caller of a Direct API key change", async () => {
      const { admin } = await boot(dialect);
      const keys = (
        handle!.nextly as unknown as {
          apiKeys: {
            create: (a: Record<string, unknown>) => Promise<{
              doc: { id: string };
            }>;
            update: (a: Record<string, unknown>) => Promise<unknown>;
            revoke: (a: Record<string, unknown>) => Promise<unknown>;
          };
        }
      ).apiKeys;
      const checked = { user: { id: admin }, overrideAccess: false };

      const made = await keys.create({
        userId: admin,
        name: "checked",
        tokenType: "read-only",
        expiresIn: "7d",
        ...checked,
      });
      await keys.update({ id: made.doc.id, name: "checked2", ...checked });
      await keys.revoke({ id: made.doc.id, ...checked });

      expect(
        (await keyRows()).map(row => [row.kind, row.actorKind, row.actorUserId])
      ).toEqual([
        ["api-key-created", "staff", admin],
        ["api-key-updated", "staff", admin],
        ["api-key-revoked", "staff", admin],
      ]);
    });

    // A checked caller scoped to a key may not make, change or revoke keys,
    // as over REST, so no such change is ever recorded as the key's.
    it("refuses a checked Direct API key change by a caller scoped to a key, and records nothing", async () => {
      const { admin } = await boot(dialect);
      const made = await create(admin, {
        name: "kept",
        tokenType: "read-only",
        expiresIn: "7d",
      });
      const keys = (
        handle!.nextly as unknown as {
          apiKeys: {
            create: (a: Record<string, unknown>) => Promise<unknown>;
            update: (a: Record<string, unknown>) => Promise<unknown>;
            revoke: (a: Record<string, unknown>) => Promise<unknown>;
          };
        }
      ).apiKeys;
      // The scope holds every permission the three changes ask, so what
      // refuses them is the kind of caller, not a missing permission.
      const keyScoped = {
        user: { id: admin },
        actor: {
          actorType: "apiKey" as const,
          permissions: (["create", "update", "delete"] as const).flatMap(
            operation => apiKeyPermissionSlugsFor(operation)
          ),
          grants: grantsNamed(
            (["create", "update", "delete"] as const).flatMap(operation =>
              apiKeyPermissionSlugsFor(operation)
            )
          ),
        },
        overrideAccess: false,
      };
      const personOnly = {
        code: "FORBIDDEN",
        publicMessage: "Only a signed-in person can manage API keys.",
      };

      await expect(
        keys.create({
          userId: admin,
          name: "minted",
          tokenType: "read-only",
          expiresIn: "7d",
          ...keyScoped,
        })
      ).rejects.toMatchObject(personOnly);
      await expect(
        keys.update({ id: made.doc.id, name: "renamed", ...keyScoped })
      ).rejects.toMatchObject(personOnly);
      await expect(
        keys.revoke({ id: made.doc.id, ...keyScoped })
      ).rejects.toMatchObject(personOnly);

      expect((await keyRows()).map(row => row.kind)).toEqual([
        "api-key-created",
      ]);
    });

    /** The Direct API's apiKeys namespace, on an instance with `defaults`. */
    function apiKeysOn(defaults: Record<string, unknown>) {
      return (
        new Nextly(defaults) as unknown as {
          apiKeys: {
            update: (args: Record<string, unknown>) => Promise<unknown>;
          };
        }
      ).apiKeys;
    }

    /** Who each `api-key-updated` row names. */
    async function updatedBy() {
      return (await keyRows())
        .filter(row => row.kind === "api-key-updated")
        .map(row => [row.actorKind, row.actorUserId]);
    }

    // Who a Direct API call is recorded as made by is who it is authorized
    // as: the call's user over the instance's, read as a checked call reads
    // them.
    it("names the instance's default user on a Direct API key change that names none", async () => {
      const { admin } = await boot(dialect);
      const made = await create(admin, {
        name: "kept",
        tokenType: "read-only",
        expiresIn: "7d",
      });

      await apiKeysOn({ user: { id: admin } }).update({
        id: made.doc.id,
        name: "renamed",
        overrideAccess: true,
      });

      expect(await updatedBy()).toEqual([["staff", admin]]);
    });

    it("names a Direct API key change's own user over the instance's key, as a person", async () => {
      const { admin } = await boot(dialect);
      const other = await makeUser(handle!, "other@example.com");
      const made = await create(admin, {
        name: "kept",
        tokenType: "read-only",
        expiresIn: "7d",
      });

      // A user named without a key drops the instance's key scope.
      await apiKeysOn({
        user: { id: admin },
        actor: {
          actorType: "apiKey",
          permissions: apiKeyPermissionSlugsFor("update"),
          grants: grantsNamed(apiKeyPermissionSlugsFor("update")),
        },
      }).update({
        id: made.doc.id,
        name: "renamed",
        user: { id: other },
        overrideAccess: true,
      });

      expect(await updatedBy()).toEqual([["staff", other]]);
    });

    it("records a Direct API key change that clears the instance's user as core", async () => {
      const { admin } = await boot(dialect);
      const made = await create(admin, {
        name: "kept",
        tokenType: "read-only",
        expiresIn: "7d",
      });

      await apiKeysOn({ user: { id: admin } }).update({
        id: made.doc.id,
        name: "renamed",
        user: undefined,
        overrideAccess: true,
      });

      expect(await updatedBy()).toEqual([["core", null]]);
    });

    it("names who made a Direct API key change: the call's user, or core without one", async () => {
      const { admin } = await boot(dialect);
      const owner = await makeUser(handle!, "owner@example.com");
      const keys = (
        handle!.nextly as unknown as {
          apiKeys: {
            create: (a: Record<string, unknown>) => Promise<{
              doc: { id: string };
            }>;
            update: (a: Record<string, unknown>) => Promise<unknown>;
            revoke: (a: Record<string, unknown>) => Promise<unknown>;
          };
        }
      ).apiKeys;
      // Trusted, as the Direct API's default is today; set rather than
      // relied on.
      const asAdmin = { user: { id: admin }, overrideAccess: true };
      const input = { userId: owner, tokenType: "read-only", expiresIn: "7d" };

      const byAdmin = await keys.create({ ...input, name: "a", ...asAdmin });
      await keys.update({ id: byAdmin.doc.id, name: "a2", ...asAdmin });
      await keys.revoke({ id: byAdmin.doc.id, ...asAdmin });
      const trusted = { overrideAccess: true };
      const byCore = await keys.create({ ...input, name: "c", ...trusted });
      await keys.update({ id: byCore.doc.id, name: "c2", ...trusted });
      await keys.revoke({ id: byCore.doc.id, ...trusted });

      const actors = (await keyRows()).map(row => [
        row.kind,
        row.metadata?.apiKeyId === byAdmin.doc.id ? "a" : "c",
        row.actorKind,
        row.actorUserId,
      ]);
      expect(actors).toEqual([
        ["api-key-created", "a", "staff", admin],
        ["api-key-created", "c", "core", null],
        ["api-key-updated", "a", "staff", admin],
        ["api-key-updated", "c", "core", null],
        ["api-key-revoked", "a", "staff", admin],
        ["api-key-revoked", "c", "core", null],
      ]);
    });

    // Creation and a change. A revocation's row is written the same way, but
    // a revocation also closes the key's expiry notice, which reads on a
    // connection of its own and so cannot run inside a caller's transaction.
    it("leaves no row for a key change rolled back", async () => {
      const { admin } = await boot(dialect);
      const created = await create(admin, {
        name: "kept",
        tokenType: "read-only",
        expiresIn: "7d",
      });

      await rolledBack(handle!, () =>
        apiKeys().createApiKey(admin, {
          name: "never",
          tokenType: "read-only",
          expiresIn: "7d",
        })
      );
      await rolledBack(handle!, () =>
        apiKeys().updateApiKey(
          created.doc.id,
          admin,
          { name: "never" },
          { allUsers: true }
        )
      );

      const keys = await apiKeys().listApiKeys(admin, { allUsers: true });
      expect(keys.map(k => [k.name, k.isActive])).toEqual([["kept", true]]);
      expect((await keyRows()).map(row => row.kind)).toEqual([
        "api-key-created",
      ]);
    });
  }
);
