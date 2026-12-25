/**
 * Core-service work a plugin does inside its own `ctx.db.transaction`
 * completes on a pool of ONE connection, the usual serverless setting.
 *
 * The plugin's transaction holds the pool's only connection until its work
 * returns. A core service called inside it (an update, the write check a
 * plugin asks, a save held as a pending change) reads before it writes: the
 * entry, the registry, the entry's translations and field groups, the
 * version. Each read made through the pool would wait for the connection the
 * transaction holds, until the pool gives up, and fail the work. Inside a
 * plugin's transaction those reads run on the transaction's own connection
 * (`runReadsInTransaction`, as plain reads), so the work completes.
 *
 * PostgreSQL and MySQL are the evidence: a pool read there waits on the
 * pool. SQLite has one connection, so every case holds there whatever the
 * work reads on; its leg is the control that the fixture reaches each path.
 *
 * @module plugins/__tests__/plugin-transaction-reads-pool-of-one.integration.test
 */
import { afterEach, describe, expect, it } from "vitest";

import { userWhoMay } from "../../__tests__/fixtures/permission-holders";
import { documentRequests } from "../../domains/field-groups/__tests__/helpers/document-requests";
import { defineCollection, text } from "../../config";
import { NextlyError } from "../../errors/nextly-error";
import { DOCUMENT_VERSION_KEY } from "../../lib/system-columns";
import { ServiceContainer } from "../../services/index";
import { bumpEpoch, refreshEpoch } from "../../services/lib/rbac-epoch";
import { mayWriteEntry } from "../entry-write-access";
import { definePlugin, type PluginContext } from "../plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

const NOTES = "ptx_notes";
const HELD = "ptx_held";
const TRANSLATED = "ptx_translated";
const EDITOR = "ptx-editor";

/**
 * The pool size the run was started with, put back after each case: a case
 * that sets its own must not leave it for the next file in this worker.
 */
const CALLERS_POOL_MAX = process.env.DB_POOL_MAX;

let current: TestNextly | undefined;
afterEach(async () => {
  const instance = current;
  current = undefined;
  if (CALLERS_POOL_MAX === undefined) delete process.env.DB_POOL_MAX;
  else process.env.DB_POOL_MAX = CALLERS_POOL_MAX;
  if (!instance) return;
  // Bounded: work a failed case left waiting on the pool must not hold the
  // file, and a teardown that runs out the bound fails the case.
  await within(instance.destroy(), 15_000);
});

/**
 * `work`, or a rejection once `ms` pass: on a pool of one, a read that waits
 * for a second connection never settles, and the case fails rather than hangs.
 */
function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`did not settle within ${ms} ms`)),
      ms
    );
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** A site on a pool of one connection, and the plugin context it started. */
async function boot(
  dialect: TestDialect
): Promise<{ t: TestNextly; ctx: PluginContext }> {
  // One connection: the plugin's transaction holds it, so a read that asks
  // the pool from inside waits for ever. Read at boot.
  process.env.DB_POOL_MAX = "1";
  let ctx: PluginContext | undefined;
  current = await createTestNextly({
    dialect,
    localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
    plugins: [
      definePlugin({
        name: "@test/plugin-transaction-reads",
        version: "1.0.0",
        nextly: ">=0.0.0",
        init(captured) {
          ctx = captured;
        },
      }),
    ],
    collections: [
      defineCollection({
        slug: NOTES,
        access: { create: () => true, read: () => true, update: () => true },
        fields: [text({ name: "title" })],
      }),
      // Drafts beside a published copy: a published entry's save is held.
      defineCollection({
        slug: HELD,
        status: true,
        versions: { drafts: true },
        access: { create: () => true, read: () => true, update: () => true },
        fields: [text({ name: "title" })],
      }),
      // Translated, with drafts.
      defineCollection({
        slug: TRANSLATED,
        status: true,
        versions: { drafts: true },
        localized: true,
        access: { create: () => true, read: () => true, update: () => true },
        fields: [
          text({ name: "title", localized: true }),
          text({ name: "credit", localized: false }),
        ],
      }),
    ],
  });
  if (!ctx) throw new Error("the plugin never started");
  return { t: current, ctx };
}

