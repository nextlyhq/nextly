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
 * (the dispatcher says so at the end of its pass), by an operator abandoning
 * the delivery (the abandon command says so), and, found on the next read by
 * the kind's `resolve`, once none of the plugin's deliveries is still given
 * up on, or once the site has booted without the plugin or with it turned
 * off.
 *
 * Super admins only, as people, not as holders of a permission: a site or a
 * plugin may declare any permission, so none can stand for "super admins".
 * Recorded for each super admin, and read only while the reader still is one.
 *
 * The alert keeps the plugin's name and the label the admin showed it by
 * when it was raised, never what the subscriber threw: a handler's error may
 * carry anything. It is shown with the label the admin shows now.
 *
 * Registered by the jobs registration (`register-jobs`), which owns the
 * dispatch job.
 *
 * @module domains/plugin-events/delivery-abandoned-notice
 */
import { createHash } from "node:crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { z } from "zod";

import { container } from "../../di/container";
import { isServicesRegistered } from "../../di/service-access";
import { bootNameOf } from "../../plugins/plugin-consent";
import { pluginAdminSlug } from "../../plugins/plugin-slug";
import {
  bootedPlugins,
  getHandlerConfig,
} from "../../route-handler/handler-config";
import { NOTICES_TABLE } from "../../schemas/notices/table-name";
import { PLUGIN_EVENT_DELIVERIES_TABLE } from "../../schemas/plugin-events";
import { isSuperAdmin } from "../../services/lib/permissions";
import type { Logger } from "../../services/shared";
import { consoleLogger } from "../../shared/types";
import { superAdmins } from "../auth/api-key-expiry-alerts";
import { errorForLog } from "../media/remove-stored-files";
import {
  defineNoticeKind,
  NOTICE_REFERENCE_MAX,
  type NoticeText,
  type NoticeToJudge,
  type OperationalNoticeKind,
} from "../notices/notice-kinds";
import { NoticesService, type NoticesDb } from "../notices/notices-service";
import type { VersionsDbApi } from "../versions/db-api";

