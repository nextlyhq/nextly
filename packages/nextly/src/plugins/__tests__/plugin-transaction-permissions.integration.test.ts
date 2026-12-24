/**
 * Permission checks and the permission epoch inside a plugin's own
 * `ctx.db.transaction`.
 *
 * A check made inside one reads on the transaction's connection, as a
 * caller's own transaction: it sees the roles the transaction changed, and
 * nothing it reads is answered from, or kept in, the process's caches, so a
 * rolled-back grant leaves nothing behind. An account's standing, which an
 * API key's check asks, is read the same way. The epoch every instance compares
 * cached answers against is a shared counter, read on the pool and never from
 * a transaction: inside one an ordinary refresh answers from this process's
 * copy, and a forced one, or a bump, waits for the commit and is dropped on a
 * rollback; meanwhile this process trusts no cached answer.
 *
 * PostgreSQL and MySQL are the evidence: a read through the pool there runs on
 * another connection, blind to the transaction's writes. SQLite has one
 * connection; its leg is the control that the fixture reaches each path, and
 * the cases needing a second connection are left out there.
 *
 * @module plugins/__tests__/plugin-transaction-permissions.integration.test
 */
import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { storedEpochRevision } from "../../__tests__/fixtures/epoch-row";
import { userWhoMay } from "../../__tests__/fixtures/permission-holders";
import {
  onceForRequest,
  onceForRequestAbout,
  rememberRuleOutcome,
  runWithAccessMemo,
} from "../../auth/access/request-memo";
import { accountIsActive } from "../../auth/session/session-standing";
import { defineCollection, text } from "../../config";
import { ServiceContainer } from "../../services/index";
import { hasAnyPermission } from "../../services/lib/permissions";
import {
  bumpEpoch,
  currentEpoch,
  epochIsTrustworthy,
  refreshEpoch,
} from "../../services/lib/rbac-epoch";
import { mayWriteEntry } from "../entry-write-access";
import { definePlugin, type PluginContext } from "../plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

const NOTES = "ptp_notes";

let current: TestNextly | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

/**
 * Opens the next transaction the adapter begins as REPEATABLE READ on MySQL,
 * by name: MySQL's default level, named so the case keeps proving what it
 * proves under a snapshot whatever level Nextly's own MySQL transactions
 * take. Elsewhere nothing changes.
 */
function nextTransactionRepeatableRead(
  t: TestNextly,
  dialect: TestDialect
): void {
  if (dialect !== "mysql") return;
  const adapter = t.adapter as unknown as {
    transaction(work: unknown, options?: object): Promise<unknown>;
  };
  const original = adapter.transaction.bind(adapter);
  vi.spyOn(adapter, "transaction").mockImplementationOnce((work, options) =>
    original(work, { ...options, isolationLevel: "repeatable read" })
  );
}

interface PermissionsApi {
  permissions: {
    find(a: {
      limit: number;
    }): Promise<{ items: { id: string; slug: string }[] }>;
    create(a: {
      data: Record<string, unknown>;
    }): Promise<{ item: { id: string } }>;
  };
  roles: {
    create(a: {
      data: Record<string, unknown>;
    }): Promise<{ item: { id: string } }>;
  };
}

/** A site, the plugin context it started, and a role that may update notes. */
async function boot(dialect: TestDialect): Promise<{
  t: TestNextly;
  ctx: PluginContext;
  updater: string;
  roles: ServiceContainer["userRoles"];
}> {
  let ctx: PluginContext | undefined;
  current = await createTestNextly({
    dialect,
    plugins: [
      definePlugin({
        name: "@test/plugin-transaction-permissions",
        version: "1.0.0",
        nextly: ">=0.0.0",
        init(captured) {
          ctx = captured;
        },
      }),
    ],
    // No rule of its own for an update: the caller's permissions decide.
    collections: [
      defineCollection({
        slug: NOTES,
        access: { read: () => true, create: () => true },
        fields: [text({ name: "title" })],
      }),
    ],
  });
  if (!ctx) throw new Error("the plugin never started");
  const api = current.nextly as unknown as PermissionsApi;
  const slug = `update-${NOTES}`;
  const seeded = await api.permissions.find({ limit: 1000 });
  const permission =
    seeded.items.find(each => each.slug === slug)?.id ??
    (
      await api.permissions.create({
        data: { action: "update", resource: NOTES, name: slug, slug },
      })
    ).item.id;
  const role = await api.roles.create({
    data: {
      name: `Updates ${NOTES}`,
      slug: `updates-${NOTES}-${randomUUID().slice(0, 8)}`,
      permissionIds: [permission],
    },
  });
  return {
    t: current,
    ctx,
    updater: role.item.id,
    roles: new ServiceContainer(current.adapter).userRoles,
  };
}

