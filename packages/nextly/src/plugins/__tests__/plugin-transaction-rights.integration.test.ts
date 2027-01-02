/**
 * A change to rights made through a core service inside a plugin's own
 * transaction holds on every instance once that transaction has committed.
 *
 * Each instance keeps what it read about a user, filed under the role version
 * the instances share. Until the plugin's transaction commits, every other
 * connection answers with the rights as they stood, and may keep that answer;
 * once it has committed, no instance serves it, the one that made the change
 * included. A transaction that rolls back leaves the rights as they were.
 *
 * The second instance is a copy of the permission modules holding a role
 * version and kept answers of its own, on the same database: what another
 * server process holds, in this one. Each step waits for the one before it, by
 * a promise and never by time, and the second instance is told to read the
 * role version again rather than left to its interval.
 *
 * PostgreSQL and MySQL are the evidence: there a check made beside the
 * plugin's transaction runs on another connection. SQLite has one connection,
 * which already sees what the open transaction wrote, so its leg is the
 * control that the fixture reaches each change.
 *
 * @module plugins/__tests__/plugin-transaction-rights.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import type {
  SupportedDialect,
  TransactionContext,
} from "@nextlyhq/adapter-drizzle/types";
import { eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { testLogger } from "../../__tests__/fixtures/db";
import { userWhoMay } from "../../__tests__/fixtures/permission-holders";
import { defineCollection, text } from "../../config";
import { container } from "../../di/container";
import { ApiKeyService } from "../../domains/auth/services/api-key-service";
import type {
  CacheRevalidator,
  RevalidationIntent,
} from "../../revalidation/types";
import { RBAC_EPOCH_ROW_ID, rbacEpochTables } from "../../schemas/rbac-epoch";
import { ServiceContainer } from "../../services/index";
import { hasPermission } from "../../services/lib/permissions";
import {
  EPOCH_TTL_MS,
  refreshEpoch,
  resetEpochForTests,
} from "../../services/lib/rbac-epoch";
import { definePlugin, type PluginContext } from "../plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

const NOTES = "ptr_notes";

/** The slug the queued content expiry carries, as stored. */
const GRANTS_EXPIRY_JOB = "nextly:grants-content-expiry";

/** A site whose person may update notes through an inherited role. */
interface Site {
  t: TestNextly;
  ctx: PluginContext;
  services: ServiceContainer;
  /** Holds `outer`, and a role of their own that lets them read notes. */
  person: string;
  /** The role the person holds, which grants the update only through `inner`. */
  outer: string;
  /** The role that grants updating notes. */
  inner: string;
  /** The permission to update notes. */
  permission: string;
  /** What an instance files the grants of an API key holding `inner` under. */
  key: string;
}

/** What one instance answers about the site's person. */
interface Instance {
  mayUpdate(): Promise<boolean>;
  mayRead(): Promise<boolean>;
  /** Whether an API key holding the role that grants the update may update. */
  keyMayUpdate(): Promise<boolean>;
  /** Read the shared role version now, as the interval running out would. */
  readVersion(): Promise<unknown>;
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
}

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<Site> {
  // The role version is held for the process and the database is made afresh
  // for each test, so the two start again together.
  resetEpochForTests();
  let ctx: PluginContext | undefined;
  const t = (current = await createTestNextly({
    dialect,
    plugins: [
      definePlugin({
        name: "@test/plugin-transaction-rights",
        version: "1.0.0",
        nextly: ">=0.0.0",
        init(captured) {
          ctx = captured;
        },
      }),
    ],
    collections: [
      defineCollection({ slug: NOTES, fields: [text({ name: "title" })] }),
    ],
  }));
  if (!ctx) throw new Error("the plugin never started");
  const services = new ServiceContainer(t.adapter);
  const api = t.nextly as unknown as PermissionsApi;
  const permissionTo = async (action: string): Promise<string> => {
    const slug = `${action}-${NOTES}`;
    const { items } = await api.permissions.find({ limit: 1000 });
    return (
      items.find(each => each.slug === slug)?.id ??
      (
        await api.permissions.create({
          data: { action, resource: NOTES, name: slug, slug },
        })
      ).item.id
    );
  };
  const permission = await permissionTo("update");
  const inner = await services.roles.createRole({
    name: "Updates notes",
    slug: "ptr-inner",
    permissionIds: [permission],
  });
  const outer = await services.roles.createRole({
    name: "Hands on what it inherits",
    slug: "ptr-outer",
    // A role with one role below it needs a permission of its own; this one
    // the person holds by another role too, so no case turns on it.
    permissionIds: [await permissionTo("read")],
    childRoleIds: [inner.id],
  });
  // An id of its own per test: what an instance keeps is filed by user.
  const person = `ptr-${randomUUID().slice(0, 8)}`;
  await userWhoMay(t, person, "read", [NOTES]);
  await services.userRoles.assignRoleToUser(person, outer.id);
  return {
    t,
    ctx,
    services,
    person,
    outer: outer.id,
    inner: inner.id,
    permission,
    key: `ptr-key-${randomUUID()}`,
  };
}