/** What the alert keeps of the plugin a delivery was given up on. */
const abandonedDeliveryData = z.object({
  /** The plugin's name, as it is configured. */
  plugin: z.string(),
  /**
   * What the admin called the plugin when the alert was raised: shown only
   * once the plugin is no longer booted to ask.
   */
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

/**
 * The alert's subject for a plugin: its name, or, for a name longer than a
 * notice's subject may be, a digest of it that still names one plugin.
 */
export function pluginSubjectOf(plugin: string): string {
  // Hashed subjects keep a namespace of their own: a name that would read
  // as one is hashed too, so no plugin's name can ever equal another's
  // digest.
  return plugin.length <= NOTICE_REFERENCE_MAX && !plugin.startsWith(HASHED)
    ? plugin
    : `${HASHED}${createHash("sha256").update(plugin, "utf8").digest("hex")}`;
}

/** What begins every hashed subject, and no plugin's own. */
const HASHED = "plugin#";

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
 * then its label, else its name. The overrides are the route's config, so
 * where the route has not loaded it yet, a plugin is named by its own label.
 * Read here rather than through the admin's plugin list, which would bring
 * the whole plugin admin surface into the dispatcher for one string.
 */
function configuredPlugins(): Map<string, BootedPlugin> | undefined {
  if (!isServicesRegistered()) return undefined;
  const overrides = getHandlerConfig()?.admin?.pluginOverrides;
  return new Map(
    bootedPlugins()
      .filter(plugin => plugin.enabled !== false)
      .map(plugin => {
        // Shown as the admin shows it now, by its live name.
        const appearance = {
          ...plugin.admin?.appearance,
          ...overrides?.[pluginAdminSlug(plugin.name)]?.appearance,
        };
        // Known by the name it booted under: what its subscribers, and so
        // its alerts, are keyed by, though its `init` may rename it.
        return [
          bootNameOf(plugin),
          { name: plugin.name, label: appearance.label || plugin.name },
        ];
      })
  );
}

/** A booted plugin as the alert shows it: its live name and its label. */
interface BootedPlugin {
  name: string;
  label: string;
}

/**
 * What the admin calls `plugin` now: its label, else its name; its name alone
 * before anything has booted.
 */
export function pluginLabelOf(plugin: string): string {
  return configuredPlugins()?.get(plugin)?.label ?? plugin;
}

/** The booted plugins' names, by the alert subject each is known by. */
function bootedBySubject(): Map<string, BootedPlugin> | undefined {
  const configured = configuredPlugins();
  if (configured === undefined) return undefined;
  return new Map(
    [...configured].map(([plugin, booted]) => [pluginSubjectOf(plugin), booted])
  );
}

/**
 * Of these subjects, the plugins removed from the site or turned off: absent
 * from the plugins it booted with turned on. Before anything has booted,
 * none: an alert is never closed on a guess.
 */
export function pluginsRemoved(subjects: readonly string[]): Set<string> {
  const booted = bootedBySubject();
  if (booted === undefined) return new Set();
  return new Set(subjects.filter(subject => !booted.has(subject)));
}

/** Ids per statement: SQLite's lowest per-statement parameter limit is 999. */
const ID_CHUNK = 500;

/**
 * Open rows the read-time reconciliation looks at per run of subjects at
 * most: every super admin holds a row of each item, and an Inbox read is no
 * place for a plugin's whole backlog.
 */
const RECONCILE_ROWS_MAX = 1000;

/** These values a statement's worth at a time. */
function chunks<T>(values: readonly T[]): T[][] {
  const runs: T[][] = [];
  for (let at = 0; at < values.length; at += ID_CHUNK) {
    runs.push(values.slice(at, at + ID_CHUNK));
  }
  return runs;
}

/** The delivery an item is about, read back from its occurrence. */
function deliveryOf(occurrence: string): string {
  return occurrence.slice(0, occurrence.lastIndexOf("@"));
}

/**
 * Of these subjects, the plugins none of whose items' deliveries is still
 * given up on: each was since abandoned, or pruned. Catches an abandon whose
 * own closing was cut short. Read through the items themselves: each names
 * its delivery, so the deliveries are asked for by id, never the site's
 * whole backlog, and the work is bounded by the open items.
 */
async function pluginsNoLongerFailing(
  db: Pick<VersionsDbApi, "select">,
  subjects: readonly string[]
): Promise<Set<string>> {
  if (subjects.length === 0) return new Set();
  // Each open item's delivery, by subject. Every super admin holds a row of
  // one item, so a delivery is counted once.
  const deliveriesOf = new Map<string, Set<string>>();
  // Subjects whose open rows run past the bound: not known to be settled,
  // so left open, the safe side.
  const undetermined = new Set<string>();
  for (const run of chunks(subjects)) {
    const rows = await db.select<{ subjectId: unknown; occurrence: unknown }>(
      NOTICES_TABLE,
      {
        columns: ["subjectId", "occurrence"],
        limit: RECONCILE_ROWS_MAX + 1,
        where: {
          and: [
            { column: "subjectType", op: "=", value: "plugin" },
            { column: "subjectId", op: "IN", value: run },
            {
              column: "kind",
              op: "=",
              value: PLUGIN_EVENT_ABANDONED_NOTICE.key,
            },
            { column: "resolvedAt", op: "IS NULL" },
          ],
        },
      }
    );
    if (rows.length > RECONCILE_ROWS_MAX) {
      for (const subject of run) undetermined.add(subject);
      continue;
    }
    for (const row of rows) {
      const subject = String(row.subjectId);
      const ids = deliveriesOf.get(subject) ?? new Set<string>();
      ids.add(deliveryOf(String(row.occurrence)));
      deliveriesOf.set(subject, ids);
    }
  }
  const asked = [
    ...new Set([...deliveriesOf.values()].flatMap(ids => [...ids])),
  ];
  const stillFailed = new Set<string>();
  for (const run of chunks(asked)) {
    const rows = await db.select<{ id: unknown }>(
      PLUGIN_EVENT_DELIVERIES_TABLE,
      {
        columns: ["id"],
        where: {
          and: [
            { column: "id", op: "IN", value: run },
            { column: "status", op: "=", value: "failed" },
          ],
        },
      }
    );
    for (const row of rows) stillFailed.add(String(row.id));
  }
  return new Set(
    subjects.filter(subject => {
      if (undetermined.has(subject)) return false;
      const ids = deliveriesOf.get(subject);
      // A subject with no open item has nothing left to close.
      return ids !== undefined && ![...ids].some(id => stillFailed.has(id));
    })
  );
}

/** Each subject whose plugin is still booted, with that plugin's page. */
function pluginLinks(
  subjects: readonly string[]
): Promise<Map<string, string>> {
  const booted = bootedBySubject();
  return Promise.resolve(
    new Map(
      subjects.flatMap(subject => {
        const plugin = booted?.get(subject);
        // The page the admin serves it at: by its live name.
        return plugin === undefined
          ? []
          : [[subject, pluginPagePath(plugin.name)]];
      })
    )
  );
}

/**
 * Of these alerts, the ones this person may be told about now: all of them
 * for a super admin, none for anyone else. A person who stops being a super
 * admin keeps the rows, withheld.
 */
async function readableBySuperAdmin(
  userId: string,
  notices: readonly NoticeToJudge<AbandonedDeliveryNoticeData>[]
): Promise<Map<string, AbandonedDeliveryNoticeData>> {
  if (notices.length === 0 || !(await isSuperAdmin(userId))) return new Map();
  return new Map(notices.map(notice => [notice.id, notice.data]));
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
    // Named as the admin names the plugin now, so a label the site changes
    // after the alert was raised reads the same as the sidebar.
    render: (data, { grouped }) =>
      abandonedDeliveryWords(
        {
          ...data,
          label: configuredPlugins()?.get(data.plugin)?.label ?? data.label,
        },
        grouped ?? 1
      ),
    link: pluginLinks,
    // Shown to a super admin only, whoever else it might have been written
    // for.
    readable: readableBySuperAdmin,
    // Everything given up on for one plugin is one row.
    group: data => data.plugin,
    // Fixed once the plugin is removed or turned off, or once none of its
    // deliveries is still given up on. Without a database to ask, only the
    // first: an alert is never closed on a guess.
    resolve: async subjects => {
      const removed = pluginsRemoved(subjects);
      const db = installedReader();
      if (db === undefined) return removed;
      const settled = await pluginsNoLongerFailing(
        db,
        subjects.filter(subject => !removed.has(subject))
      );
      return new Set([...removed, ...settled]);
    },
    // In the app only: the agreed defaults send no email for it. A person who
    // turns its email on gets one summary an hour of the events abandoned in
    // it, as for failed jobs and webhook deliveries.
    channels: { inApp: true, email: false, emailTiming: "hourly" },
  });

/** The notices service, when the install has one. */
function installedNotices(): NoticesService | undefined {
  return container.has("noticesService")
    ? container.get<NoticesService>("noticesService")
    : undefined;
}

/** The adapter, when the install has one. */
function installedAdapter(): DrizzleAdapter | undefined {
  return container.has("adapter")
    ? container.get<DrizzleAdapter>("adapter")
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

/** Whether `deadline` (epoch milliseconds), when there is one, has passed. */
function deadlineSpent(deadline: number | undefined): () => boolean {
  return () => deadline !== undefined && Date.now() >= deadline;
}

/** Tries at recording one give-up's alert, and the waits between them. */
const RECORD_WAITS_MS = [100, 400];

/**
 * Run `record` until it lands, trying again after each wait in
 * {@link RECORD_WAITS_MS} when it throws: a give-up is never selected again
 * once committed, so a passing failure would otherwise leave it with no
 * alert. Recording is idempotent, so a try that landed before it threw adds
 * nothing the next time. `record` answers whether it landed: `false` is a
 * try that could not start (the notices table not answering), tried again
 * like a failure but never reported as one. Not tried again once `spent` says
 * the caller's time is up. Throws the last failure; `false` when the last try
 * could not start.
 */
async function withRetries(
  record: () => Promise<boolean>,
  spent: () => boolean
): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    let failure: { error: unknown } | undefined;
    try {
      if (await record()) return true;
    } catch (error) {
      failure = { error };
    }
    const wait = RECORD_WAITS_MS[attempt];
    const giveUp = () => {
      if (failure !== undefined) throw failure.error;
      return false;
    };
    // Not tried again once the caller's time is spent, before the wait or
    // after it.
    if (wait === undefined || spent()) return giveUp();
    await new Promise(done => setTimeout(done, wait));
    if (spent()) return giveUp();
  }
}

