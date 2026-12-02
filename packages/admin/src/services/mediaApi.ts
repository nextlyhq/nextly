/**
 * Media API Service
 *
 * Service functions for media library operations (upload, fetch, update, delete).
 * Connects to the backend MediaService via Next.js API routes.
 *
 * ## API Integration
 *
 * This client talks to the **gated** `/admin/api/media` endpoints, which the
 * admin's `Path=/admin` session cookie can reach. Every write is checked
 * against a media permission and attributed to the signed-in user server-side,
 * so the client never sends an `uploadedBy`/`createdBy` identity. Public,
 * anonymous reads live separately at `/api/media` (used when serving files);
 * the admin uses the gated surface for everything.
 *
 * ## Architecture
 *
 * ```
 * Frontend (mediaApi.ts)
 *   ↓ HTTP fetch/XMLHttpRequest
 * API Routes (/admin/api/media)
 *   ↓ Function calls
 * MediaService (nextly)
 *   ↓ Database queries
 * PostgreSQL/MySQL/SQLite
 * ```
 *
 * @see nextly/api/media-handlers - Backend API handlers
 */

import { QUERY_STALE_TIME } from "../constants/query";
import { parseApiError } from "../lib/api/parseApiError";
import {
  authFetch,
  readAuthErrorCodeFromText,
  redirectToLogin,
  refreshAccessToken,
} from "../lib/api/refreshInterceptor";
import type { BulkResponse } from "../lib/api/response-types";
import type {
  Media,
  MediaListResponse,
  MediaParams,
  MediaUpdateInput,
  MediaFolder,
  CreateFolderInput,
  UpdateFolderInput,
  FolderResponse,
  FolderContentsResponse,
} from "../types/media";

// The gated admin media surface. The session cookie is scoped to `/admin`, so
// this is the path it authenticates against; the server derives identity and
// enforces media permissions here.
const MEDIA_BASE = "/admin/api/media";

// ============================================================
// Internal fetch helper
// ============================================================

/**
 * Shared fetch wrapper for media API endpoints.
 *
 * The backend now returns canonical respondX bodies (spec §5.1).
 * This helper handles the network/error concerns; each call site decodes
 * the body into the right shape (bare doc, `{ items, meta }`, `{ message,
 * item }`, or `{ message, ...result }`) using the typed helpers below.
 */
export async function mediaFetchJson<T>(
  url: string,
  options?: RequestInit
): Promise<T> {
  const response = await authFetch(url, options);

  if (!response.ok) {
    const json = await response.json().catch(() => null);
    throw parseApiError(json, response.status);
  }

  return (await response.json()) as T;
}

async function mediaFetchVoid(
  url: string,
  options?: RequestInit
): Promise<void> {
  const response = await authFetch(url, options);

  if (!response.ok) {
    const json = await response.json().catch(() => null);
    throw parseApiError(json, response.status);
  }
}

// ============================================================
// Upload (XMLHttpRequest for progress tracking)
// ============================================================

/**
 * Upload a single media file with progress tracking
 *
 * Uses XMLHttpRequest instead of fetch to support upload progress events.
 * FormData is automatically handled by the browser with proper Content-Type header.
 *
 * @param file - File to upload
 * @param onProgress - Progress callback (0-100)
 * @returns Promise resolving to uploaded Media object
 *
 * @throws Error if upload fails or file is invalid
 */
interface XhrUploadResult {
  status: number;
  responseText: string;
}

function uploadMediaOnce(
  formData: FormData,
  onProgress?: (progress: number) => void
): Promise<XhrUploadResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();

    xhr.upload.addEventListener("progress", event => {
      if (event.lengthComputable) {
        const progress = Math.round((event.loaded / event.total) * 100);
        onProgress?.(progress);
      }
    });

    xhr.addEventListener("load", () => {
      resolve({ status: xhr.status, responseText: xhr.responseText });
    });

    xhr.addEventListener("error", () => {
      reject(new Error("Network error during upload"));
    });

    xhr.addEventListener("abort", () => {
      reject(new Error("Upload cancelled"));
    });

    xhr.open("POST", MEDIA_BASE);
    // Send session cookies so the gated endpoint can authenticate the upload.
    xhr.withCredentials = true;
    xhr.send(formData);
  });
}