/** Whether the site's API key may update notes, as `keys` answers it. */
async function keyMayUpdate(
  { inner, person, key }: Site,
  keys: Pick<ApiKeyService, "resolveApiKeyPermissions">
): Promise<boolean> {
  const held = await keys.resolveApiKeyPermissions(
    "role-based",
    inner,
    person,
    key
  );
  return held.includes(`update-${NOTES}`);
}

/** The instance the change is made through. */
function thisInstance(site: Site): Instance {
  const { person } = site;
  const keys = new ApiKeyService(site.t.adapter, testLogger);
  return {
    keyMayUpdate: () => keyMayUpdate(site, keys),
    mayUpdate: () => hasPermission(person, "update", NOTES),
    mayRead: () => hasPermission(person, "read", NOTES),
    readVersion: () => refreshEpoch({ force: true }),
  };
}

/** The modules a second instance answers with. */
interface SecondCopy {
  permissions: typeof import("../../services/lib/permissions");
  epoch: typeof import("../../services/lib/rbac-epoch");
  keys: typeof import("../../domains/auth/services/api-key-service");
  env: typeof import("../../shared/lib/env");
}

/**
 * The permission modules loaded again. The role version the copies in one
 * process share is put aside while they load, so this copy makes one of its
 * own, as another process does.
 */
async function loadSecondCopy(): Promise<SecondCopy> {
  const shared = globalThis as unknown as { __nextly_rbacEpoch?: unknown };
  const own = shared.__nextly_rbacEpoch;
  delete shared.__nextly_rbacEpoch;
  try {
    vi.resetModules();
    const permissions = await import("../../services/lib/permissions");
    const epoch = await import("../../services/lib/rbac-epoch");
    const keys = await import("../../domains/auth/services/api-key-service");
    const env = await import("../../shared/lib/env");
    if (shared.__nextly_rbacEpoch === undefined) {
      throw new Error("the second copy made no role version of its own");
    }
    return { permissions, epoch, keys, env };
  } finally {
    shared.__nextly_rbacEpoch = own;
  }
}

let second: SecondCopy;
beforeAll(async () => {
  second = await loadSecondCopy();
}, 60_000);

/** A second instance on the same database, which has read nothing yet. */
function anotherInstance(site: Site): Instance {
  const { person } = site;
  const { permissions, epoch, env } = second;
  const keys = new second.keys.ApiKeyService(site.t.adapter, testLogger);
  // Its own settings too: the copy read them for the dialect before, whose
  // tables would then answer for this one. A process has one dialect.
  env._resetEnvCache();
  epoch.resetEpochForTests();
  permissions.clearInMemoryPermissionTiersForTests();
  return {
    keyMayUpdate: () => keyMayUpdate(site, keys),
    mayUpdate: () => permissions.hasPermission(person, "update", NOTES),
    mayRead: () => permissions.hasPermission(person, "read", NOTES),
    readVersion: () => epoch.refreshEpoch({ force: true }),
  };
}

/** Something that happens once, and can be waited for. */
function event(): { happened: Promise<void>; happen: () => void } {
  let happen!: () => void;
  const happened = new Promise<void>(resolve => (happen = resolve));
  return { happened, happen };
}

