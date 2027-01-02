/**
 * The Content panel's Views as the server answers them: how many drafts and
 * scheduled changes the reader may open, and a page of one View's rows.
 * Each is read as the signed-in person, with their row and field rules.
 *
 * @module services/contentViewsApi
 */
import { protectedApi } from "@admin/lib/api/protectedApi";
import type { ListResponse } from "@admin/lib/api/response-types";

/** The Views the server lists rows for. */
export type ContentViewName = "drafts" | "scheduled" | "recent";

/** A View's number: `atLeast` when the server counted only so far ("99+"). */
export interface ContentViewCount {
  count: number;
  atLeast: boolean;
}

/**
 * The panel's numbers. `scheduled` is null for a reader who may not read
 * releases, who is shown no Scheduled View.
 */
export interface ContentViewCounts {
  drafts: ContentViewCount;
  scheduled: ContentViewCount | null;
}

/**
 * Who saved or changed a document, as the trail recorded them: the fields an
 * activity row carries, so the admin names them by its one rule for an
 * activity actor (`describeActivityActor`).
 */
export interface ContentViewChanger {
  userId: string;
  actorType: string;
  userName: string | null;
  identityErasedAt: string | null;
}

/** One row of a View: a document the reader may read now. */
export interface ContentViewRow {
  kind: "collection" | "single";
  slug: string;
  /** The entry's id; "" for a Single. */
  entryId: string;
  /** The language the row is about; null for the default or only one. */
  locale: string | null;
  title: string;
  status?: string;
  /** The last edit (Drafts), the scheduled time (Scheduled) or the save (Recently edited). */
  at: string;
  by?: ContentViewChanger | null;
  /** What a scheduled release does to it (Scheduled). */
  action?: "publish" | "unpublish";
  /** The release that carries it; null for a document scheduled alone. */
  release?: { id: string; title: string } | null;
  /** The schedule this row is (Scheduled), told apart from the document's others. */
  scheduleId?: string;
}

/** The address of the panel's numbers. */
export const CONTENT_VIEW_COUNTS_PATH = "/content-views/counts";

export const fetchContentViewCounts = (): Promise<ContentViewCounts> =>
  protectedApi.get<ContentViewCounts>(CONTENT_VIEW_COUNTS_PATH);

/**
 * A page of one View's rows. A page past the first is read from the cursor the
 * page before handed back (`meta.nextBefore`).
 */
export const fetchContentViewPage = ({
  view,
  limit,
  before,
}: {
  view: ContentViewName;
  limit: number;
  before?: string;
}): Promise<ListResponse<ContentViewRow>> =>
  protectedApi.get<ListResponse<ContentViewRow>>(
    `/content-views/${view}?${new URLSearchParams({
      limit: String(limit),
      ...(before === undefined ? {} : { before }),
    }).toString()}`
  );