export async function uploadMedia(
  file: File,
  onProgress?: (progress: number) => void,
  folderId?: string | null
): Promise<Media> {
  const formData = new FormData();
  formData.append("file", file);
  // No `uploadedBy`: the server attributes the upload to the authenticated
  // caller from the session, never a client-supplied identity.
  if (folderId) {
    formData.append("folderId", folderId);
  }

  // XMLHttpRequest-based uploads can't route through `authFetch`, so we
  // reproduce its single-retry 401→refresh contract here. Progress events
  // from the first attempt still fire normally.
  let result = await uploadMediaOnce(formData, onProgress);

  if (result.status === 401) {
    const code = readAuthErrorCodeFromText(result.responseText);
    if (code === "TOKEN_EXPIRED") {
      const refresh = await refreshAccessToken();
      if (refresh === "ok") {
        result = await uploadMediaOnce(formData, onProgress);
      } else if (refresh === "auth_failed") {
        redirectToLogin();
      }
      // "transient": the session is still valid server-side, so the original
      // 401 is surfaced below rather than logging the user out.
    } else if (code === "AUTH_REQUIRED" || code === "SESSION_UPGRADED") {
      redirectToLogin();
    }
  }

  if (result.status >= 200 && result.status < 300) {
    // Canonical respondMutation wire shape (spec §5.1):
    // { message, item: Media }.
    try {
      const response = JSON.parse(result.responseText) as {
        item?: Media;
      };
      if (response.item) {
        return response.item;
      }
      throw new Error("Upload succeeded but server returned no item.");
    } catch (err) {
      if (err instanceof Error) throw err;
      throw new Error("Failed to parse server response");
    }
  }

  // Non-2xx: parse the canonical error response and surface it via parseApiError.
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(result.responseText);
  } catch {
    // ignore parse failure — fall through to the generic message
  }
  throw parseApiError(parsed, result.status);
}

// ============================================================
// Media CRUD
// ============================================================

/** The address a list read of `params` asks. */
function mediaListAddress(params: MediaParams): string {
  const queryParams = new URLSearchParams();

  if (params.page) queryParams.set("page", String(params.page));
  if (params.limit) queryParams.set("limit", String(params.limit));
  if (params.search) queryParams.set("search", params.search);
  if (params.type) queryParams.set("type", params.type);
  if (params.sortBy) queryParams.set("sortBy", params.sortBy);
  if (params.sortOrder) queryParams.set("sortOrder", params.sortOrder);
  if (params.folderId) {
    queryParams.set("folderId", params.folderId);
  }
  if (params.view) queryParams.set("view", params.view);
  return `${MEDIA_BASE}?${queryParams.toString()}`;
}

/**
 * A list read started before the screen that shows it is mounted (Media's
 * route starts its first page while the screen's code loads), which that
 * screen's own read of the same address takes instead of asking again.
 */
interface EarlyMediaListRead {
  readonly address: string;
  readonly answer: Promise<MediaListResponse>;
  readonly startedAt: number;
}

let earlyListRead: EarlyMediaListRead | null = null;

/**
 * How long an early read waits to be taken. Long enough for a screen's code
 * on a slow connection, and well inside the time a list answer is kept as
 * fresh, so the screen never draws an answer older than its cache would.
 */
const EARLY_LIST_READ_KEPT_MS = 30_000;

/**
 * When each list address last answered a screen's read (`fetchMedia`), which
 * the screen's cache then holds: the latest few, oldest first, since a search
 * asks a new address for every term. An early read nothing took is not one:
 * the cache never saw it.
 */
const listAnsweredAt = new Map<string, number>();
const LIST_ANSWERS_NOTED = 32;

/** Note that `address` answered now, keeping only the latest few. */
function noteListAnswered(address: string): void {
  listAnsweredAt.delete(address);
  listAnsweredAt.set(address, Date.now());
  if (listAnsweredAt.size <= LIST_ANSWERS_NOTED) return;
  const oldest = listAnsweredAt.keys().next();
  if (oldest.done !== true) listAnsweredAt.delete(oldest.value);
}

/**
 * Start reading the list `params` names ahead of the screen that will ask for
 * it, which takes the answer once (`fetchMedia`). Nothing is started where
 * that address answered the screen within `freshFor` (its cache still holds
 * it and asks nothing), or where the same read is already on its way and not
 * yet past being taken. So a route preloaded on a pointer resting on its link
 * and then clicked sends one read, and one never clicked costs at most one
 * read each time an untaken one lapses. Never throws: a read that fails is
 * asked again by the screen.
 */
