/**
 * The abandoned plugin event alert as the real dispatcher raises it, and the
 * things that close it, on every dialect.
 *
 * A subscriber that always fails is given up on once its attempts run out:
 * each super admin gets one alert, grouped by the plugin, and nobody else does,
 * not even someone who may change the site's settings (and so open the
 * plugin's page). A second delivery given up on for the same plugin is the
 * same row, "2 events". A failure that will be retried alerts nobody.
 *
 * A later delivery to any of the plugin's subscribers that succeeds closes
 * its alert, while another plugin's stays open; so does an operator abandoning
 * the delivery; and a start without the plugin closes it at the next read.
 *
 * The site boots with its plugins; a start without one publishes the plugins
 * it booted with as every boot does, without it.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it, vi } from "vitest";

import { container } from "../../../di/container";
import { seedPermissionsAndRolePresets } from "../../../init/seed-permissions";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { setBootedConfig } from "../../../route-handler/handler-config";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import { isSuperAdmin } from "../../../services/lib/permissions";
import type { NoticesService } from "../../notices/notices-service";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import { abandonDurableDeliveries } from "../abandon";
import {
  PLUGIN_EVENT_ABANDONED_NOTICE,
  pluginPagePath,
} from "../delivery-abandoned-notice";
import { dispatchDurableEvents } from "../dispatch";
import {
  createDurableEventRecorder,
  durableEventNames,
} from "../durable-events";
import {
  createDurableSubscribers,
  type DurableSubscribers,
} from "../subscribers";

/** The plugin that emits the event. */
const EMITTER = "@test/orders";
const PAID = "test-orders.paid";
const EVENTS = [{ name: PAID, durable: true as const }];
/** The plugins that subscribe to it. */
const SEO = "@test/seo";
const FORMS = "@test/forms";
/** A whole second, as SQLite keeps it. */
const T0 = new Date("2026-12-07T09:00:00.000Z");

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** The site's plugins: the one that emits, and the two that subscribe. */
const PLUGINS = [
  definePlugin({
    name: EMITTER,
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: { events: EVENTS },
  }),
  definePlugin({
    name: SEO,
    version: "1.0.0",
    nextly: ">=0.0.0",
    admin: { appearance: { label: "SEO" } },
  }),
  definePlugin({ name: FORMS, version: "1.0.0", nextly: ">=0.0.0" }),
];

/** A start of the site without these plugins, as its boot publishes it. */
function startWithout(name: string): void {
  setBootedConfig({
    plugins: PLUGINS.filter(plugin => plugin.name !== name),
  } as never);
}