/** How a plugin opens a transaction of its own. */
type Open = (site: Site, work: () => Promise<void>) => Promise<unknown>;

const typed: Open = ({ ctx }, work) => ctx.db.transaction(work);
const raw: Open = ({ ctx }, work) => ctx.db.raw.transaction(work);

/**
 * How a plugin's transaction ends: it commits, its work throws once the change
 * is made, or its work is done and the database refuses the commit.
 */
type Ending = "commits" | "throws" | "refused";

/**
 * Runs `work` in a plugin's transaction and holds that open while `beside`
 * runs outside it, then ends it, and checks that it ended as `ending` says.
 */
async function besideTransaction(
  site: Site,
  work: () => Promise<unknown>,
  beside: () => Promise<void>,
  { ending = "commits", open = typed }: { ending?: Ending; open?: Open } = {}
): Promise<void> {
  const worked = event();
  const looked = event();
  let workDone = false;
  const givesUp = new Error("the plugin gives up");
  const transaction = open(site, async () => {
    await work();
    worked.happen();
    await looked.happened;
    if (ending === "throws") throw givesUp;
    workDone = true;
  });
  const ended = transaction.then(
    () => "committed",
    (error: unknown) => error
  );
  try {
    // Work that fails never gets that far: its error ends the wait.
    await Promise.race([worked.happened, transaction]);
    await beside();
  } finally {
    // Ended before the case goes on, or its database is dropped.
    looked.happen();
    await ended;
  }
  const outcome = await ended;
  if (ending === "refused") {
    // The work finished, so what failed after it is the commit.
    expect(workDone).toBe(true);
    expect(outcome).toBeInstanceOf(Error);
    return;
  }
  expect(outcome).toBe(ending === "throws" ? givesUp : "committed");
}

/**
 * What makes the database refuse a transaction's commit: `inside` runs in the
 * transaction, `beside` on another connection while it is open.
 *
 * PostgreSQL and SQLite check a deferred reference as the transaction commits,
 * and this one names no row. MySQL defers no check, so there the server ends
 * the transaction's session before its commit reaches it.
 */
async function commitRefusal(
  { t: { adapter } }: Site,
  dialect: TestDialect
): Promise<{
  inside: () => Promise<unknown>;
  beside: () => Promise<unknown>;
}> {
  if (dialect === "mysql") {
    let session = 0;
    return {
      inside: async () => {
        const [row] = await adapter.transaction((tx: TransactionContext) =>
          tx.execute<{ id: number }>("SELECT CONNECTION_ID() AS id")
        );
        session = Number(row?.id);
        expect(session).toBeGreaterThan(0);
      },
      beside: () => adapter.executeQuery(`KILL ${String(session)}`),
    };
  }
  await adapter.executeQuery(
    "CREATE TABLE ptr_pairs (id INTEGER PRIMARY KEY, pair INTEGER " +
      "REFERENCES ptr_pairs (id) DEFERRABLE INITIALLY DEFERRED)"
  );
  return {
    inside: () =>
      adapter.transaction((tx: TransactionContext) =>
        tx.execute("INSERT INTO ptr_pairs (id, pair) VALUES (1, 2)")
      ),
    beside: async () => undefined,
  };
}

/** The shared role version's number, as stored. */
async function storedRevision({ t }: Site): Promise<number> {
  const table = rbacEpochTables(
    t.adapter.getCapabilities().dialect as SupportedDialect
  ).nextlyRbacEpoch;
  const db = t.adapter.getDrizzle() as unknown as {
    select(projection: Record<string, unknown>): {
      from(from: unknown): {
        where(condition: unknown): Promise<Array<{ revision: unknown }>>;
      };
    };
  };
  const [row] = await db
    .select({ revision: table.revision })
    .from(table)
    .where(eq(table.id, RBAC_EPOCH_ROW_ID));
  return Number(row?.revision ?? 0);
}

/** The change the cases that need only one make. */
const takeUpdateAway = ({ services, inner }: Site): Promise<unknown> =>
  services.rolePermissions.setRolePermissions(inner, []);