interface RolesApi {
  permissions: {
    find(a: { limit: number }): Promise<{ items: { id: string }[] }>;
  };
  roles: {
    create(a: {
      data: Record<string, unknown>;
    }): Promise<{ item: { id: string } }>;
  };
}

/** A permission the install seeded, read outside any transaction. */
async function seededPermission(t: TestNextly): Promise<string> {
  const seeded = await (t.nextly as unknown as RolesApi).permissions.find({
    limit: 1,
  });
  const granted = seeded.items[0]?.id;
  if (granted === undefined) throw new Error("no permission seeded");
  return granted;
}

/** A role granting one seeded permission, made outside any transaction. */
async function roleGranting(t: TestNextly): Promise<string> {
  const made = await (t.nextly as unknown as RolesApi).roles.create({
    data: {
      name: "Made before",
      slug: "ptx-made-before",
      permissionIds: [await seededPermission(t)],
    },
  });
  return made.item.id;
}

/**
 * A role granting `granted`, created inside the plugin's transaction. Named,
 * so the expiry its grants write queues on a connection of its own is the
 * one accepted escape (`ACCEPTED_ESCAPES`): deliberate, and the known limit
 * the case that calls it pins.
 */
function roleWithGrantsCreatedInside(
  t: TestNextly,
  ctx: PluginContext,
  granted: string
): Promise<unknown> {
  return ctx.db.transaction(() =>
    (t.nextly as unknown as RolesApi).roles.create({
      data: {
        name: "Made inside",
        slug: "ptx-made-inside",
        permissionIds: [granted],
      },
    })
  );
}

/** An entry of `collection`, made outside any transaction. */
async function entryOf(
  t: TestNextly,
  collection: string,
  data: Record<string, unknown>
): Promise<string> {
  const made = (await t.nextly.create({
    collection,
    overrideAccess: true,
    data,
  } as never)) as unknown as { item: { id: string | number } };
  return String(made.item.id);
}