/** A delivery given up on, as the dispatcher holds it. */
export interface GivenUpDelivery {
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
  delivery: Pick<GivenUpDelivery, "id" | "failedAt">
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

/** Open rows read per page: every super admin holds a row of each item. */
const OPEN_ROWS_PAGE = 200;

/** Pages looked at per call at most; anything past them waits. */
const PAGES_PER_CALL = 5;

/**
 * One page of this plugin's open items, by occurrence from the last, before
 * `after` (a cursor only: which items come first does not matter):
 * at most {@link OPEN_ROWS_PAGE} rows, so a long backlog is never read at
 * once.
 */
async function openItemsPage(
  db: Pick<VersionsDbApi, "select">,
  plugin: string,
  after: string | undefined
): Promise<{ occurrences: string[]; last: string | undefined }> {
  const subject = pluginSubjectOf(plugin);
  const rows = await db.select<{ subjectId: unknown; occurrence: unknown }>(
    NOTICES_TABLE,
    {
      columns: ["subjectId", "occurrence"],
      where: {
        and: [
          { column: "subjectType", op: "=", value: "plugin" },
          { column: "subjectId", op: "=", value: subject },
          { column: "kind", op: "=", value: PLUGIN_EVENT_ABANDONED_NOTICE.key },
          { column: "resolvedAt", op: "IS NULL" },
          ...(after === undefined
            ? []
            : [{ column: "occurrence", op: "<" as const, value: after }]),
        ],
      },
      orderBy: [{ column: "occurrence", direction: "desc" }],
      limit: OPEN_ROWS_PAGE,
    }
  );
  return {
    // Exactly this plugin's: MySQL's usual collation also matches another
    // plugin's subject that differs only by accent or case.
    occurrences: [
      ...new Set(
        rows
          .filter(row => String(row.subjectId) === subject)
          .map(row => String(row.occurrence))
      ),
    ],
    // The cursor moves past every row read, the other plugin's included.
    last:
      rows.length === OPEN_ROWS_PAGE
        ? String(rows[rows.length - 1].occurrence)
        : undefined,
  };
}

/**
 * Close the items `keep` accepts on one page before `after`, each by its own
 * occurrence: never the plugin's whole subject, which could take in an item
 * recorded after the page was read. Where the next page starts, or
 * `undefined` when there is none.
 */
async function closePage(
  found: { service: NoticesService; db: Pick<VersionsDbApi, "select"> },
  plugin: string,
  keep: (occurrence: string) => boolean,
  after: string | undefined
): Promise<string | undefined> {
  const page = await openItemsPage(found.db, plugin, after);
  for (const occurrence of page.occurrences.filter(keep)) {
    await found.service.resolve({
      kind: PLUGIN_EVENT_ABANDONED_NOTICE,
      subjectId: pluginSubjectOf(plugin),
      occurrence,
    });
  }
  return page.last;
}

/**
 * Close this plugin's open items that `keep` accepts, a page at a time, at
 * most {@link PAGES_PER_CALL} pages of {@link OPEN_ROWS_PAGE} rows, awaited.
 * Bounded, so a plugin with a long backlog of give-ups never holds the
 * dispatcher long; anything past those pages closes at the plugin's next
 * success or abandon, which goes on from where this stopped.
 */
async function closeItems(
  found: { service: NoticesService; db: Pick<VersionsDbApi, "select"> },
  plugin: string,
  keep: (occurrence: string) => boolean,
  spent: () => boolean = () => false
): Promise<void> {
  let after: string | undefined;
  for (let page = 0; page < PAGES_PER_CALL; page += 1) {
    // Between pages, never before the first: the caller's time is spent, so
    // the rest waits for the plugin's next success or abandon.
    if (page > 0 && spent()) return;
    after = await closePage(found, plugin, keep, after);
    if (after === undefined) return;
  }
}

/**
 * What the dispatcher and the abandon command tell the alert. Each is asked
 * after the writes recording it landed, and none ever throws: a failure is
 * logged and the work goes on.
 */
export interface AbandonedDeliveryAlerts {
  /**
   * The dispatcher gave up on a delivery: its alert is recorded, tried
   * again on a passing failure only while `deadline` (epoch milliseconds)
   * has not passed.
   */
  failed(
    delivery: GivenUpDelivery,
    options?: { deadline?: number }
  ): Promise<void>;
  /**
   * Deliveries to these plugins succeeded, each by the time given: each
   * plugin's items given up on by then are fixed. Told once per plugin at
   * the end of a dispatch pass, with its latest success, so a success later
   * in the same pass than a give-up fixes it, and each plugin's open items
   * are read once rather than once per delivery. Once `deadline` (epoch
   * milliseconds) has passed, it stops after the page under way: the rest
   * closes at the plugin's next success or abandon, or on a read.
   */
  delivered(
    latestSuccess: ReadonlyMap<string, Date>,
    options?: { deadline?: number }
  ): Promise<void>;
  /**
   * An operator abandoned these deliveries: their items are dealt with. Told
   * once per page of the command, so each plugin's open items are read once.
   * Should this be cut short, the kind's `resolve` closes them once none of
   * the plugin's deliveries is still given up on.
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
 * Two dispatchers at once, with clocks in sync, can leave an alert open after
 * a later success (and clock skew between instances can close a newer
 * give-up): one
 * gives up while the other's success is told at the end of its own pass,
 * having read the open items before the give-up recorded its alert. The alert
 * then closes at the plugin's next success, an abandon, once none of its
 * deliveries is still given up on, or at its removal; it is never closed
 * wrongly.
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
    async failed(delivery, options = {}) {
      const spent = deadlineSpent(options.deadline);
      const plugin = pluginOfSubscriber(delivery.subscriber);
      try {
        // Inside the guard: a container that cannot build the service is a
        // failure to log like any other, never one thrown at the dispatcher.
        const adapter = installedAdapter();
        if (adapter === undefined) return;
        await withRetries(async () => {
          // Asked on every try: a probe that failed in passing reads as a
          // table not there, and a give-up is never selected again, so its
          // alert would be lost. A table truly not there stays quiet.
          const found = await ready();
          if (found === undefined) return false;
          for (const userId of await superAdmins(adapter)) {
            await found.service.record({
              kind: PLUGIN_EVENT_ABANDONED_NOTICE,
              userId,
              subjectId: pluginSubjectOf(plugin),
              occurrence: abandonedOccurrence(delivery),
              data: { plugin, label: pluginLabelOf(plugin) },
              // The site's own dispatcher, not anyone's act.
              actor: null,
            });
          }
          return true;
        }, spent);
      } catch (error) {
        logger().warn(
          "An abandoned plugin event's alert could not be recorded",
          { deliveryId: delivery.id, plugin, error: errorForLog(error) }
        );
      }
    },
    async delivered(latestSuccess, options = {}) {
      if (latestSuccess.size === 0) return;
      const spent = deadlineSpent(options.deadline);
      // One page at least, then only while time is left, across plugins.
      let started = false;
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
        if (started && spent()) return;
        started = true;
        try {
          // Only the items given up on by this success: another delivery can
          // be given up on, and record its alert, after this one landed.
          const until = deliveredAt.getTime();
          await closeItems(
            found,
            plugin,
            // A give-up in the very millisecond of the success is not counted
            // fixed: which came first cannot be told, so it stays open.
            occurrence => failedAtOf(occurrence) < until,
            spent
          );
        } catch (error) {
          logger().warn(
            "A plugin's abandoned event alerts could not be closed",
            { plugin, error: errorForLog(error) }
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
          await closeItems(found, plugin, occurrence =>
            ids.has(deliveryOf(occurrence))
          );
        } catch (error) {
          logger().warn(
            "An abandoned plugin event's alert could not be closed",
            { plugin, error: errorForLog(error) }
          );
        }
      }
    },
  };
}
