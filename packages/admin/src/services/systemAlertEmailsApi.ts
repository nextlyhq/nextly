/**
 * System Alert Emails API Service
 *
 * The site's "Email system alerts" setting, read and changed through
 * `/jobs/alert-emails`. The server answers only a signed-in person who holds
 * "Receive system alerts" and may manage background jobs, and refuses a
 * change while `NEXTLY_SYSTEM_ALERT_EMAILS=off` holds the emails off.
 *
 * @module services/systemAlertEmailsApi
 * @experimental
 */

import { fetcher } from "../lib/api/fetcher";
import type { MutationResponse } from "../lib/api/response-types";

/** How the setting reads. */
export interface SystemAlertEmailsRecord {
  /** Whether the emails go now: the setting, unless the variable holds them off. */
  enabled: boolean;
  /** The stored setting; on where nobody has changed it. */
  setting: boolean;
  /** The variable holding the emails off where the site is deployed, or null. */
  lockedBy: "NEXTLY_SYSTEM_ALERT_EMAILS" | null;
  /** When the setting last changed, or null while it never has. */
  changedAt: string | null;
}

/** Read the setting. */
export async function getSystemAlertEmails(): Promise<SystemAlertEmailsRecord> {
  return fetcher<SystemAlertEmailsRecord>(
    `/jobs/alert-emails`,
    { cache: "no-store" },
    true
  );
}

/** Turn the setting on or off, answering how it reads afterwards. */
export async function updateSystemAlertEmails(data: {
  enabled: boolean;
}): Promise<SystemAlertEmailsRecord> {
  const result = await fetcher<MutationResponse<SystemAlertEmailsRecord>>(
    `/jobs/alert-emails`,
    { method: "PATCH", body: JSON.stringify(data) },
    true
  );
  return result.item;
}
