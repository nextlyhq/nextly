/**
 * The alert core raises when it gives up delivering a durable event to a
 * plugin: to every super admin, grouped by the plugin ("2 events to the SEO
 * plugin were abandoned"), and linked to the plugin's page. In the app only:
 * not emailed by default.
 *
 * One item per delivery given up on, about its plugin. Raised when the
 * dispatcher marks a delivery failed, its attempts used up: the moment core
 * stops trying. Not raised for a delivery an operator abandons, which is a
 * person's own decision; abandoning one closes its alert instead, since the
 * operator has dealt with it.
 *
 * Fixed by a later delivery to any of the plugin's subscribers that succeeds
 * (the dispatcher says so), by an operator abandoning the delivery (the
 * abandon command says so), or by the plugin being removed from the site
 * (the kind's `resolve` finds it, once the site has booted without it).
 *
 * The alert keeps the plugin's name and the label the admin shows it by,
 * never what the subscriber threw: a handler's error may carry anything.
 *
 * Registered by the jobs registration (`register-jobs`), which owns the
 * dispatch job.
 *
 * @module domains/plugin-events/delivery-abandoned-notice
 */
import { z } from "zod";

import { container } from "../../di/container";
import { isServicesRegistered } from "../../di/service-access";
import { pluginAdminSlug } from "../../plugins/plugin-slug";
import {
  bootedPlugins,
  getHandlerConfig,
} from "../../route-handler/handler-config";
import { NOTICES_TABLE } from "../../schemas/notices/table-name";
import { PLUGIN_EVENT_DELIVERIES_TABLE } from "../../schemas/plugin-events";
import type { Logger } from "../../services/shared";
import { consoleLogger } from "../../shared/types";
import { errorForLog } from "../media/remove-stored-files";
import {
  defineNoticeKind,
  type NoticeText,
  type OperationalNoticeKind,
} from "../notices/notice-kinds";
import { NoticesService, type NoticesDb } from "../notices/notices-service";
import type { VersionsDbApi } from "../versions/db-api";

/** What the alert keeps of the plugin a delivery was given up on. */
const abandonedDeliveryData = z.object({
  /** The plugin's name, as it is configured. */
  plugin: z.string(),
  /** What the admin calls the plugin: its sidebar label, else its name. */
  label: z.string(),
});

export type AbandonedDeliveryNoticeData = z.infer<typeof abandonedDeliveryData>;

/** The alert's text: one event given up on, or how many for a plugin. */
export function abandonedDeliveryWords(
  data: AbandonedDeliveryNoticeData,
  grouped: number
): NoticeText {
  if (grouped > 1) {
    return {
      title: `${grouped} events to the ${data.label} plugin were abandoned`,
    };
  }
  return {
    title: `An event to the ${data.label} plugin was abandoned`,
    body: "It failed every retry and will not be tried again.",
  };
}

/**
 * The plugin a subscriber belongs to. A subscriber is `<plugin>:<name>`, and
 * a name never holds the separator, so the plugin is everything before the
 * last one, whatever its own name holds.
 */
export function pluginOfSubscriber(subscriber: string): string {
  const at = subscriber.lastIndexOf(":");
  return at < 0 ? subscriber : subscriber.slice(0, at);
}

/** A plugin's page in the admin, as a path. */
export function pluginPagePath(plugin: string): string {
  return `/admin/plugins/${encodeURIComponent(pluginAdminSlug(plugin))}`;
}

/**
 * The plugins this site booted with turned on, by name, each with the label
 * the admin shows it by; or `undefined` before anything has booted, when
 * there is no plugin list to ask. Every boot publishes its plugin list, after
 * its config transformers ran, in the app and in a command alike, so a start
 * without a plugin is known as soon as it has booted. A plugin turned off
 * (`enabled: false`) registers no subscribers, so no later delivery can ever
 * fix its alerts: it counts as gone.
 *
 * The label is the sidebar's: a site's `admin.pluginOverrides` appearance laid
 * over the plugin's own, field by field as the admin's plugin list lays it,
 * then its label, else its name. The overrides are the route's config, so a
 * command run without the app names a plugin by its own label. Read here
 * rather than through the admin's plugin list, which would bring the whole
 * plugin admin surface into the dispatcher for one string.
 */