/** A note, and a person who may read notes but not update them. */
async function noteAndReader(
  t: TestNextly
): Promise<{ id: string; person: string }> {
  const made = (await t.nextly.create({
    collection: NOTES,
    overrideAccess: true,
    data: { title: "a note" },
  } as never)) as unknown as { item: { id: string | number } };
  const person = await userWhoMay(
    t,
    `ptp-${randomUUID().slice(0, 8)}`,
    "read",
    [NOTES]
  );
  return { id: String(made.item.id), person };
}

/** Whether `person` may update the note, as a plugin asks it. */
function mayUpdate(person: string, id: string): Promise<boolean> {
  return mayWriteEntry(
    { user: { id: person } },
    { collection: NOTES, id, fields: ["title"], data: { title: "x" } }
  );
}

/**
 * A full-access key of `person`'s, which holds what its creator's roles hold,
 * and what checking it answers at each call: whether it is valid, and the
 * permissions it carries.
 */
async function keyOf(
  t: TestNextly,
  person: string
): Promise<() => Promise<{ valid: boolean; permissions: string[] }>> {
  const keys = t.getService("apiKeyService") as unknown as {
    createApiKey(
      user: string,
      input: Record<string, unknown>
    ): Promise<{ key: string }>;
  };
  const { key } = await keys.createApiKey(person, {
    name: "the reader's key",
    tokenType: "full-access",
    expiresIn: "unlimited",
  });
  const access = (
    t.nextly as unknown as {
      access: {
        checkApiKey(a: { rawKey: string }): Promise<{
          valid: boolean;
          permissions?: string[];
        }>;
      };
    }
  ).access;
  return async () => {
    const checked = await access.checkApiKey({ rawKey: key });
    return { valid: checked.valid, permissions: checked.permissions ?? [] };
  };
}

