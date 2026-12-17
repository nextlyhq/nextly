/**
 * A plugin's own Inbox kinds on a real site: a fixture plugin declares a
 * For-you kind and an alert, starts, and records and fixes them through its
 * server context.
 *
 * What these show, each against the database: a plugin records only its own
 * kinds; a For-you item reaches only the named people who hold its audience,
 * never the person whose act it reports; an alert reaches everyone who holds
 * it; its items follow the Inbox's rules as core's do (read state, the
 * person's settings, replacing, collapsing, retention); its email waits an
 * hour and goes only while unread; it is fixed by the plugin; and the
 * person's settings list it under the plugin's name. Plus the one guard no
 * unit test can hold: every kind core registers is in a namespace no plugin
 * may use.
 */
import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, text } from "../../../config";
import { container } from "../../../di/container";
import { seedPermissionsAndRolePresets } from "../../../init/seed-permissions";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import { isSuperAdmin } from "../../../services/lib/permissions";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import { RELEASE_STOPPED_NOTICE } from "../../releases/release-stopped-notice";
import {
  CORE_NOTICE_NAMESPACES,
  noticeKindPlugin,
  noticeNamespaceOf,
  registeredNoticeKinds,
} from "../notice-kinds";
import type { NoticesService } from "../notices-service";
import { NOTICE_EMAIL_UNREAD_DELAY_MS } from "../notice-email";
import {
  createPluginNoticeEmailJob,
  PLUGIN_NOTICE_EMAIL_JOB,
} from "../plugin-notice-email";
import { deleteExpiredNotices } from "../notices-service";

import {
  BILLING_PLUGIN,
  billingPlugin,
  INVOICE_PAID,
  INVOICE_SETTLED,
  invoiceLinks,
  ORDER_SHIPPED,
  PAYMENTS_FAILING,
  shopPlugin,
} from "./fixtures/billing-plugin";

let current: TestNextly | undefined;

/** A collection of the site's, whose writes run a plugin's hooks. */
const invoices = defineCollection({
  slug: "pnk_invoices",
  fields: [text({ name: "number" })],
});

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

function notices(): NoticesService {
  return container.get<NoticesService>("noticesService");
}

function directOf(t: TestNextly) {
  return t.nextly as unknown as {
    roles: {
      create: (args: {
        data: Record<string, unknown>;
      }) => Promise<{ item: { id: string } }>;
    };
    users: {
      update: (args: {
        id: string;
        data: Record<string, unknown>;
      }) => Promise<unknown>;
    };
  };
}

/**
 * The site's people: its super admin (the first account), a person granted
 * the kinds' audience (`update-settings`), and an editor without it.
 */
async function people(t: TestNextly) {
  const admin = await seedLiveAuthor(t);
  const keeper = await seedLiveAuthor(t);
  const editor = await seedLiveAuthor(t);
  await seedPermissionsAndRolePresets();
  const [update] = await t.adapter.select<{ id: unknown }>("permissions", {
    columns: ["id"],
    where: { and: [{ column: "slug", op: "=", value: "update-settings" }] },
  });
  // Positive control: the audience exists, so an editor left out is the
  // audience's doing, not a fixture missing its permission.
  expect(update).toBeDefined();
  const role = await directOf(t).roles.create({
    data: {
      name: "Settings keeper",
      slug: "settings-keeper",
      permissionIds: [String(update?.id)],
    },
  });
  await directOf(t).users.update({
    id: keeper,
    data: { roles: [role.item.id] },
  });
  expect(await isSuperAdmin(admin)).toBe(true);
  expect(await isSuperAdmin(keeper)).toBe(false);
  expect(await isSuperAdmin(editor)).toBe(false);
  return { admin, keeper, editor };
}

/** Each stored item of a kind: whom it is for, and its state. */
async function stored(t: TestNextly, kind: string) {
  const rows = await t.adapter.select<Record<string, unknown>>(NOTICES_TABLE, {
    columns: ["id", "userId", "subjectId", "readAt", "resolvedAt"],
    where: { and: [{ column: "kind", op: "=", value: kind }] },
  });
  return rows.map(row => ({
    id: String(row.id),
    userId: String(row.userId),
    subjectId: String(row.subjectId),
    read: row.readAt !== null && row.readAt !== undefined,
    open: row.resolvedAt === null || row.resolvedAt === undefined,
  }));
}

/** Whom a kind's items are for, sorted. */
async function recipients(t: TestNextly, kind: string): Promise<string[]> {
  return (await stored(t, kind)).map(row => row.userId).sort();
}