function configuredPlugins(): Map<string, string> | undefined {
  if (!isServicesRegistered()) return undefined;
  const overrides = getHandlerConfig()?.admin?.pluginOverrides;
  return new Map(
    bootedPlugins()
      .filter(plugin => plugin.enabled !== false)
      .map(plugin => {
        const appearance = {
          ...plugin.admin?.appearance,
          ...overrides?.[pluginAdminSlug(plugin.name)]?.appearance,
        };
        return [plugin.name, appearance.label || plugin.name];
      })
  );
}

/**
 * What the admin calls `plugin`: its label, else its name; its name alone
 * before anything has booted.
 */
export function pluginLabelOf(plugin: string): string {
  return configuredPlugins()?.get(plugin) ?? plugin;
}

/**
 * Of these plugins, those removed from the site or turned off: absent from
 * the plugins it booted with turned on. Before anything has booted, none: an
 * alert is never closed on a guess.
 */
export function pluginsRemoved(plugins: readonly string[]): Set<string> {
  const configured = configuredPlugins();
  if (configured === undefined) return new Set();
  return new Set(plugins.filter(plugin => !configured.has(plugin)));
}

/** Each plugin still configured, with its page. */
function pluginLinks(plugins: readonly string[]): Promise<Map<string, string>> {
  const configured = configuredPlugins();
  return Promise.resolve(
    new Map(
      plugins
        .filter(plugin => configured?.has(plugin) === true)
        .map(plugin => [plugin, pluginPagePath(plugin)])
    )
  );
}

export const PLUGIN_EVENT_ABANDONED_NOTICE: OperationalNoticeKind<AbandonedDeliveryNoticeData> =
  defineNoticeKind<AbandonedDeliveryNoticeData>({
    key: "plugin-events.delivery-abandoned",
    // A site problem: an alert, open until fixed. Not critical: a plugin
    // missed events, but nothing on the site is down because of it.
    intent: "operational",
    critical: false,
    label: "Plugin event abandoned",
    subjectType: "plugin",
    data: abandonedDeliveryData,
    render: (data, { grouped }) => abandonedDeliveryWords(data, grouped ?? 1),
    link: pluginLinks,
    // Super admins only. No permission of this name is seeded or granted, so
    // its holders are the super-admin role and the roles inheriting it, and
    // the read check passes for a super admin alone: a plugin's deliveries
    // are site-wide plumbing, not any one area's.
    audience: { action: "manage", resource: "plugin-events" },
    // Everything given up on for one plugin is one row.
    group: data => data.plugin,
    // Fixed once the plugin is removed from the site or turned off.
    resolve: plugins => Promise.resolve(pluginsRemoved(plugins)),
    // In the app only: the agreed defaults send no email for it.
    channels: { inApp: true, email: false },
  });

/** The notices service, when the install has one. */
function installedNotices(): NoticesService | undefined {
  return container.has("noticesService")
    ? container.get<NoticesService>("noticesService")
    : undefined;
}

/** The adapter's reads, when the install has one. */
function installedReader(): Pick<VersionsDbApi, "select"> | undefined {
  return container.has("adapter")
    ? container.get<Pick<VersionsDbApi, "select">>("adapter")
    : undefined;
}

/**
 * The logger, when the install has one; the console otherwise, so a command
 * run without the app's services (`nextly events abandon`) still tells its
 * operator when an alert could not be closed.
 */
function logger(): Pick<Logger, "warn"> {
  return container.has("logger")
    ? container.get<Pick<Logger, "warn">>("logger")
    : consoleLogger;
}

/** A delivery given up on, as the dispatcher holds it. */
export interface AbandonedDelivery {
  id: string;
  /** `<plugin>:<name>`. */
  subscriber: string;
  /** When the dispatcher recorded that it gave up. */
  failedAt: Date;
}

/**
 * One give-up of a delivery, as the alert's occurrence: the delivery and
 * when it was given up on, so a later success can tell which failures came
 * before it.
 */
export function abandonedOccurrence(
  delivery: Pick<AbandonedDelivery, "id" | "failedAt">
): string {
  return `${delivery.id}@${delivery.failedAt.toISOString()}`;
}

/**
 * When one item was given up on, read back from its name; an item whose name
 * carries no readable time is treated as old, so a later success closes it.
 */