describe.each(getConfiguredTestDialects())(
  "permission checks inside a plugin's transaction (integration, %s)",
  dialect => {
    it("answers a check with a role the transaction granted", async () => {
      const { t, ctx, updater, roles } = await boot(dialect);
      const { id, person } = await noteAndReader(t);

      const inside = await ctx.db.transaction(async () => {
        await roles.assignRoleToUser(person, updater);
        return mayUpdate(person, id);
      });

      expect(inside).toBe(true);
    }, 60_000);

    it("keeps no answer of a rolled-back grant, in any cache", async () => {
      const { t, ctx, updater, roles } = await boot(dialect);
      const { id, person } = await noteAndReader(t);
      // Asked first on the pool, so a cached answer exists to be overwritten.
      expect(await mayUpdate(person, id)).toBe(false);
      const givesUp = new Error("the plugin gives up");

      let inside: boolean | undefined;
      const outcome = await ctx.db
        .transaction(async () => {
          await roles.assignRoleToUser(person, updater);
          inside = await mayUpdate(person, id);
          throw givesUp;
        })
        .then(
          () => "committed",
          (error: unknown) => error
        );

      expect(outcome).toBe(givesUp);
      expect(inside).toBe(true);
      expect(await mayUpdate(person, id)).toBe(false);
    }, 60_000);

    it("lets other callers see a committed grant once the epoch moves", async () => {
      const { t, ctx, updater, roles } = await boot(dialect);
      const { id, person } = await noteAndReader(t);
      expect(await mayUpdate(person, id)).toBe(false);

      await ctx.db.transaction(async () => {
        await roles.assignRoleToUser(person, updater);
      });

      expect(await mayUpdate(person, id)).toBe(true);
    }, 60_000);

    it("bumps the epoch once the transaction commits, and not at all if it rolls back", async () => {
      const { t, ctx } = await boot(dialect);
      const before = await refreshEpoch({ force: true });
      const storedBefore = await storedEpochRevision(t.adapter, t.adapter);

      await ctx.db.transaction(async () => {
        await bumpEpoch();
        // Nothing moved yet, and nothing cached is trusted meanwhile.
        expect(currentEpoch()).toBe(before);
        expect(epochIsTrustworthy()).toBe(false);
        // Not written on the plugin's transaction either, as the transaction
        // itself reads the row (a core transaction's bump is; see
        // `rbac-epoch-in-a-core-transaction.integration.test.ts`).
        expect(
          await t.adapter.transaction((tx: { getDrizzle(): unknown }) =>
            storedEpochRevision(t.adapter, tx)
          )
        ).toBe(storedBefore);
      });
      // Moved by the commit itself, not by a refresh asked for later.
      expect(currentEpoch()).not.toBe(before);
      expect(epochIsTrustworthy()).toBe(true);
      expect(await storedEpochRevision(t.adapter, t.adapter)).toBe(
        storedBefore + 1
      );

      // A bump in a transaction that rolls back moves nothing.
      const settled = currentEpoch();
      await ctx.db
        .transaction(async () => {
          await bumpEpoch();
          throw new Error("the plugin gives up");
        })
        .catch(() => undefined);
      expect(currentEpoch()).toBe(settled);
      expect(await refreshEpoch({ force: true })).toBe(settled);
    }, 60_000);

    it.each([
      ["with an answer cached before", true],
      ["with nothing cached before", false],
    ])(
      "keeps no cached answer of a rolled-back grant, for any-of checks or an API key, %s",
      async (_case, warm) => {
        const { t, ctx, updater, roles } = await boot(dialect);
        const { person } = await noteAndReader(t);
        const checkKey = await keyOf(t, person);
        const update = { action: "update", resource: NOTES };
        const keyMayUpdate = async () =>
          (await checkKey()).permissions.includes(`update-${NOTES}`);
        // Asked first on the pool, so a cached answer exists to be replaced,
        // unless the case asks with nothing cached.
        if (warm) {
          expect(await hasAnyPermission(person, [update])).toBe(false);
          expect(await keyMayUpdate()).toBe(false);
        }

        let inside: { anyOf: boolean; key: boolean } | undefined;
        await ctx.db
          .transaction(async () => {
            await roles.assignRoleToUser(person, updater);
            inside = {
              anyOf: await hasAnyPermission(person, [update]),
              key: await keyMayUpdate(),
            };
            throw new Error("the plugin gives up");
          })
          .catch(() => undefined);

        expect(inside).toEqual({ anyOf: true, key: true });
        expect(await hasAnyPermission(person, [update])).toBe(false);
        expect(await keyMayUpdate()).toBe(false);
      },
      60_000
    );

    // The account's standing (whether it is active) is read on the transaction
    // too, and kept out of the process's cache both ways: the cache neither
    // answers inside for what the transaction changed, nor keeps what only the
    // transaction saw once it rolls back.
    it.each([
      ["with the standing cached before", true],
      ["with nothing cached before", false],
    ])(
      "sees a deactivation the transaction made, and keeps none of it once it rolls back, %s",
      async (_case, warm) => {
        const { t, ctx } = await boot(dialect);
        const { person } = await noteAndReader(t);
        const checkKey = await keyOf(t, person);
        if (warm) {
          expect(await accountIsActive(person)).toBe(true);
          expect((await checkKey()).valid).toBe(true);
        }

        let inside: { active: boolean; key: boolean } | undefined;
        await ctx.db
          .transaction(async () => {
            await t.nextly.users.update({
              id: person,
              data: { isActive: false },
            });
            inside = {
              active: await accountIsActive(person),
              key: (await checkKey()).valid,
            };
            throw new Error("the plugin gives up");
          })
          .catch(() => undefined);

        expect(inside).toEqual({ active: false, key: false });
        expect(await accountIsActive(person)).toBe(true);
        expect((await checkKey()).valid).toBe(true);
      },
      60_000
    );

    // One request, as a route's: what its memos keep (a read rule's outcome,
    // an answer about a key or a scope) is asked afresh while the flow reads
    // on a plugin's transaction, and nothing asked there is kept for the rest
    // of the request, which goes on after the transaction rolls back.
    it.each([
      ["a rule outcome"],
      ["an answer about a subject"],
      ["an answer about a name"],
    ] as const)(
      "does not reuse %s read inside a rolled-back transaction later in the request",
      async memo => {
        const { t, ctx } = await boot(dialect);
        const { id } = await noteAndReader(t);
        const subject = {};
        const title = async () =>
          (
            (await ctx.services.collections.findEntryById(NOTES, id, {
              as: "system",
            })) as { title?: unknown }
          ).title;
        const once = (ask: () => Promise<unknown>) =>
          memo === "a rule outcome"
            ? rememberRuleOutcome("ptp-question", ask)
            : memo === "an answer about a subject"
              ? onceForRequest(subject, ask)
              : onceForRequestAbout("ptp-name", ask);

        const seen = await runWithAccessMemo(async () => {
          let inside: unknown;
          await ctx.db
            .transaction(async () => {
              await ctx.services.collections.updateEntry(
                NOTES,
                id,
                { title: "rolled back", _overwrite: true },
                { as: "system" }
              );
              inside = await once(title);
              throw new Error("the plugin gives up");
            })
            .catch(() => undefined);
          return { inside, after: await once(title) };
        });

        expect(seen).toEqual({ inside: "rolled back", after: "a note" });
      },
      60_000
    );

    // A second connection: SQLite's one is held by the plugin's transaction.
    it.skipIf(dialect === "sqlite")(
      "keeps a grant the transaction made from a check another caller makes meanwhile",
      async () => {
        const { t, ctx, updater, roles } = await boot(dialect);
        const { id, person } = await noteAndReader(t);
        let opened!: () => void;
        const isOpen = new Promise<void>(resolve => (opened = resolve));
        let release!: () => void;
        const gate = new Promise<void>(resolve => (release = resolve));

        const holding = ctx.db.transaction(async () => {
          await roles.assignRoleToUser(person, updater);
          expect(await mayUpdate(person, id)).toBe(true);
          opened();
          await gate;
        });
        await isOpen;
        // Outside the transaction, on another connection, while it is open.
        const meanwhile = await mayUpdate(person, id);
        release();
        await holding;

        expect(meanwhile).toBe(false);
      },
      60_000
    );

    // A second connection, as above. What a check inside an open transaction
    // sees of a revocation another connection committed is its isolation
    // level's answer: PostgreSQL's READ COMMITTED reads the latest commit;
    // MySQL's REPEATABLE READ answers from the snapshot the transaction's
    // first read took, so a revocation committed after it is not seen there.
    // The transaction is opened REPEATABLE READ on MySQL by name
    // (`nextTransactionRepeatableRead`), so the case keeps proving that no
    // snapshot answer is kept, whatever level Nextly's own MySQL transactions
    // take.
    it.skipIf(dialect === "sqlite")(
      "sees a revocation another connection committed as far as its isolation level lets it",
      async () => {
        const { t, ctx, updater, roles } = await boot(dialect);
        const { id, person } = await noteAndReader(t);
        await roles.assignRoleToUser(person, updater);
        let opened!: () => void;
        const isOpen = new Promise<void>(resolve => (opened = resolve));
        let release!: () => void;
        const gate = new Promise<void>(resolve => (release = resolve));

        const update = { action: "update", resource: NOTES };
        nextTransactionRepeatableRead(t, dialect);
        const checks = ctx.db.transaction(async () => {
          const first = await mayUpdate(person, id);
          opened();
          await gate;
          return {
            first,
            second: await mayUpdate(person, id),
            anyOf: await hasAnyPermission(person, [update]),
          };
        });
        await isOpen;
        await roles.unassignRoleFromUser(person, updater);
        release();
        const seen = await checks;

        expect(seen.first).toBe(true);
        expect(seen.second).toBe(dialect === "mysql");
        expect(seen.anyOf).toBe(dialect === "mysql");
        // Whatever the transaction saw, none of it was kept: once it ends the
        // revocation stands for every caller, MySQL's old snapshot included.
        expect(await mayUpdate(person, id)).toBe(false);
        expect(await hasAnyPermission(person, [update])).toBe(false);
      },
      60_000
    );
  }
);
