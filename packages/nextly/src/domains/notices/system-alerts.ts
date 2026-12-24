/**
 * System alerts: the site's own failures, and who receives them.
 *
 * Three alerts are system alerts: a background job that failed for good
 * (`jobs.failed`), scheduled work that is late or not running
 * (`jobs.not-running`), and email that isn't sending (`email.not-sending`).
 * Each reaches only the people who hold BOTH:
 *
 * - "Receive system alerts" (`receive-system-alerts`), which no preset role
 *   takes, so by default only super admins hold it (by their bypass) and
 *   anyone else only once an owner gives it to their role; and
 * - the permission that opens the screen the alert links to (each kind's
 *   `alsoHolding`), so nobody is sent a link to a screen they can't open:
 *   `manage-background-jobs` for the two job alerts ({@link JOBS_SCREEN}),
 *   the email settings' read for email.
 *
 * A site's own content administrators, who usually hold the Admin role,
 * therefore get none of these unless an owner says so. A holder who loses
 * either permission stops seeing the alerts at once, since both are asked
 * again at read time.
 *
 * Whether the alerts are also emailed is the site's "Email system alerts"
 * setting (`system-alert-emails`), which each emailed kind reports as its
 * site email switch.
 *
 * @module domains/notices/system-alerts
 * @experimental
 */
import { container } from "../../di/container";
import type { MetaService } from "../meta/services/meta-service";

import type { NoticeAudience, NoticeSiteEmail } from "./notice-kinds";
import {
  systemAlertEmailsOn,
  type SystemAlertEmailsReader,
} from "./system-alert-emails";

/**
 * The permission every system alert is addressed to, as stored:
 * `receive-system-alerts`.
 *
 * @experimental
 */
export const SYSTEM_ALERTS_AUDIENCE: NoticeAudience = {
  action: "receive",
  resource: "system-alerts",
};

/**
 * The permission that opens Settings › Background Jobs, as its routes ask it:
 * what the two job alerts' holders must also hold.
 *
 * @experimental
 */
export const JOBS_SCREEN: NoticeAudience = {
  action: "manage",
  resource: "background-jobs",
};

/**
 * Whether a kind's audience is the system alerts': the one answer the
 * recorder's "nobody receives these" warning is asked by.
 *
 * @experimental
 */
export function isSystemAlertsAudience(
  audience: NoticeAudience | undefined
): boolean {
  return (
    audience !== undefined &&
    audience.action === SYSTEM_ALERTS_AUDIENCE.action &&
    audience.resource === SYSTEM_ALERTS_AUDIENCE.resource
  );
}

/**
 * How often an install says that nobody receives a system alert, at most,
 * for each kind: an alert that finds no one may be reported on every pass of
 * the jobs and every read of an Inbox, and one line an hour is enough to be
 * acted on, while another kind finding no one is news of its own.
 */
const NOBODY_RECEIVES_WARN_EVERY_MS = 60 * 60 * 1000;

/**
 * What an install says when a system alert reaches nobody: one warning per
 * kind, at most once an hour each, naming what to give. Called with how many
 * people hold "Receive system alerts" (`holders`) and the screen the alert
 * links to (`screen`, the kind's `alsoHolding`). Where nobody holds the
 * permission, it names the permission; where people hold it but none can
 * open the screen, it names the screen's permission instead, since giving
 * "Receive system alerts" to more roles would not help. Each notices service
 * keeps its own, so each install says it for itself.
 *
 * @experimental
 */
export function nobodyReceivesWarning(
  logger:
    | { warn(message: string, context?: Record<string, unknown>): void }
    | undefined
): (kind: string, holders: number, screen?: NoticeAudience) => void {
  const warnedAt = new Map<string, number>();
  return (kind, holders, screen) => {
    const now = Date.now();
    const last = warnedAt.get(kind);
    if (last !== undefined && now - last < NOBODY_RECEIVES_WARN_EVERY_MS) {
      return;
    }
    warnedAt.set(kind, now);
    logger?.warn(
      holders === 0 || screen === undefined
        ? 'No one receives system alerts; give "Receive system alerts" to a role.'
        : `No one receives this system alert: the people with "Receive system alerts" can't open its screen; give them "${screen.action}-${screen.resource}" too.`,
      { kind }
    );
  };
}

/**
 * The system alerts' site email switch: off while the "Email system alerts"
 * setting is off or `NEXTLY_SYSTEM_ALERT_EMAILS=off` is set, on otherwise.
 * Where the setting can't be read (no store registered, or a failed read),
 * it reads as its default, on; the environment's `off` is asked first and
 * needs no read, so a staging site's override always holds.
 *
 * @experimental
 */
export async function systemAlertSiteEmail(): Promise<NoticeSiteEmail> {
  const meta: SystemAlertEmailsReader = container.has("metaService")
    ? container.get<MetaService>("metaService")
    : { getEntry: () => Promise.resolve({ present: false }) };
  try {
    return (await systemAlertEmailsOn(meta, process.env)) ? "on" : "off";
  } catch {
    return "on";
  }
}