export function startMediaListRead(
  params: MediaParams,
  freshFor: number = QUERY_STALE_TIME
): void {
  const address = mediaListAddress(params);
  const now = Date.now();
  const answeredAt = listAnsweredAt.get(address);
  if (answeredAt !== undefined && now - answeredAt < freshFor) return;
  if (
    earlyListRead?.address === address &&
    now - earlyListRead.startedAt < EARLY_LIST_READ_KEPT_MS
  ) {
    return;
  }
  // Sent as is, never through `authFetch`: a route can be preloaded before
  // the admin knows the browser is signed in, and a refusal here must not
  // move the visitor to the sign-in page ahead of the route's guard, which
  // may draw the form in place and keep the address. The screen's own read,
  // after a failure here, refreshes and redirects as every read does.
  const answer = readMediaList(address, params, fetchJsonOnce);
  // Handled here so a read nothing takes never reports an unhandled failure;
  // the screen that takes it sees the failure and asks again.
  answer.catch(() => undefined);
  earlyListRead = { address, answer, startedAt: now };
}

/** The early read of `address`, once, while it is kept; else nothing. */
function takeEarlyListRead(address: string): Promise<MediaListResponse> | null {
  const early = earlyListRead;
  if (early === null || early.address !== address) return null;
  earlyListRead = null;
  return Date.now() - early.startedAt < EARLY_LIST_READ_KEPT_MS
    ? early.answer
    : null;
}

/**
 * Fetch paginated list of media items. A read of the same address started
 * ahead of the screen (`startMediaListRead`) is taken instead, once; if it
 * failed, the list is asked for again.
 */
export async function fetchMedia(
  params: MediaParams = {}
): Promise<MediaListResponse> {
  const address = mediaListAddress(params);
  const early = takeEarlyListRead(address);
  let answer: MediaListResponse | undefined;
  if (early !== null) {
    try {
      answer = await early;
    } catch {
      // Asked again below, as if nothing had been started.
    }
  }
  answer ??= await readMediaList(address, params, mediaFetchJson);
  noteListAnswered(address);
  return answer;
}

/**
 * A JSON read sent once, as is: any refusal, a 401 included, is the caller's
 * failure, with no token refresh and no move to the sign-in page.
 */
async function fetchJsonOnce<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) {
    const json = await response.json().catch(() => null);
    throw parseApiError(json, response.status);
  }
  return (await response.json()) as T;
}

/** Read the list at `address` (`params`'s), through `fetchJson`. */
async function readMediaList(
  address: string,
  params: MediaParams,
  fetchJson: <T>(url: string) => Promise<T>
): Promise<MediaListResponse> {
  // Canonical respondList wire shape (spec §5.1):
  // { items, meta: { total, page, limit, totalPages, hasNext, hasPrev } }.
  const result = await fetchJson<{
    items?: Media[];
    meta?: {
      total: number;
      page: number;
      limit: number;
      totalPages: number;
      hasNext: boolean;
      hasPrev: boolean;
    };
  }>(address);

  return {
    data: result.items || [],
    meta: (result.meta as MediaListResponse["meta"]) || {
      total: 0,
      page: params.page || 1,
      limit: params.limit || 24,
      totalPages: 0,
    },
    success: true,
    statusCode: 200,
    message: "",
  };
}

/**
 * Fetch a single media item by ID
 */
export async function getMediaById(mediaId: string): Promise<Media> {
  // respondDoc returns the bare row.
  return mediaFetchJson<Media>(`${MEDIA_BASE}/${mediaId}`);
}

/**
 * How many media items one read by id names: the server's page of them.
 * More are read a page at a time.
 */
const MEDIA_IDS_PER_READ = 100;

/**
 * Several media items by id, in one request per hundred: each item found,
 * in the order its id was asked; an id with no item readable has none. The
 * same access as reading each item alone.
 */
export async function getMediaByIds(
  mediaIds: readonly string[]
): Promise<Media[]> {
  const found: Media[] = [];
  for (let at = 0; at < mediaIds.length; at += MEDIA_IDS_PER_READ) {
    const query = new URLSearchParams({
      ids: mediaIds.slice(at, at + MEDIA_IDS_PER_READ).join(","),
    });
    const page = await mediaFetchJson<{ items?: Media[] }>(
      `${MEDIA_BASE}?${query.toString()}`
    );
    found.push(...(page.items ?? []));
  }
  return found;
}

/**
 * Update media metadata
 */