function failedAtOf(occurrence: string): number {
  const at = Date.parse(occurrence.slice(occurrence.lastIndexOf("@") + 1));
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
}

/** The open items of this plugin that `keep` accepts. */
async function openItems(
  db: Pick<VersionsDbApi, "select">,
  plugin: string,
  keep: (occurrence: string) => boolean
): Promise<string[]> {
  const rows = await db.select<{ occurrence: unknown }>(NOTICES_TABLE, {
    columns: ["occurrence"],
    where: {
      and: [
        { column: "subjectType", op: "=", value: "plugin" },
        { column: "subjectId", op: "=", value: plugin },
        { column: "kind", op: "=", value: PLUGIN_EVENT_ABANDONED_NOTICE.key },
        { column: "resolvedAt", op: "IS NULL" },
      ],
    },
  });
  return [...new Set(rows.map(row => String(row.occurrence)).filter(keep))];
}

/**
 * Whether a delivery to one of this plugin's subscribers succeeded after
 * `failedAt`, by its stored finish.
 *
 * Asked from the next whole second after the failure on: SQLite keeps a
 * delivery's finish to the second, so a success earlier in the same second
 * would otherwise read as later, and the alert would close at once on a
 * success that came before it. From the next second, every dialect answers
 * alike, and a success within the failure's own second is never counted.
 *
 * A delivery stores the time it was claimed as its finish, no later than the
 * time it succeeded, so a success this finds surely came after the failure.
 * One it misses leaves the alert open; it is never closed wrongly. Few rows:
 * only deliveries finished since the failure, an instant ago, filtered by
 * plugin here because a delivery is keyed by a hash of its subscriber.
 */
async function deliveredSince(
  db: Pick<VersionsDbApi, "select">,
  plugin: string,
  failedAt: Date
): Promise<boolean> {
  const nextSecond = new Date(
    Math.floor(failedAt.getTime() / 1000) * 1000 + 1000
  );
  const rows = await db.select<{ subscriber: unknown }>(
    PLUGIN_EVENT_DELIVERIES_TABLE,
    {
      columns: ["subscriber"],
      where: {
        and: [
          { column: "status", op: "=", value: "delivered" },
          { column: "finishedAt", op: ">=", value: nextSecond },
        ],
      },
    }
  );
  return rows.some(
    row => pluginOfSubscriber(String(row.subscriber)) === plugin
  );
}

/** Close one item of this plugin. */
async function closeItem(
  service: NoticesService,
  plugin: string,
  occurrence: string
): Promise<void> {
  await service.resolve({
    kind: PLUGIN_EVENT_ABANDONED_NOTICE,
    subjectId: plugin,
    occurrence,
  });
}

/**
 * What the dispatcher and the abandon command tell the alert. Each is asked
 * after the writes recording it landed, and none ever throws: a failure is
 * logged and the work goes on.
 */
export interface AbandonedDeliveryAlerts {
  /**
   * The dispatcher gave up on a delivery: its alert is recorded, and closed
   * at once when a delivery to the plugin has succeeded since.
   */
  failed(delivery: AbandonedDelivery): Promise<void>;
  /**
   * Deliveries to these plugins succeeded, each by the time given: each
   * plugin's items given up on by then are fixed. Told once per plugin for a
   * dispatch pass, with its latest success, so a busy pass reads each
   * plugin's open items once rather than once per delivery.
   */
  delivered(latestSuccess: ReadonlyMap<string, Date>): Promise<void>;
  /**
   * An operator abandoned these deliveries: their items are dealt with. Told
   * once per page of the command, so each plugin's open items are read once.
   */
  abandoned(
    deliveries: readonly { id: string; subscriber: string }[]
  ): Promise<void>;
}

/**
 * The alerts as the installed notices service records them. `own` is the
 * caller's database, for a command run without the app's services (`nextly
 * events abandon` opens the database alone): the alerts are then read and
 * closed there, so an operator's abandon closes its alert wherever it runs.
 *
 * Two dispatchers at once can leave an alert open after a later success: one
 * gives up while the other's handler is still running, the success reads the
 * open items before the give-up records its alert, and the give-up's check
 * finds the success's finish (its claim) before the failure. The alert then
 * closes at the plugin's next success, an abandon, or its removal; it is
 * never closed wrongly.
 */