/** The ways a core service changes what the person's roles grant them. */
const CHANGES: ReadonlyArray<[string, (site: Site) => Promise<unknown>]> = [
  ["a role's permissions are replaced", takeUpdateAway],
  [
    "a permission is taken off a role",
    ({ services, inner }) =>
      services.rolePermissions.removePermissionFromRole(inner, {
        action: "update",
        resource: NOTES,
      }),
  ],
  [
    "a role is edited",
    ({ services, inner }) =>
      services.roles.updateRole(inner, { permissionIds: [] }),
  ],
  [
    "a role is deleted",
    ({ services, inner }) => services.roles.deleteRole(inner),
  ],
  [
    "an inherited role is taken off",
    ({ services, inner, outer }) =>
      services.roleInheritance.removeRoleInheritance(inner, outer),
  ],
  [
    "a permission becomes another one",
    ({ services, permission }) =>
      services.permissions.updatePermission(permission, { action: "archive" }),
  ],
];

/**
 * The suite's watch over statements made beside an open transaction is off
 * here: these cases ask what another connection answers while one is open.
 */
const WATCH = Symbol.for("nextly.transactionEscapeObserver");
const watched = globalThis as unknown as Record<symbol, unknown>;
let watching: unknown;
beforeAll(() => {
  watching = watched[WATCH];
  watched[WATCH] = undefined;
});
afterAll(() => {
  watched[WATCH] = watching;
});