export async function updateMedia(
  mediaId: string,
  updates: MediaUpdateInput
): Promise<void> {
  // respondMutation { message, item }; caller does not need the item back.
  await mediaFetchVoid(`${MEDIA_BASE}/${mediaId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(updates),
  });
}

/**
 * Delete a media item
 */
export async function deleteMedia(mediaId: string): Promise<void> {
  // respondAction { message, id }; caller does not need the id back.
  await mediaFetchVoid(`${MEDIA_BASE}/${mediaId}`, { method: "DELETE" });
}

/**
 * Bulk delete multiple media files.
 *
 * Hits `DELETE /admin/api/media/bulk` (server `media-bulk.ts` DELETE handler).
 * Single round-trip; server runs per-id deletes concurrently with full
 * access-control + storage-cleanup pipeline; partial failures returned
 * in `errors[]` with structured `{ id, code, message }`.
 *
 * `items` contains `[{id}, ...]` for the successfully deleted ids
 * (no full record, since the entries are gone).
 *
 * @example
 * ```typescript
 * const result = await bulkDeleteMedia(['m1', 'm2', 'm3']);
 * toast(result.message);
 * if (result.errors.length > 0) {
 *   // each error has { id, code, message } with canonical NextlyErrorCode
 * }
 * ```
 */
export async function bulkDeleteMedia(
  mediaIds: string[]
): Promise<BulkResponse<{ id: string }>> {
  const response = await authFetch(`${MEDIA_BASE}/bulk`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mediaIds }),
  });

  if (!response.ok) {
    const json = await response.json().catch(() => null);
    throw parseApiError(json, response.status);
  }

  return (await response.json()) as BulkResponse<{ id: string }>;
}

// ============================================================
// Folder CRUD
// ============================================================

/**
 * Create a new folder
 */
export async function createFolder(
  input: CreateFolderInput
): Promise<MediaFolder> {
  // respondMutation: { message, item: Folder }. The server sets `createdBy`
  // from the authenticated caller, so the client does not send it.
  const result = await mediaFetchJson<{ item?: MediaFolder }>(
    `${MEDIA_BASE}/folders`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }
  );
  if (!result.item) {
    throw new Error("Failed to create folder");
  }
  return result.item;
}

/**
 * Get folder by ID with breadcrumbs
 */
export async function getFolderById(
  folderId: string
): Promise<FolderResponse["data"]> {
  // respondDoc returns the bare folder row (with breadcrumbs).
  return mediaFetchJson<FolderResponse["data"]>(
    `${MEDIA_BASE}/folders/${folderId}`
  );
}

/**
 * List root folders (folders with no parent)
 */
export async function listRootFolders(): Promise<MediaFolder[]> {
  // respondData { folders: MediaFolder[] } (non-paginated list, named field).
  const result = await mediaFetchJson<{ folders?: MediaFolder[] }>(
    `${MEDIA_BASE}/folders?root=true`
  );
  return result.folders || [];
}

/**
 * List subfolders within a parent folder
 */
export async function listSubfolders(parentId: string): Promise<MediaFolder[]> {
  const result = await mediaFetchJson<{ folders?: MediaFolder[] }>(
    `${MEDIA_BASE}/folders?parentId=${parentId}`
  );
  return result.folders || [];
}

/**
 * Get folder contents (subfolders + media files)
 */
export async function getFolderContents(
  folderId: string | null
): Promise<FolderContentsResponse["data"]> {
  const url = folderId
    ? `${MEDIA_BASE}/folders/${folderId}/contents`
    : `${MEDIA_BASE}/folders/root/contents`;

  // respondData ships the structured contents object bare.
  return mediaFetchJson<FolderContentsResponse["data"]>(url);
}

/**
 * Update folder metadata
 */
export async function updateFolder(
  folderId: string,
  updates: UpdateFolderInput
): Promise<MediaFolder> {
  const result = await mediaFetchJson<{ item?: MediaFolder }>(
    `${MEDIA_BASE}/folders/${folderId}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updates),
    }
  );
  if (!result.item) {
    throw new Error("Failed to update folder");
  }
  return result.item;
}

/**
 * Delete folder
 */
export async function deleteFolder(
  folderId: string,
  deleteContents: boolean = false
): Promise<void> {
  await mediaFetchVoid(
    `${MEDIA_BASE}/folders/${folderId}?deleteContents=${deleteContents}`,
    { method: "DELETE" }
  );
}

/**
 * Move media to a different folder
 */
export async function moveMediaToFolder(
  mediaId: string,
  folderId: string | null
): Promise<Media | null> {
  // respondAction returns { message, id, folderId }; the caller's pre-Phase-4
  // signature returned the moved record; the new endpoint omits it because
  // the admin already has the row in cache. Keep the public signature for
  // backwards compatibility with callers but always resolve to null.
  await mediaFetchVoid(`${MEDIA_BASE}/${mediaId}/move`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ folderId }),
  });
  return null;
}
