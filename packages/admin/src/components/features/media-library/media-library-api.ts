/**
 * The media library's own requests, beside the shared media client: the
 * counts beside the folders, where an item is used, a delete that can be
 * undone, and replacing an item's file. All on the gated `/admin/api/media`
 * surface, where the server checks each against the caller's permissions.
 */

import { mediaFetchJson, withFileReason } from "@admin/services/mediaApi";
import type { Media } from "@admin/types/media";

const MEDIA_BASE = "/admin/api/media";

/** The counts beside the folders. */
export interface MediaLibraryCounts {
  all: number;
  missingAltText: number;
  /** Items no document uses; `null` before the usage record exists. */
  unused: number | null;
  /**
   * Whether the usage record covers content written before it existed.
   * Until it does, the Unused view cannot be trusted and says so.
   */
  usageRecorded: boolean;
  /** Items in no folder. */
  root: number;
  /** Each folder's own items, by id; a folder with none is absent. */
  folders: Record<string, number>;
}

/** One field of a document that uses an item. */
export interface MediaUseField {
  path: string;
  /** The languages using it; empty when every language does. */
  locales: string[];
  /**
   * Whether it names the item by its address (rich text, an email
   * template's image), which keeps the old file when the file is replaced.
   */
  byAddress: boolean;
  /** Whether it still shows the file the item had before its last Replace. */
  showsPreviousFile: boolean;
}

/** One document that uses an item, as the reader may read it. */
export interface MediaUse {
  kind: "collection" | "single" | "email-template";
  slug: string;
  documentId: string;
  title: string;
  /** The collection's or Single's name, or "Email templates". */
  owner: string;
  fields: MediaUseField[];
}

/**
 * Where an item is used, as far as it has been read, a page of documents at
 * a time: what the reader may open, and how many more.
 */
export interface MediaUsage {
  items: MediaUse[];
  /** Documents read so far that the reader may not open. */
  hidden: number;
  /** Every document using the item, readable or not, read yet or not. */
  total: number;
  /** Whether more documents follow those read. */
  hasNext: boolean;
  /**
   * Avatars and logos keeping the item's address, which a Replace keeps the
   * previous file for; asked only with the uses by address.
   */
  heldByAddress: number;
  /**
   * Whether the usage record has been built. Until it has, a Replace keeps
   * the previous file whatever the record lists, and an item listing no use
   * may still be used by older content. False when the answer does not say.
   */
  usageRecorded: boolean;
}

/** A delete that can be undone, as the server took it. */
export interface PendingMediaDelete {
  ids: string[];
  /**
   * The items this delete marked itself; the rest of `ids` were already
   * waiting to be deleted by an earlier one, which this delete never takes
   * back.
   */
  marked: string[];
  /**
   * When the first of `ids` is deleted for good, as an ISO instant: an item
   * an earlier delete marked goes at that delete's deadline.
   */
  deleteAfter: string;
  /**
   * When the items this delete marked itself (`marked`) are deleted for
   * good: what its Undo is offered until. `null` when it marked none.
   */
  markedDeleteAfter: string | null;
}

/** What an Undo brought back, and what had already gone. */
export interface UndoneMediaDelete {
  restored: string[];
  gone: string[];
}

/** A request to the gated media surface, through the shared media client. */
function mediaJson<T>(path: string, init?: RequestInit): Promise<T> {
  return mediaFetchJson<T>(`${MEDIA_BASE}${path}`, init);
}

function jsonPost(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

/** Every folder's count and each view's, in one request. */
export function fetchMediaLibraryCounts(): Promise<MediaLibraryCounts> {
  return mediaJson<MediaLibraryCounts>("/counts");
}

/**
 * One page of the documents using an item (`page`, from 1) that the reader
 * may open, how many more on it they may not, and how many in all; with
 * `byAddress`, only those naming it by its address.
 */
export async function fetchMediaUsage(
  mediaId: string,
  options: { byAddress?: boolean; page?: number } = {}
): Promise<MediaUsage> {
  const params = new URLSearchParams();
  if (options.byAddress) params.set("byAddress", "true");
  if (options.page !== undefined && options.page > 1) {
    params.set("page", String(options.page));
  }
  const query = params.size > 0 ? `?${params.toString()}` : "";
  const body = await mediaJson<{
    items: MediaUse[];
    meta?: {
      total?: number;
      hasNext?: boolean;
      /** The page's documents the reader may not open, as one count. */
      hiddenCount?: number;
      heldByAddress?: number;
      usageRecorded?: boolean;
    };
  }>(`/${encodeURIComponent(mediaId)}/usage${query}`);
  const hidden = body.meta?.hiddenCount ?? 0;
  return {
    items: body.items,
    hidden,
    // An answer that does not count them names every one it has.
    total: body.meta?.total ?? body.items.length + hidden,
    hasNext: body.meta?.hasNext === true,
    // Avatars and logos are counted only for the uses by address.
    heldByAddress: body.meta?.heldByAddress ?? 0,
    // Only an answer saying the record is built is taken as built: an answer
    // that says nothing of it may come before the record covers older
    // content, where an item listing no use may still be used.
    usageRecorded: body.meta?.usageRecorded === true,
  };
}

/**
 * Delete items so the delete can be undone for a few seconds: one request,
 * which the server marks whole or not at all, for any selection up to
 * `MEDIA_DELETE_LIMIT` (the page refuses a larger one before asking).
 */
export function deleteMediaLater(
  ids: readonly string[]
): Promise<PendingMediaDelete> {
  return mediaJson<PendingMediaDelete>("/deletions", jsonPost({ ids }));
}

/**
 * Bring back items deleted inside the window: one request. The server judges
 * each item against its own deadline, so it brings back every one still
 * inside its window and names the rest as already gone.
 */
export function undoMediaDelete(
  ids: readonly string[]
): Promise<UndoneMediaDelete> {
  return mediaJson<UndoneMediaDelete>("/deletions/undo", jsonPost({ ids }));
}

/**
 * Replace an item's file, keeping the item; the item as it now is. `limit` is
 * the largest file the server says an upload can send, for a too-large
 * refusal to name.
 */
export async function replaceMediaFile(
  mediaId: string,
  file: File,
  limit?: number
): Promise<Media> {
  const form = new FormData();
  form.append("file", file);
  // A refused file says why, as an upload's refusal does.
  const body = await mediaJson<{ item: Media }>(
    `/${encodeURIComponent(mediaId)}/replace`,
    { method: "POST", body: form }
  ).catch((error: unknown) => {
    throw withFileReason(error, limit, file);
  });
  return body.item;
}