describe.each(getConfiguredTestDialects())(
  "core-service work inside a plugin's transaction (integration, %s)",
  dialect => {
    it("completes an update on a pool of one connection, and reads back what it wrote", async () => {
      const { t, ctx } = await boot(dialect);
      const id = await entryOf(t, NOTES, { title: "before" });

      const seen = await within(
        ctx.db.transaction(async () => {
          await ctx.services.collections.updateEntry(
            NOTES,
            id,
            { title: "after", _overwrite: true },
            { as: "system" }
          );
          return ctx.services.collections.findEntryById(NOTES, id, {
            as: "system",
          });
        }),
        20_000
      );

      expect((seen as { title?: unknown }).title).toBe("after");
    }, 60_000);

    it("answers a stale save as stale on a pool of one connection", async () => {
      const { t, ctx } = await boot(dialect);
      const id = await entryOf(t, NOTES, { title: "before" });

      // The note read, saved over, then saved again at the version first
      // read: refused as stale, the refusal built inside the transaction.
      const answered = await within(
        ctx.db.transaction(async () => {
          const read = (await ctx.services.collections.findEntryById(
            NOTES,
            id,
            { as: "system" }
          )) as Record<string, unknown>;
          await ctx.services.collections.updateEntry(
            NOTES,
            id,
            { title: "first", _overwrite: true },
            { as: "system" }
          );
          return ctx.services.collections
            .updateEntry(
              NOTES,
              id,
              {
                title: "second",
                [DOCUMENT_VERSION_KEY]: read[DOCUMENT_VERSION_KEY],
              },
              { as: "system" }
            )
            .then(
              () => "saved",
              (error: unknown) => (NextlyError.is(error) ? error.code : error)
            );
        }),
        20_000
      );

      expect(answered).toBe("STALE_VERSION");
    }, 60_000);

    it("completes the write check a plugin asks on a pool of one connection", async () => {
      const { t, ctx } = await boot(dialect);
      const id = await entryOf(t, NOTES, { title: "before" });
      await userWhoMay(t, EDITOR, "update", [NOTES]);

      const may = await within(
        ctx.db.transaction(() =>
          mayWriteEntry(
            { user: { id: EDITOR } },
            { collection: NOTES, id, fields: ["title"], data: { title: "x" } }
          )
        ),
        20_000
      );

      expect(may).toBe(true);
    }, 60_000);

    it("records a permission change's epoch bump on a pool of one connection", async () => {
      const { ctx } = await boot(dialect);
      const before = await within(refreshEpoch({ force: true }), 20_000);

      // The bump made once the transaction commits.
      await within(
        ctx.db.transaction(() => bumpEpoch()),
        20_000
      );

      expect(await within(refreshEpoch({ force: true }), 20_000)).not.toBe(
        before
      );
    }, 60_000);

    it("completes a role assignment made inside a plugin's transaction on a pool of one connection", async () => {
      const { t, ctx } = await boot(dialect);
      const role = await roleGranting(t);
      const person = await userWhoMay(t, "ptx-reader", "read", [NOTES]);
      const roles = new ServiceContainer(t.adapter).userRoles;

      // The assignment invalidates every cached permission answer: on the
      // pool once the transaction commits, never inside it.
      const assigned = await within(
        ctx.db.transaction(() => roles.assignRoleToUser(person, role)),
        20_000
      );

      expect(assigned.success).toBe(true);
      expect(await roles.listUserRoles(person)).toContain(role);
    }, 60_000);

    // A known limit: a grants write queues its content expiry on a connection
    // of its own, committed ahead of the write, so the expiry is owed in the
    // database before the change can commit. Inside a plugin's transaction on
    // a pool of one, that connection is the one the transaction holds: the
    // queueing waits until the pool gives up, and the role is not made. The
    // change fails whole, as unavailable. SQLite has one connection, which
    // the queueing shares, so the role is made there.
    it("refuses a role created with grants inside a plugin's transaction on a pool of one connection as unavailable", async () => {
      const { t, ctx } = await boot(dialect);
      const granted = await seededPermission(t);

      const outcome = await within(
        roleWithGrantsCreatedInside(t, ctx, granted).then(
          () => "made",
          (error: unknown) => (NextlyError.is(error) ? error.code : error)
        ),
        40_000
      );

      expect(outcome).toBe(
        dialect === "sqlite" ? "made" : "SERVICE_UNAVAILABLE"
      );
    }, 60_000);

    it("completes an API key check a plugin asks on a pool of one connection", async () => {
      const { t, ctx } = await boot(dialect);
      const person = await userWhoMay(t, "ptx-key-holder", "read", [NOTES]);
      const keys = t.getService("apiKeyService") as unknown as {
        createApiKey(
          user: string,
          input: Record<string, unknown>
        ): Promise<{ key: string }>;
      };
      const { key } = await keys.createApiKey(person, {
        name: "the holder's key",
        tokenType: "full-access",
        expiresIn: "unlimited",
      });
      const access = (
        t.nextly as unknown as {
          access: {
            checkApiKey(a: { rawKey: string }): Promise<{ valid: boolean }>;
          };
        }
      ).access;

      // The check reads the key and its account's standing; a check that
      // could not read answers invalid.
      const checked = await within(
        ctx.db.transaction(() => access.checkApiKey({ rawKey: key })),
        20_000
      );

      expect(checked.valid).toBe(true);
    }, 60_000);

    it("completes a save held as a published entry's draft on a pool of one connection", async () => {
      const { t, ctx } = await boot(dialect);
      const id = await entryOf(t, HELD, {
        title: "live",
        status: "published",
      });

      await within(
        ctx.db.transaction(() =>
          ctx.services.collections.updateEntry(
            HELD,
            id,
            { title: "pending", _overwrite: true },
            { as: "system" }
          )
        ),
        20_000
      );

      const live = (await t.nextly.findByID({
        collection: HELD,
        id,
        overrideAccess: true,
      } as never)) as unknown as Record<string, unknown>;
      expect(live["title"]).toBe("live");
    }, 60_000);

    // The held-save case of `a-shared-value-waits-for-its-publish`, inside a
    // plugin's transaction on a pool of one, with three languages. The save
    // of a shared value while some languages are live is held, and the hold
    // reads the entry, its languages' statuses and its working draft before
    // it writes. The pool's one connection is the one the transaction holds,
    // so the save completes only if every one of those reads runs on the
    // transaction: one through the pool would wait for it, and the run's
    // escape check fails a case whose flow reached the pool meanwhile. The
    // bound is short, so a read that waits fails the case quickly.
    it.each(["the plugin's services", "a save on a held transaction"] as const)(
      "holds a shared value saved through %s inside a plugin's transaction on a pool of one connection until every language publishes",
      async way => {
        const { t, ctx } = await boot(dialect);
        const by = await documentRequests(t);
        // Live in English, French and German, its shared credit "live".
        const created = await by.ok(
          by.send(
            "POST",
            `collections/${TRANSLATED}/entries?locale=en&fallback-locale=none`,
            { title: "one", status: "published" }
          )
        );
        const id = String(created.id);
        const path = `collections/${TRANSLATED}/entries/${id}`;
        await by.ok(
          by.save(path, "en", {
            title: "one",
            credit: "live",
            status: "published",
          })
        );
        for (const [locale, title] of [
          ["fr", "un"],
          ["de", "eins"],
        ] as const) {
          await by.ok(by.save(path, locale, { title, status: "draft" }));
          await by.ok(by.publish(path, { locales: [locale] }));
        }
        // English taken down: French and German stay live.
        await by.ok(
          by.send("POST", `${path}/unpublish`, {
            locales: ["en"],
            _overwrite: true,
          })
        );

        const service = t.getService("collectionService") as unknown as {
          withTransaction<T>(work: (tx: unknown) => Promise<T>): Promise<T>;
          updateEntryInTransaction(
            tx: unknown,
            collection: string,
            id: string,
            data: Record<string, unknown>,
            context: Record<string, unknown>
          ): Promise<unknown>;
        };
        await within(
          ctx.db.transaction(() =>
            way === "the plugin's services"
              ? ctx.services.collections.updateEntry(
                  TRANSLATED,
                  id,
                  { credit: "held", _overwrite: true },
                  { as: "system" }
                )
              : service.withTransaction(tx =>
                  service.updateEntryInTransaction(
                    tx,
                    TRANSLATED,
                    id,
                    { credit: "held", _overwrite: true },
                    { overrideAccess: true }
                  )
                )
          ),
          10_000
        );

        // Held: neither live language shows it.
        expect((await by.read(path, "fr")).credit).toBe("live");
        expect((await by.read(path, "de")).credit).toBe("live");
        // A publish of every language takes it live in each.
        await by.ok(by.publish(path, { locales: "all" }));
        for (const locale of ["en", "fr", "de"]) {
          expect((await by.read(path, locale)).credit).toBe("held");
        }
      },
      60_000
    );

    it("completes a save in each draft layout on a pool of one connection", async () => {
      const { t, ctx } = await boot(dialect);
      const id = await entryOf(t, TRANSLATED, {
        title: "english",
        credit: "credit",
        status: "published",
      });

      // The save completes. Any refusal fails the case, a pool that gave up
      // waiting (SERVICE_UNAVAILABLE) among them.
      const answered = await within(
        ctx.db
          .transaction(() =>
            ctx.services.collections.updateEntry(
              TRANSLATED,
              id,
              { title: "français", credit: "crédit", _overwrite: true },
              { as: "system", locale: "fr" }
            )
          )
          .then(
            () => "saved",
            (error: unknown) => (NextlyError.is(error) ? error.code : error)
          ),
        20_000
      );

      expect(answered).toBe("saved");
      // What it stored: the French title, as the entry's French draft.
      const french = (await t.nextly.findByID({
        collection: TRANSLATED,
        id,
        overrideAccess: true,
        draft: true,
        locale: "fr",
      } as never)) as unknown as Record<string, unknown>;
      expect(french["title"]).toBe("français");
    }, 60_000);
  }
);
