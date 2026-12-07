/**
 * The Activity log's reads: one page of the log, the filters the reader may
 * use, and one row by its address.
 *
 * Every read needs "View activity log"; the server refuses without it, and
 * answers a row the reader may not see as one that does not exist. Reading
 * the log records nothing.
 *
 * @module services/activityLogApi
 */

import type {
  ActivityLogFilterChoices,
  ActivityLogItem,
  ActivityLogPage,
} from "@admin/components/features/activity-log/activity-log-types";

import { fetcher } from "../lib/api/fetcher";

/** One page of the log, newest first, for the read's own parameters. */
export function listActivityLog(
  params: URLSearchParams
): Promise<ActivityLogPage> {
  const query = params.toString();
  return fetcher<ActivityLogPage>(
    `/activity-log${query ? `?${query}` : ""}`,
    {},
    true
  );
}

/** The filters the reader may use, with their choices. */
export function getActivityLogFilters(): Promise<ActivityLogFilterChoices> {
  return fetcher<ActivityLogFilterChoices>("/activity-log/filters", {}, true);
}

/** One row by its address, `<record>:<id>`. */
export function getActivityLogRow(row: string): Promise<ActivityLogItem> {
  const at = row.indexOf(":");
  const record = row.slice(0, at);
  const id = row.slice(at + 1);
  return fetcher<ActivityLogItem>(
    `/activity-log/${encodeURIComponent(record)}/${encodeURIComponent(id)}`,
    {},
    true
  );
}