describe.each(getConfiguredTestDialects())(
  "rights changed inside a plugin's transaction (%s)",
  dialect => {
    // What a check made beside the open transaction answers: another
    // connection sees the rights as they stood, SQLite's one the change.
    const stillMay = dialect !== "sqlite";

    /** Every case starts from two instances that keep the right. */
    async function twoInstances(): Promise<{
      site: Site;
      here: Instance;
      there: Instance;
      mayUpdate(): Promise<{ here: boolean; there: boolean }>;
    }> {
      const site = await boot(dialect);
      const here = thisInstance(site);
      const there = anotherInstance(site);
      const mayUpdate = async () => ({
        here: await here.mayUpdate(),
        there: await there.mayUpdate(),
      });
      expect(await mayUpdate()).toEqual({ here: true, there: true });
      return { site, here, there, mayUpdate };
    }

    it.each(CHANGES)(
      "holds on every instance once it commits, when %s",
      async (_name, change) => {
        const { site, here, there, mayUpdate } = await twoInstances();

        await besideTransaction(
          site,
          () => change(site),
          async () => {
            await there.readVersion();
            expect(await mayUpdate()).toEqual({
              here: stillMay,
              there: stillMay,
            });
          }
        );
        await there.readVersion();

        expect(await mayUpdate()).toEqual({ here: false, there: false });
        // The right they keep is still answered, so the refusal above is the
        // change's and not a check that failed.
        expect(await here.mayRead()).toBe(true);
        expect(await there.mayRead()).toBe(true);
      },
      60_000
    );

    // A user's own roles leave what is kept alone until the commit, so until
    // then every instance answers from what it kept, on SQLite too.
    it("holds on every instance once it commits, when a role is taken from its holder", async () => {
      const { site, there, mayUpdate } = await twoInstances();

      await besideTransaction(
        site,
        () =>
          site.services.userRoles.unassignRoleFromUser(site.person, site.outer),
        async () => {
          await there.readVersion();
          expect(await mayUpdate()).toEqual({ here: true, there: true });
        }
      );
      await there.readVersion();

      expect(await mayUpdate()).toEqual({ here: false, there: false });
    }, 60_000);

    it("holds on every instance once ctx.db.raw.transaction commits", async () => {
      const { site, there, mayUpdate } = await twoInstances();

      await besideTransaction(
        site,
        () => takeUpdateAway(site),
        async () => {
          await there.readVersion();
          expect(await mayUpdate()).toEqual({
            here: stillMay,
            there: stillMay,
          });
        },
        { open: raw }
      );
      await there.readVersion();

      expect(await mayUpdate()).toEqual({ here: false, there: false });
    }, 60_000);

    it("holds for an API key once it commits", async () => {
      const site = await boot(dialect);
      const keys = new ApiKeyService(site.t.adapter, testLogger);
      const keyId = `ptr-key-${randomUUID()}`;
      const held = () =>
        keys.resolveApiKeyPermissions(
          "role-based",
          site.inner,
          site.person,
          keyId
        );
      expect(await held()).toEqual([`update-${NOTES}`]);

      await besideTransaction(
        site,
        () => takeUpdateAway(site),
        async () => {
          expect(await held()).toEqual(stillMay ? [`update-${NOTES}`] : []);
        }
      );

      expect(await held()).toEqual([]);
    }, 60_000);

    it.each([
      ["its work throws", "throws"],
      ["the database refuses its commit", "refused"],
    ] as const)(
      "leaves the rights and the role version as they were when %s",
      async (_name, ending) => {
        const { site, here, there, mayUpdate } = await twoInstances();
        const keysMayUpdate = async () => ({
          here: await here.keyMayUpdate(),
          there: await there.keyMayUpdate(),
        });
        expect(await keysMayUpdate()).toEqual({ here: true, there: true });
        const refusal =
          ending === "refused" ? await commitRefusal(site, dialect) : undefined;
        const before = await storedRevision(site);
        let whileOpen = Number.NaN;

        await besideTransaction(
          site,
          async () => {
            await takeUpdateAway(site);
            await refusal?.inside();
          },
          async () => {
            await there.readVersion();
            const asTheyStand = { here: stillMay, there: stillMay };
            expect(await mayUpdate()).toEqual(asTheyStand);
            expect(await keysMayUpdate()).toEqual(asTheyStand);
            whileOpen = await storedRevision(site);
            expect(whileOpen).toBe(before + 1);
            await refusal?.beside();
          },
          { ending }
        );

        // The one move made with the change, which stands on its own
        // connection and goes back with the transaction on SQLite's one.
        expect(await storedRevision(site)).toBe(stillMay ? whileOpen : before);
        await here.readVersion();
        await there.readVersion();
        expect(await mayUpdate()).toEqual({ here: true, there: true });
        expect(await keysMayUpdate()).toEqual({ here: true, there: true });
      },
      60_000
    );

    it("holds from an instance's next read of the role version where it kept its answers, a person's and a key's", async () => {
      const { site, there } = await twoInstances();
      const answers = async () => ({
        person: await there.mayUpdate(),
        key: await there.keyMayUpdate(),
      });
      const asTheyStand = { person: stillMay, key: stillMay };
      // Held still, so the interval passes only where the case says so.
      let now = Date.now();
      const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        await besideTransaction(
          site,
          () => takeUpdateAway(site),
          async () => {
            await there.readVersion();
            expect(await answers()).toEqual(asTheyStand);
          }
        );
        // The version it read last holds for the interval between two reads.
        expect(await answers()).toEqual(asTheyStand);

        now += EPOCH_TTL_MS;

        expect(await answers()).toEqual({ person: false, key: false });
      } finally {
        clock.mockRestore();
      }
    }, 60_000);

    it("moves the role version once for all a transaction changed, as it commits", async () => {
      const { site, there, mayUpdate } = await twoInstances();
      let whileOpen = Number.NaN;

      await besideTransaction(
        site,
        async () => {
          await site.services.permissions.updatePermission(site.permission, {
            name: "Update every note",
          });
          await takeUpdateAway(site);
        },
        async () => {
          whileOpen = await storedRevision(site);
        }
      );

      expect(await storedRevision(site)).toBe(whileOpen + 1);
      await there.readVersion();
      expect(await mayUpdate()).toEqual({ here: false, there: false });
    }, 60_000);

    it("moves nothing for a transaction that changes no rights", async () => {
      const { site, mayUpdate } = await twoInstances();
      const before = await storedRevision(site);

      await besideTransaction(
        site,
        // A statement of the plugin's own, on the transaction.
        () =>
          site.t.adapter.transaction((tx: TransactionContext) =>
            tx.select("roles", { columns: ["id"] })
          ),
        async () => undefined
      );

      expect(await storedRevision(site)).toBe(before);
      expect(await mayUpdate()).toEqual({ here: true, there: true });
    }, 60_000);

    it("holds at once for a change made outside a transaction, and moves the role version once", async () => {
      const { site, there, mayUpdate } = await twoInstances();
      const before = await storedRevision(site);

      await takeUpdateAway(site);

      expect(await storedRevision(site)).toBe(before + 1);
      await there.readVersion();
      expect(await mayUpdate()).toEqual({ here: false, there: false });
    }, 60_000);

    // MySQL joins a transaction made inside another flat, so a part of one
    // cannot be undone alone there.
    describe.skipIf(dialect === "mysql")("with a part rolled back", () => {
      /** A part of the open transaction that takes the update away, undone. */
      async function undonePart(site: Site): Promise<void> {
        let taken = false;
        await site.t.adapter
          .transaction(async () => {
            await takeUpdateAway(site);
            taken = true;
            throw new Error("only this part");
          })
          .catch(() => undefined);
        expect(taken).toBe(true);
      }

      it("holds for the change the rest of the transaction kept", async () => {
        const { site, there, mayUpdate } = await twoInstances();

        await besideTransaction(
          site,
          async () => {
            await undonePart(site);
            await takeUpdateAway(site);
          },
          async () => {
            await there.readVersion();
            expect(await mayUpdate()).toEqual({
              here: stillMay,
              there: stillMay,
            });
          }
        );
        await there.readVersion();

        expect(await mayUpdate()).toEqual({ here: false, there: false });
      }, 60_000);

      it("moves nothing at the commit when no change was kept", async () => {
        const { site, here, there, mayUpdate } = await twoInstances();
        let whileOpen = Number.NaN;

        await besideTransaction(
          site,
          () => undonePart(site),
          async () => {
            whileOpen = await storedRevision(site);
          }
        );

        expect(await storedRevision(site)).toBe(whileOpen);
        await here.readVersion();
        await there.readVersion();
        expect(await mayUpdate()).toEqual({ here: true, there: true });
      }, 60_000);
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "cached content and rights changed inside a plugin's transaction (%s)",
  dialect => {
    let flushed: RevalidationIntent[];
    const tags = () => flushed.flatMap(intent => intent.tags);

    beforeEach(() => {
      flushed = [];
      // Registered first, so the harness keeps it rather than its default.
      container.registerSingleton<CacheRevalidator>("cacheRevalidator", () => ({
        flush: (intents: RevalidationIntent[]) => {
          flushed.push(...intents);
        },
      }));
    });

    /** The expiries still queued, read on the transaction the caller is in. */
    const queuedIn = (tx: TransactionContext) =>
      tx.select<{ id: string }>("nextly_jobs", {
        columns: ["id"],
        where: {
          and: [
            { column: "slug", op: "=", value: GRANTS_EXPIRY_JOB },
            { column: "state", op: "=", value: "pending" },
          ],
        },
        // The rows as they are now, whatever snapshot the transaction took.
        forUpdate: true,
      });

    it("expires the cached reads as it commits", async () => {
      const site = await boot(dialect);

      await besideTransaction(
        site,
        () => takeUpdateAway(site),
        async () => {
          flushed.length = 0;
        }
      );

      expect(flushed).toHaveLength(1);
      expect(tags()).toContain(`nextly:${NOTES}`);
    }, 60_000);

    it("keeps the expiry queued until it commits, and withdraws it once made", async () => {
      const site = await boot(dialect);
      let queued = Number.NaN;

      await besideTransaction(
        site,
        async () => {
          await takeUpdateAway(site);
          queued = (await site.t.adapter.transaction(queuedIn)).length;
        },
        async () => undefined
      );

      expect(queued).toBe(1);
      expect(await site.t.adapter.transaction(queuedIn)).toEqual([]);
    }, 60_000);

    it("expires nothing more when it rolls back", async () => {
      const site = await boot(dialect);

      await besideTransaction(
        site,
        () => takeUpdateAway(site),
        async () => {
          flushed.length = 0;
        },
        { ending: "throws" }
      );

      expect(flushed).toEqual([]);
    }, 60_000);
  }
);