const PAID = (number: string, customer = "Ana's Bakery") => ({
  subjectId: `inv-${number}`,
  occurrence: "paid",
  data: { number, customer },
});

describe.each(getConfiguredTestDialects())(
  "a plugin's own Inbox kinds (%s)",
  dialect => {
    async function site() {
      const billing = billingPlugin();
      current = await createTestNextly({
        dialect,
        collections: [invoices],
        plugins: [billing.plugin, shopPlugin()],
      });
      const who = await people(current);
      const ctx = billing.context().notices;
      expect(ctx).toBeDefined();
      return {
        t: current,
        who,
        ctx: ctx!,
        db: billing.context().db,
        events: billing.context().events,
        hooks: billing.context().hooks,
        settled: billing.settled,
      };
    }

    it("makes the plugin's kinds known as the plugin's, and every core kind sits in a namespace no plugin may use", async () => {
      await site();
      expect(noticeKindPlugin(INVOICE_PAID.key)).toBe(BILLING_PLUGIN);
      expect(noticeKindPlugin(PAYMENTS_FAILING.key)).toBe(BILLING_PLUGIN);
      const core = registeredNoticeKinds().filter(
        kind => noticeKindPlugin(kind.key) === undefined
      );
      // Positive control: the boot registered core's kinds at all.
      expect(core.map(kind => kind.key)).toContain(RELEASE_STOPPED_NOTICE.key);
      for (const kind of core) {
        expect(CORE_NOTICE_NAMESPACES, kind.key).toContain(
          noticeNamespaceOf(kind.key)
        );
      }
    });

    it("gives a For-you item to the named people who hold its audience, and not to the one whose act it is", async () => {
      const { t, who, ctx } = await site();
      // The editor lacks the audience; the keeper is the actor.
      const result = await ctx.record(INVOICE_PAID, {
        to: [who.admin, who.keeper, who.editor],
        actor: who.keeper,
        ...PAID("1001"),
      });
      expect(result).toEqual({ recorded: 1 });
      expect(await recipients(t, INVOICE_PAID.key)).toEqual([who.admin]);
    });

    it("gives an alert to everyone who holds its audience, and the plugin fixes it", async () => {
      const { t, who, ctx } = await site();
      await ctx.record(PAYMENTS_FAILING, {
        subjectId: "stripe",
        occurrence: "2026-12-08",
        data: { gateway: "Stripe" },
      });
      expect(await recipients(t, PAYMENTS_FAILING.key)).toEqual(
        [who.admin, who.keeper].sort()
      );
      expect(await ctx.resolve(PAYMENTS_FAILING, { subjectId: "stripe" })).toBe(
        2
      );
      expect(
        (await stored(t, PAYMENTS_FAILING.key)).every(row => !row.open)
      ).toBe(true);
    });

    it("refuses another plugin's kind and core's, writing nothing", async () => {
      const { t, who, ctx } = await site();
      await expect(
        ctx.record(ORDER_SHIPPED, {
          to: [who.admin],
          subjectId: "order-1",
          occurrence: "shipped",
          data: { number: "1" },
        })
      ).rejects.toThrow(/isn't one plugin "@test\/billing" declares/);
      await expect(
        ctx.resolve(RELEASE_STOPPED_NOTICE as never, { subjectId: "r1" })
      ).rejects.toThrow(/isn't one plugin "@test\/billing" declares/);
      expect(await stored(t, ORDER_SHIPPED.key)).toEqual([]);
    });

    it("follows the Inbox's rules: read state, replacing, collapsing, the person's settings and retention", async () => {
      const { t, who, ctx } = await site();
      const service = notices();
      await ctx.record(INVOICE_PAID, { to: [who.admin], ...PAID("1001") });
      await ctx.record(INVOICE_PAID, { to: [who.admin], ...PAID("1002") });
      // Two of one customer show as one row of two.
      const page = await service.find({ userId: who.admin, tab: "for-you" });
      const paid = page.rows.filter(row => row.kind === INVOICE_PAID.key);
      expect(paid).toHaveLength(1);
      expect(paid[0]?.group?.count).toBe(2);
      expect(paid[0]?.title).toBe("2 invoices from Ana's Bakery were paid");
      // Its source, the plugin as the admin labels it.
      expect(paid[0]?.source).toEqual({
        plugin: BILLING_PLUGIN,
        label: "Billing",
      });

      // Read, then a changed repeat: unread again.
      const [first] = (await stored(t, INVOICE_PAID.key)).filter(
        row => row.subjectId === "inv-1001"
      );
      await service.markRead({ userId: who.admin, ids: [first!.id] });
      expect(
        (await stored(t, INVOICE_PAID.key)).find(row => row.id === first!.id)
          ?.read
      ).toBe(true);
      const again = await ctx.record(INVOICE_PAID, {
        to: [who.admin],
        ...PAID("1001", "Ana's Bakery Ltd"),
      });
      expect(again).toEqual({ recorded: 1 });
      expect(
        (await stored(t, INVOICE_PAID.key)).find(row => row.id === first!.id)
          ?.read
      ).toBe(false);
      // An identical repeat writes nothing.
      expect(
        await ctx.record(INVOICE_PAID, {
          to: [who.admin],
          ...PAID("1001", "Ana's Bakery Ltd"),
        })
      ).toEqual({ recorded: 0 });

      // In the app off: hidden from their Inbox, still stored.
      await service.updateSetting(who.admin, INVOICE_PAID.key, {
        inApp: false,
      });
      const hidden = await service.find({ userId: who.admin, tab: "for-you" });
      expect(hidden.rows.some(row => row.kind === INVOICE_PAID.key)).toBe(
        false
      );
      expect((await stored(t, INVOICE_PAID.key)).length).toBe(2);

      // Retention: kept 90 days after its last change, then gone.
      const later = new Date(Date.now() + 91 * 24 * 60 * 60 * 1000);
      await deleteExpiredNotices(t.adapter as never, later, 100);
      expect(await stored(t, INVOICE_PAID.key)).toEqual([]);
    });

    it("lists the plugin's kinds in a person's settings under the plugin, with their defaults", async () => {
      const { who } = await site();
      const settings = await notices().settingsOf(who.admin);
      const mine = settings.filter(
        row => row.source?.plugin === BILLING_PLUGIN
      );
      expect(
        mine.map(row => [
          row.kind,
          row.tab,
          row.inApp,
          row.email,
          row.source?.label,
        ])
      ).toEqual([
        [INVOICE_PAID.key, "for-you", true, true, "Billing"],
        [PAYMENTS_FAILING.key, "alerts", true, false, "Billing"],
      ]);
      // Core's kinds carry no plugin.
      expect(
        settings
          .filter(row => !row.kind.startsWith("test-"))
          .every(row => row.source === null)
      ).toBe(true);
    });

    /** The queued email jobs for plugins' items, with when each may run. */
    async function queued(t: TestNextly) {
      const rows = await t.adapter.select<Record<string, unknown>>(
        "nextly_jobs",
        {
          where: {
            and: [{ column: "slug", op: "=", value: PLUGIN_NOTICE_EMAIL_JOB }],
          },
        }
      );
      return rows.map(row => {
        const input =
          typeof row.input === "string"
            ? (JSON.parse(row.input) as { noticeId: unknown })
            : (row.input as { noticeId: unknown });
        // Read as each dialect answers it: a Date, or epoch milliseconds,
        // or text, under the column's name or the field's.
        const at = row.runAt ?? row.run_at;
        return {
          noticeId: String(input.noticeId),
          runAt:
            at instanceof Date
              ? at
              : new Date(typeof at === "number" ? at : String(at)),
        };
      });
    }

    describe("inside the plugin's own transaction", () => {
      /** The plugin's own work failed after it recorded: its transaction rolls back. */
      class PluginWorkFailed extends Error {}

      it.each([
        ["an alert", "record it once the transaction is over"],
        ["a For-you item", "record it once the transaction is over"],
        ["a fix without its tx", 'without its "tx"'],
      ])("refuses %s, writing nothing", async (what, words) => {
        const { t, who, ctx, db } = await site();
        const call = () => {
          if (what === "an alert") {
            return ctx.record(PAYMENTS_FAILING, {
              subjectId: "stripe",
              occurrence: "1",
              data: { gateway: "Stripe" },
            });
          }
          if (what === "a fix without its tx") {
            return ctx.resolve(PAYMENTS_FAILING, { subjectId: "stripe" });
          }
          return ctx.record(INVOICE_PAID, { to: [who.admin], ...PAID("1001") });
        };
        await expect(db.transaction(async () => call())).rejects.toThrow(words);
        expect(await stored(t, INVOICE_PAID.key)).toEqual([]);
        expect(await stored(t, PAYMENTS_FAILING.key)).toEqual([]);
      });

      it("refuses a record given the plugin's tx, and takes it once the transaction is over", async () => {
        const { t, who, ctx, db } = await site();
        await expect(
          db.transaction(async tx => {
            await ctx.record(INVOICE_PAID, {
              to: [who.admin],
              ...PAID("1001"),
              tx,
            } as never);
          })
        ).rejects.toThrow('takes no "tx"');
        expect(await stored(t, INVOICE_PAID.key)).toEqual([]);
        // The plugin's own work commits, then it records.
        await db.transaction(async () => undefined);
        await ctx.record(INVOICE_PAID, { to: [who.admin], ...PAID("1001") });
        expect(await recipients(t, INVOICE_PAID.key)).toEqual([who.admin]);
        expect(await queued(t)).toHaveLength(1);
      });

      it("fixes an alert with the plugin's tx, and undoes the fix with it", async () => {
        const { t, ctx, db } = await site();
        await ctx.record(PAYMENTS_FAILING, {
          subjectId: "stripe",
          occurrence: "1",
          data: { gateway: "Stripe" },
        });
        await expect(
          db.transaction(async tx => {
            await ctx.resolve(PAYMENTS_FAILING, { subjectId: "stripe", tx });
            throw new PluginWorkFailed("the plugin's own write failed");
          })
        ).rejects.toThrow(PluginWorkFailed);
        expect(
          (await stored(t, PAYMENTS_FAILING.key)).every(row => row.open)
        ).toBe(true);
        await db.transaction(async tx => {
          await ctx.resolve(PAYMENTS_FAILING, { subjectId: "stripe", tx });
        });
        expect(
          (await stored(t, PAYMENTS_FAILING.key)).every(row => !row.open)
        ).toBe(true);
      });

      it("lets a subscriber to an event emitted inside it record once it commits", async () => {
        const { t, who, db, events, settled } = await site();
        await db.transaction(async tx => {
          events.emit(
            INVOICE_SETTLED,
            { to: who.admin, number: "1001" },
            { tx }
          );
        });
        await t.events.settle();
        // Delivered after the commit, so not refused as inside the transaction.
        expect(settled).toEqual(["recorded"]);
        expect(await recipients(t, INVOICE_PAID.key)).toEqual([who.admin]);
      });

      it("refuses a record and an untied fix from an in-transaction hook, fixes with its db, and records after the commit", async () => {
        const { t, who, ctx, hooks } = await site();
        await ctx.record(PAYMENTS_FAILING, {
          subjectId: "stripe",
          occurrence: "1",
          data: { gateway: "Stripe" },
        });
        const inside: string[] = [];
        const settle = (call: () => Promise<unknown>) =>
          call().then(
            () => "done",
            (error: unknown) =>
              error instanceof Error ? error.message : String(error)
          );
        hooks.onInTransaction(invoices.slug, async ({ operation, db }) => {
          if (operation !== "create") return;
          inside.push(
            await settle(() =>
              ctx.record(INVOICE_PAID, { to: [who.admin], ...PAID("1001") })
            ),
            await settle(() =>
              ctx.resolve(PAYMENTS_FAILING, { subjectId: "stripe" })
            ),
            await settle(() =>
              ctx.resolve(PAYMENTS_FAILING, { subjectId: "stripe", tx: db })
            )
          );
        });
        // An ordinary hook's after-commit work runs once the write is over.
        const after: string[] = [];
        hooks.on("afterCreate", invoices.slug, async hook => {
          await hook.afterCommit?.(async () => {
            after.push(
              await settle(() =>
                ctx.record(INVOICE_PAID, {
                  to: [who.admin],
                  ...PAID("1002"),
                })
              )
            );
          });
        });
        await t.nextly.create({
          collection: invoices.slug,
          data: { number: "1001" },
        });
        await t.events.settle();
        expect(inside[0]).toContain("record it once the transaction is over");
        expect(inside[1]).toContain('without its "tx"');
        expect(inside[2]).toBe("done");
        await expect.poll(() => after).toEqual(["done"]);
        // The fix in the hook's transaction committed with the write.
        expect(
          (await stored(t, PAYMENTS_FAILING.key)).every(row => !row.open)
        ).toBe(true);
        // Only the record from after the commit was stored.
        expect(
          (await stored(t, INVOICE_PAID.key)).map(row => row.subjectId)
        ).toEqual(["inv-1002"]);
      });

      it("refuses a fix on a read-only snapshot transaction", async () => {
        const { t, ctx, db } = await site();
        await ctx.record(PAYMENTS_FAILING, {
          subjectId: "stripe",
          occurrence: "1",
          data: { gateway: "Stripe" },
        });
        await expect(
          db.transaction(
            async tx => {
              await ctx.resolve(PAYMENTS_FAILING, { subjectId: "stripe", tx });
            },
            { isolation: "snapshot" }
          )
        ).rejects.toThrow("read-only");
        expect(
          (await stored(t, PAYMENTS_FAILING.key)).every(row => row.open)
        ).toBe(true);
      });
    });

    describe("its email", () => {
      /** What the job sent, by address, and the job that sends it. */
      function sending(t: TestNextly) {
        const sent: string[] = [];
        const job = createPluginNoticeEmailJob(() => ({
          db: t.adapter as never,
          email: {
            isConfigured: async () => true,
            send: async (message: { to: string | string[] }) => {
              sent.push(String(message.to));
              return { success: true } as never;
            },
          },
        }));
        const run = (noticeId: string) =>
          job.handler({ noticeId }, {} as never);
        return { sent, run };
      }

      it("is queued with the item to go an hour later, and goes while it is unread", async () => {
        const { t, who, ctx } = await site();
        const before = Date.now();
        await ctx.record(INVOICE_PAID, { to: [who.admin], ...PAID("1001") });
        const [item] = await stored(t, INVOICE_PAID.key);
        const [job] = await queued(t);
        expect(job?.noticeId).toBe(item?.id);
        expect(job!.runAt.getTime()).toBeGreaterThanOrEqual(
          before + NOTICE_EMAIL_UNREAD_DELAY_MS - 1000
        );
        // And not later: an hour, give or take the test's own minute.
        expect(job!.runAt.getTime()).toBeLessThan(
          Date.now() + NOTICE_EMAIL_UNREAD_DELAY_MS + 60_000
        );
        const { sent, run } = sending(t);
        await run(item!.id);
        expect(sent).toHaveLength(1);
      });

      it.each([
        [
          "read",
          async (s: NoticesService, userId: string, id: string) => {
            await s.markRead({ userId, ids: [id] });
          },
        ],
        [
          "marked Done",
          async (s: NoticesService, userId: string, id: string) => {
            await s.markDone({ userId, ids: [id] });
          },
        ],
        [
          "turned off in their settings",
          async (s: NoticesService, userId: string) => {
            await s.updateSetting(userId, INVOICE_PAID.key, { email: false });
          },
        ],
      ])("is not sent once the item is %s", async (_what, dealt) => {
        const { t, who, ctx } = await site();
        await ctx.record(INVOICE_PAID, { to: [who.admin], ...PAID("1001") });
        const [item] = await stored(t, INVOICE_PAID.key);
        await dealt(notices(), who.admin, item!.id);
        const { sent, run } = sending(t);
        await run(item!.id);
        expect(sent).toEqual([]);
      });

      it("is not sent when the item is read while the email is being prepared", async () => {
        const { t, who, ctx } = await site();
        await ctx.record(INVOICE_PAID, { to: [who.admin], ...PAID("1001") });
        const [item] = await stored(t, INVOICE_PAID.key);
        // Hold the kind's link, which preparing the email asks.
        let release = () => undefined as void;
        let asked = () => undefined as void;
        const linkAsked = new Promise<void>(resolve => {
          asked = resolve;
        });
        invoiceLinks.gate = new Promise<void>(resolve => {
          release = resolve;
        });
        invoiceLinks.asked = asked;
        try {
          const { sent, run } = sending(t);
          const sending_ = run(item!.id);
          await linkAsked;
          // Read after the first check, before the send.
          await notices().markRead({ userId: who.admin, ids: [item!.id] });
          release();
          await sending_;
          expect(sent).toEqual([]);
        } finally {
          invoiceLinks.gate = Promise.resolve();
          invoiceLinks.asked = () => undefined;
        }
      });

      it("is not sent for an alert fixed by then", async () => {
        const { t, who, ctx } = await site();
        // Email off by default for this kind: the person turns it on.
        await notices().updateSetting(who.admin, PAYMENTS_FAILING.key, {
          email: true,
        });
        await ctx.record(PAYMENTS_FAILING, {
          subjectId: "stripe",
          occurrence: "2026-12-08",
          data: { gateway: "Stripe" },
        });
        const mine = (await stored(t, PAYMENTS_FAILING.key)).find(
          row => row.userId === who.admin
        );
        const { sent, run } = sending(t);
        // Positive control: open, it is sent.
        await run(mine!.id);
        expect(sent).toHaveLength(1);
        await ctx.resolve(PAYMENTS_FAILING, { subjectId: "stripe" });
        sent.length = 0;
        await run(mine!.id);
        expect(sent).toEqual([]);
      });
    });
  }
);
