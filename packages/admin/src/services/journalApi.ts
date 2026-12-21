/**
 * The schema journal's read, `GET /api/schema/journal`, for the Schema
 * changes page under Builders: the recent schema changes, newest first, a
 * page at a time. Mirrors the route's answer
 * (`packages/nextly/src/api/schema-journal.ts`, its rows from
 * `domains/schema/journal/read-journal.ts`).
 *
 * @module services/journalApi
 */

import { protectedApi } from "@admin/lib/api/protectedApi";

/** What a change was to: a collection, a Single, a field group, or all. */
export type JournalScope =
  | { kind: "collection"; slug: string }
  | { kind: "single"; slug: string }
  | { kind: "component"; slug: string }
  | { kind: "global"; slug?: string }
  | { kind: "fresh-push" };

/** Which way a change came: a Schema Builder save, code, or `db:sync`. */
export type JournalEvent = "ui_save" | "dev_push" | "db_sync";

/**
 * Who made a change: a person, or an API key by its maker. `standing` is what
 * the read of users found: the person (`name` null where they set none), no
 * one by that id (`deleted`), or nothing, the read having failed (`unknown`).
 */
export interface JournalAppliedBy {
  kind: "person" | "apiKey";
  name: string | null;
  standing: "found" | "deleted" | "unknown";
}

export interface JournalRow {
  id: string;
  source: "ui" | "code";
  event: JournalEvent;
  /** `interrupted`: still open past the bound System health reads it as running for. */
  status: "in_progress" | "interrupted" | "success" | "failed" | "aborted";
  scope: JournalScope | null;
  /** Null where no request made the change, and on rows from before people were recorded. */
  appliedBy: JournalAppliedBy | null;
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface JournalListResponse {
  rows: JournalRow[];
  hasMore: boolean;
}

interface ListJournalParams {
  limit?: number;
  /**
   * The last change shown's time (ISO 8601). Alone, the next page is the
   * changes started before it; with `beforeId`, the changes after that one.
   */
  before?: string;
  /**
   * The id of the last change shown, sent with its time as `before`: the
   * next page is the changes after it, including the others written in its
   * millisecond, which the time alone would skip.
   */
  beforeId?: string;
}

export const journalApi = {
  // A cursor read answers `{ rows, hasMore }`: it has no total or page count
  // for the list envelope to carry.
  list: (params: ListJournalParams = {}): Promise<JournalListResponse> => {
    const search = new URLSearchParams();
    if (params.limit !== undefined) search.set("limit", String(params.limit));
    if (params.before) search.set("before", params.before);
    if (params.beforeId) search.set("beforeId", params.beforeId);
    const qs = search.toString();
    return protectedApi.get<JournalListResponse>(
      `/schema/journal${qs ? `?${qs}` : ""}`
    );
  },
};
