/**
 * The one-time notice that tells super admins system alerts moved: from this
 * release they reach only the people given "Receive system alerts", so the
 * Admin role, which used to receive them, no longer does unless an owner
 * gives it that permission.
 *
 * - **Who.** Every active super admin whose account was made before the
 *   permission was: the people of a site that was upgraded. A site set up on
 *   this release made the permission before any account, so nobody there is
 *   told of a change they never saw, and neither is a super admin added later.
 * - **Once.** Each person's item has one fixed occurrence, so recording it
 *   again at the next start finds it there and changes nothing, read, Done or
 *   not. It is only recorded within {@link ANNOUNCE_FOR_MS} of the permission
 *   being made, well inside the 90 days the Inbox keeps an item, so it is
 *   never pruned and then told again.
 * - **When.** At each start, once the seeding is done, whichever way the
 *   site boots (`runAfterSeedingTasks` in `init/post-init-tasks`, which
 *   `getNextly`'s start and the route handlers' own cold boot both run), so
 *   it reaches an upgraded site however the permission was made: by
 *   `nextly migrate` on a deploy, or by the start itself.
 *
 * In the app only: the changelog carries the same news, and an email about
 * a change of who gets email would arrive among the ones it describes.
 *
 * @module domains/notices/system-alerts-moved-notice
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { loadedDialect } from "../../database/dialect-tables";
import { container } from "../../di/container";
import { failureText } from "../../errors/failure-text";
import { isSuperAdmin } from "../../services/lib/permissions";
import type { Logger } from "../../shared/types";
import { superAdmins } from "../auth/api-key-expiry-alerts";

import { defineNoticeKind } from "./notice-kinds";
import { NoticesService } from "./notices-service";

/** The permission whose arrival this notice is about, as stored. */
const RECEIVE_SYSTEM_ALERTS = "receive-system-alerts";

/** The notice's one subject, and its one occurrence: it is told once. */
const SUBJECT = RECEIVE_SYSTEM_ALERTS;
const OCCURRENCE = "moved";

/**
 * How long after the permission was made the notice is still recorded: 30
 * days, so a site that is upgraded and not started for a while is still told,
 * and an item the Inbox removes after 90 days is never recorded again.
 */
const ANNOUNCE_FOR_MS = 30 * 24 * 60 * 60 * 1000;

/** Where an owner gives a role the permission. */
const ROLES_PATH = "/admin/security/roles";

/** The notice keeps nothing of its own: its words are fixed. */
const movedData = z.object({});

/**
 * The kind: a For-you item for super admins, never emailed.
 *
 * @experimental
 */
export const SYSTEM_ALERTS_MOVED_NOTICE = defineNoticeKind<
  z.infer<typeof movedData>
>({
  key: "notices.system-alerts-moved",
  intent: "activity",
  label: "System alerts changed",
  subjectType: "system-alerts",
  data: movedData,
  render: () => ({
    title: "System alerts now go only to people with “Receive system alerts”",
    // What moved is the three alerts, in the Inbox and by email; the
    // dashboard's Needs attention still lists email that isn't sending to
    // whoever may change the email settings, so it is named as unchanged.
    body: "Admins no longer get the failed job, scheduled work or email-not-sending alerts, in their Inbox or by email, unless you give their role this permission in Roles. Super admins still get them. Needs attention on the dashboard is unchanged.",
  }),
  link: ids =>
    Promise.resolve(new Map(ids.map(id => [id, ROLES_PATH] as const))),
  // Only a super admin may see it, so one who stops being one stops seeing
  // it; the same decision every access check asks.
  visible: userId => isSuperAdmin(userId),
  channels: { inApp: true, email: "never" },
});

/** A stored instant as each dialect's driver hands it back, in ms. */
function instantOf(value: unknown): number | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/** The typed reads this needs, on any dialect's Drizzle handle. */
interface MovedDb {
  select(fields: Record<string, unknown>): {
    from(table: unknown): {
      where(condition: unknown): PromiseLike<Record<string, unknown>[]>;
    };
  };
}

/**
 * Of `people`, those whose account was made before `before` (ms). Read
 * through each dialect's own table, so every driver hands back its instants
 * as dates.
 */
async function madeBefore(
  adapter: DrizzleAdapter,
  people: readonly string[],
  before: number
): Promise<string[]> {
  if (people.length === 0) return [];
  const { users } = loadedDialect(adapter.getCapabilities().dialect).tables;
  const rows = await adapter
    .getDrizzle<MovedDb>()
    .select({ id: users.id, createdAt: users.createdAt })
    .from(users)
    .where(inArray(users.id, [...people]));
  return rows.flatMap(row => {
    const made = instantOf(row.createdAt);
    return made !== null && made < before ? [String(row.id)] : [];
  });
}

/** When the permission was made, in ms, or `null` while it does not exist. */
async function permissionMadeAt(
  adapter: DrizzleAdapter
): Promise<number | null> {
  const { permissions } = loadedDialect(
    adapter.getCapabilities().dialect
  ).tables;
  const [row] = await adapter
    .getDrizzle<MovedDb>()
    .select({ createdAt: permissions.createdAt })
    .from(permissions)
    .where(eq(permissions.slug, RECEIVE_SYSTEM_ALERTS));
  return row === undefined ? null : instantOf(row.createdAt);
}

/**
 * Tell each super admin of an upgraded site, once, that system alerts moved.
 * Never throws: a failure is logged, and the next start tries again.
 *
 * @returns how many people were newly told
 * @experimental
 */
export async function announceSystemAlertsMoved(deps: {
  adapter: DrizzleAdapter;
  logger: Pick<Logger, "warn">;
  notices?: NoticesService;
  now?: Date;
}): Promise<number> {
  try {
    const madeAt = await permissionMadeAt(deps.adapter);
    const now = (deps.now ?? new Date()).getTime();
    if (madeAt === null || now - madeAt > ANNOUNCE_FOR_MS) return 0;
    const told = await madeBefore(
      deps.adapter,
      await superAdmins(deps.adapter),
      madeAt
    );
    if (told.length === 0) return 0;
    const notices =
      deps.notices ??
      new NoticesService({ db: deps.adapter, logger: deps.logger });
    let created = 0;
    for (const userId of told) {
      const result = await notices.record({
        kind: SYSTEM_ALERTS_MOVED_NOTICE,
        userId,
        subjectId: SUBJECT,
        occurrence: OCCURRENCE,
        data: {},
        // The site's own release, not anyone's act.
        actor: null,
        // Once told, left as it is: never back on top, never unread again.
        onRepeat: "keep",
      });
      if (result.created) created += 1;
    }
    return created;
  } catch (error) {
    deps.logger.warn(
      `The super admins' notice that system alerts moved was not recorded: ${failureText(error)}. The next start tries again.`
    );
    return 0;
  }
}

/**
 * The same, on the running site's adapter and notices service, for a start's
 * background work. Never throws.
 *
 * @experimental
 */
export async function announceSystemAlertsMovedAtStart(
  logger: Pick<Logger, "warn">
): Promise<void> {
  if (!container.has("adapter")) return;
  await announceSystemAlertsMoved({
    adapter: container.get<DrizzleAdapter>("adapter"),
    logger,
    ...(container.has("noticesService")
      ? { notices: container.get<NoticesService>("noticesService") }
      : {}),
  });
}
