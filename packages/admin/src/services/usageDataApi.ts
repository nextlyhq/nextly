/**
 * Usage Data API Service
 *
 * The site's "Share anonymous usage data" switch, read and changed through
 * `/usage-data`. The server answers only a signed-in person: reading asks
 * `read-settings`, changing asks `update-settings`, and a change is refused
 * while a server variable locks the switch.
 *
 * @module services/usageDataApi
 * @experimental
 */

import { fetcher } from "../lib/api/fetcher";
import type { MutationResponse } from "../lib/api/response-types";
import type { UsageDataLock } from "../lib/auth/setup-status";

/** How the switch reads: the stored choice, and the variable locking it. */
export interface UsageDataRecord {
  /** The stored choice; while locked the site sends nothing whatever it says. */
  enabled: boolean;
  /** The server variable locking the switch off, or null. */
  lockedBy: UsageDataLock | null;
  /** When the switch last changed, or null while it was never set. */
  changedAt: string | null;
  /** How it last changed: in Settings, or by the first administrator. */
  via: "settings" | "first-admin" | "first-admin-headless" | null;
}

/** Read the switch. */
export async function getUsageData(): Promise<UsageDataRecord> {
  return fetcher<UsageDataRecord>(
    `/usage-data`,
    {
      cache: "no-store",
    },
    true
  );
}

/**
 * The usage data notice owed to the person signed in: the site notice version
 * they have not dismissed yet, or null when none is owed. Asked only of
 * someone who may change general settings; the server refuses anyone else.
 */
export interface UsageNoticeRecord {
  version: number | null;
}

/** Read the notice owed to the person signed in. */
export async function getUsageNotice(): Promise<UsageNoticeRecord> {
  return fetcher<UsageNoticeRecord>(
    `/usage-data/notice`,
    {
      cache: "no-store",
    },
    true
  );
}

/**
 * Keep that the person signed in has seen notice `version`, answering what is
 * owed to them afterwards.
 */
export async function dismissUsageNotice(
  version: number
): Promise<UsageNoticeRecord> {
  const result = await fetcher<MutationResponse<UsageNoticeRecord>>(
    `/usage-data/notice/dismiss`,
    {
      method: "POST",
      body: JSON.stringify({ version }),
    },
    true
  );
  return result.item;
}

/** Turn the switch on or off, answering how it reads afterwards. */
export async function updateUsageData(data: {
  enabled: boolean;
}): Promise<UsageDataRecord> {
  const result = await fetcher<MutationResponse<UsageDataRecord>>(
    `/usage-data`,
    {
      method: "PATCH",
      body: JSON.stringify(data),
    },
    true
  );
  return result.item;
}