export function abandonedDeliveryAlerts(
  own?: NoticesDb
): AbandonedDeliveryAlerts {
  // The app's own service and adapter when it has them, the caller's
  // database otherwise. Each answers only once its notices table is there:
  // a database not yet migrated has nothing to close, and is not warned about
  // on every delivery.
  const ready = async (): Promise<
    { service: NoticesService; db: Pick<VersionsDbApi, "select"> } | undefined
  > => {
    const service =
      installedNotices() ?? (own ? new NoticesService({ db: own }) : undefined);
    const db = installedReader() ?? own;
    if (service === undefined || db === undefined) return undefined;
    return (await service.ready()) ? { service, db } : undefined;
  };
  return {
    async failed(delivery) {
      const plugin = pluginOfSubscriber(delivery.subscriber);
      const occurrence = abandonedOccurrence(delivery);
      let found: Awaited<ReturnType<typeof ready>>;
      try {
        // Inside the guard: a container that cannot build the service is a
        // failure to log like any other, never one thrown at the dispatcher.
        found = await ready();
        if (found === undefined) return;
        await found.service.recordForAudience({
          kind: PLUGIN_EVENT_ABANDONED_NOTICE,
          subjectId: plugin,
          occurrence,
          data: { plugin, label: pluginLabelOf(plugin) },
          // The site's own dispatcher, not anyone's act.
          actor: null,
        });
      } catch (error) {
        logger().warn(
          "An abandoned plugin event's alert could not be recorded",
          {
            deliveryId: delivery.id,
            plugin,
            error: errorForLog(error),
          }
        );
        return;
      }
      // Asked after the alert is recorded, never before: a success landing
      // between this give-up and the recording closes only the items it finds
      // open, and this one was not yet there.
      try {
        if (await deliveredSince(found.db, plugin, delivery.failedAt)) {
          await closeItem(found.service, plugin, occurrence);
        }
      } catch (error) {
        // Not known to be fixed, so the alert stays open.
        logger().warn(
          "An abandoned plugin event's alert could not be checked against a later delivery",
          { deliveryId: delivery.id, plugin, error: errorForLog(error) }
        );
      }
    },
    async delivered(latestSuccess) {
      if (latestSuccess.size === 0) return;
      let found: Awaited<ReturnType<typeof ready>>;
      try {
        found = await ready();
      } catch (error) {
        logger().warn("Plugins' abandoned event alerts could not be closed", {
          error: errorForLog(error),
        });
        return;
      }
      if (found === undefined) return;
      for (const [plugin, deliveredAt] of latestSuccess) {
        try {
          // Only the items given up on by this success: another delivery can
          // be given up on, and record its alert, after this one landed.
          const until = deliveredAt.getTime();
          for (const occurrence of await openItems(
            found.db,
            plugin,
            occurrence => failedAtOf(occurrence) <= until
          )) {
            await closeItem(found.service, plugin, occurrence);
          }
        } catch (error) {
          logger().warn(
            "A plugin's abandoned event alerts could not be closed",
            {
              plugin,
              error: errorForLog(error),
            }
          );
        }
      }
    },
    async abandoned(deliveries) {
      if (deliveries.length === 0) return;
      // The abandoned deliveries' ids, by the plugin they were owed to.
      const byPlugin = new Map<string, Set<string>>();
      for (const delivery of deliveries) {
        const plugin = pluginOfSubscriber(delivery.subscriber);
        const ids = byPlugin.get(plugin) ?? new Set<string>();
        ids.add(delivery.id);
        byPlugin.set(plugin, ids);
      }
      let found: Awaited<ReturnType<typeof ready>>;
      try {
        found = await ready();
      } catch (error) {
        logger().warn("Abandoned plugin events' alerts could not be closed", {
          error: errorForLog(error),
        });
        return;
      }
      if (found === undefined) return;
      for (const [plugin, ids] of byPlugin) {
        try {
          // Matched whole: "d10@…" is not an item of "d1".
          for (const occurrence of await openItems(
            found.db,
            plugin,
            occurrence =>
              ids.has(occurrence.slice(0, occurrence.lastIndexOf("@")))
          )) {
            await closeItem(found.service, plugin, occurrence);
          }
        } catch (error) {
          logger().warn(
            "An abandoned plugin event's alert could not be closed",
            {
              plugin,
              error: errorForLog(error),
            }
          );
        }
      }
    },
  };
}