function noticesOf(): NoticesService {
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
 * The people of one site: its super admin (the first account), a person who
 * may change the site's settings and so open a plugin's page, and an editor.
 */
async function people(t: TestNextly) {
  const admin = await seedLiveAuthor(t);
  const settingsKeeper = await seedLiveAuthor(t);
  const editor = await seedLiveAuthor(t);
  await seedPermissionsAndRolePresets();
  const [update] = await t.adapter.select<{ id: unknown }>("permissions", {
    columns: ["id"],
    where: { and: [{ column: "slug", op: "=", value: "update-settings" }] },
  });
  // Positive control: the settings permission exists, so no alert for its
  // holder is the audience's doing, not the fixture's.
  expect(update).toBeDefined();
  const role = await directOf(t).roles.create({
    data: {
      name: "Settings keeper",
      slug: "settings-keeper",
      permissionIds: [String(update?.id)],
    },
  });
  await directOf(t).users.update({
    id: settingsKeeper,
    data: { roles: [role.item.id] },
  });
  expect(await isSuperAdmin(admin)).toBe(true);
  expect(await isSuperAdmin(settingsKeeper)).toBe(false);
  expect(await isSuperAdmin(editor)).toBe(false);
  return { admin, settingsKeeper, editor };
}

/** The alert's stored rows, each with whom it is for and whether it is open. */
async function stored(t: TestNextly) {
  const rows = await t.adapter.select<{
    userId: unknown;
    subjectId: unknown;
    occurrence: unknown;
    resolvedAt: unknown;
  }>(NOTICES_TABLE, {
    columns: ["userId", "subjectId", "occurrence", "resolvedAt"],
    where: {
      and: [
        { column: "kind", op: "=", value: PLUGIN_EVENT_ABANDONED_NOTICE.key },
      ],
    },
  });
  return rows.map(row => ({
    userId: String(row.userId),
    plugin: String(row.subjectId),
    deliveryId: String(row.occurrence).split("@")[0],
    open: row.resolvedAt === null || row.resolvedAt === undefined,
  }));
}

/** Who holds an open alert about this plugin. */
async function openFor(t: TestNextly, plugin: string): Promise<string[]> {
  return (await stored(t))
    .filter(row => row.plugin === plugin && row.open)
    .map(row => row.userId)
    .sort();
}

describe.each(getConfiguredTestDialects())(
  "the abandoned plugin event alert (%s)",
  dialect => {
    let clock = T0;
    const now = () => clock;

    async function boot(d: TestDialect) {
      clock = T0;
      current = await createTestNextly({ dialect: d, plugins: PLUGINS });
      const adapter = current.adapter as unknown as DrizzleAdapter;
      const events = createDurableEventRecorder({
        owner: EMITTER,
        durable: durableEventNames(EVENTS),
        adapter: () => adapter,
        now,
      });
      const dispatch = (subscribers: DurableSubscribers, maxAttempts = 1) =>
        dispatchDurableEvents({
          adapter,
          subscribers,
          now,
          random: () => 0,
          maxAttempts,
        });
      return { t: current, adapter, events, dispatch };
    }

    /** Subscribers of SEO and Forms that always fail. */
    function failing(): DurableSubscribers {
      const subscribers = createDurableSubscribers();
      subscribers.register(SEO, PAID, "sitemap", () => {
        throw new Error("the sitemap is unreachable");
      });
      subscribers.register(FORMS, PAID, "receipt", () => {
        throw new Error("the address is refused");
      });
      return subscribers;
    }

    it("alerts each super admin once, by the plugin's label, and nobody else", async () => {
      const { t, events, dispatch } = await boot(dialect);
      const { admin, settingsKeeper, editor } = await people(t);
      const subscribers = createDurableSubscribers();
      subscribers.register(SEO, PAID, "sitemap", () => {
        throw new Error("the sitemap is unreachable");
      });
      await events.record(PAID, { order: "o-1" });

      expect(await dispatch(subscribers)).toMatchObject({ failed: 1 });

      expect(await openFor(t, SEO)).toEqual([admin]);
      const page = await noticesOf().find({ userId: admin });
      expect(page.rows).toHaveLength(1);
      expect(page.rows[0]?.title).toBe(
        "An event to the SEO plugin was abandoned"
      );
      expect(page.rows[0]?.body).toBe(
        "It failed every retry and will not be tried again."
      );
      expect(page.rows[0]?.subject.link).toBe(pluginPagePath(SEO));
      // Nobody else holds one, or is shown one.
      for (const other of [settingsKeeper, editor]) {
        expect((await noticesOf().find({ userId: other })).rows).toEqual([]);
      }
      // What the subscriber threw is not kept.
      expect(
        JSON.stringify(await t.adapter.select(NOTICES_TABLE, {}))
      ).not.toMatch(/unreachable/);
    });

    it("counts a second event given up on for the same plugin in the same row", async () => {
      const { t, events, dispatch } = await boot(dialect);
      const { admin } = await people(t);
      const subscribers = createDurableSubscribers();
      subscribers.register(SEO, PAID, "sitemap", () => {
        throw new Error("the sitemap is unreachable");
      });
      await events.record(PAID, { order: "o-1" });
      await events.record(PAID, { order: "o-2" });

      expect(await dispatch(subscribers)).toMatchObject({ failed: 2 });

      const page = await noticesOf().find({ userId: admin });
      expect(page.rows).toHaveLength(1);
      expect(page.rows[0]?.title).toBe(
        "2 events to the SEO plugin were abandoned"
      );
    });

    it("alerts nobody for a failure that will be retried", async () => {
      const { t, events, dispatch } = await boot(dialect);
      await people(t);
      await events.record(PAID, { order: "o-1" });

      expect(await dispatch(failing(), 3)).toMatchObject({
        retried: 2,
        failed: 0,
      });

      expect(await stored(t)).toEqual([]);
    });

    it("closes a plugin's alert when a later delivery to it succeeds, and leaves another plugin's open", async () => {
      const { t, events, dispatch } = await boot(dialect);
      const { admin } = await people(t);
      await events.record(PAID, { order: "o-1" });
      expect(await dispatch(failing())).toMatchObject({ failed: 2 });
      expect(await openFor(t, SEO)).toEqual([admin]);
      expect(await openFor(t, FORMS)).toEqual([admin]);

      // Later, another of SEO's subscribers gets an event through.
      clock = new Date(T0.getTime() + 60_000);
      const later = createDurableSubscribers();
      later.register(SEO, PAID, "indexer", () => undefined);
      await events.record(PAID, { order: "o-2" });
      expect(await dispatch(later)).toMatchObject({ delivered: 1 });

      expect(await openFor(t, SEO)).toEqual([]);
      expect(await openFor(t, FORMS)).toEqual([admin]);
    });

    it("closes the alert of a delivery an operator abandons", async () => {
      const { t, adapter, events, dispatch } = await boot(dialect);
      const { admin } = await people(t);
      await events.record(PAID, { order: "o-1" });
      expect(await dispatch(failing())).toMatchObject({ failed: 2 });
      const seoItem = (await stored(t)).find(row => row.plugin === SEO);

      const abandoned = await abandonDurableDeliveries(adapter, {
        deliveryId: seoItem!.deliveryId,
      });
      expect(abandoned).toHaveLength(1);

      expect(await openFor(t, SEO)).toEqual([]);
      expect(await openFor(t, FORMS)).toEqual([admin]);
    });

    it("closes the alert of a delivery abandoned from a command run without the app's services", async () => {
      const { t, adapter, events, dispatch } = await boot(dialect);
      const { admin } = await people(t);
      await events.record(PAID, { order: "o-1" });
      expect(await dispatch(failing())).toMatchObject({ failed: 2 });
      const seoItem = (await stored(t)).find(row => row.plugin === SEO);

      // As `nextly events abandon` runs: the database opened alone, with no
      // notices service and no adapter in the container.
      const has = container.has.bind(container);
      const spy = vi
        .spyOn(container, "has")
        .mockImplementation(
          name => name !== "noticesService" && name !== "adapter" && has(name)
        );
      try {
        expect(
          await abandonDurableDeliveries(adapter, {
            deliveryId: seoItem!.deliveryId,
          })
        ).toHaveLength(1);
      } finally {
        spy.mockRestore();
      }

      expect(await openFor(t, SEO)).toEqual([]);
      expect(await openFor(t, FORMS)).toEqual([admin]);
    });

    it("closes at the next read once a start no longer has the plugin, and not before", async () => {
      const { t, events, dispatch } = await boot(dialect);
      const { admin } = await people(t);
      await events.record(PAID, { order: "o-1" });
      await dispatch(failing());

      // The control: a read while the plugin is still configured leaves it open.
      await noticesOf().find({ userId: admin });
      expect(await openFor(t, SEO)).toEqual([admin]);

      startWithout(SEO);
      await noticesOf().find({ userId: admin });

      expect(await openFor(t, SEO)).toEqual([]);
      expect(await openFor(t, FORMS)).toEqual([admin]);
    });
  }
);
