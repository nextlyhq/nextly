/**
 * The alert an API key's owner and every super admin are given as the key
 * nears its expiry: 14 days before, again 3 days before, and once it has
 * expired.
 *
 * One alert per key and person, all through the key's life: the stage it has
 * reached is part of its snapshot, so reaching the next stage is a changed
 * repeat (new text, back on top, unread again) and the same stage seen by a
 * later check is an identical one, which changes nothing. The number of days
 * it names is counted from the key's expiry when the alert is shown, so the
 * text stays true between checks without each check rewriting it.
 *
 * Fixed once the key is over as a problem: revoked, gone, without an expiry,
 * or expiring more than 14 days away. Revoking a key says so itself; the
 * regular check and this kind's `resolve` close the rest
 * (`apiKeysNoLongerExpiring`), by the one rule both ask.
 *
 * Registered by the auth registration (`register-auth`); recorded by the
 * regular check in `api-key-expiry-alerts`.
 *
 * @module domains/auth/api-key-expiry-notice
 */
import { z } from "zod";

import { container } from "../../di/container";
import { isSuperAdmin } from "../../services/lib/permissions";
import { userIdMatchFor } from "../../services/lib/user-id-match";
import { dbTimestampToInstant } from "../../shared/lib/date-formatting";
import {
  defineNoticeKind,
  type NoticeText,
  type NoticeToJudge,
  type OperationalNoticeKind,
} from "../notices/notice-kinds";
import type { VersionsDbApi } from "../versions/db-api";

/** The keys table, as the adapter names it. */
export const API_KEYS_TABLE = "api_keys";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long before its expiry a key is first reported. */
export const FIRST_MARK_MS = 14 * DAY_MS;

/** How long before its expiry a key is reported again. */
const SECOND_MARK_MS = 3 * DAY_MS;

/** How far a key has come towards its expiry, as the alert reports it. */
export type ApiKeyExpiryStage = "14-days" | "3-days" | "expired";

/**
 * The stage a key expiring at `expiresAt` has reached at `now`, or `null`
 * while it is more than 14 days away.
 */
export function expiryStage(
  expiresAt: Date,
  now: Date
): ApiKeyExpiryStage | null {
  const left = expiresAt.getTime() - now.getTime();
  if (left <= 0) return "expired";
  if (left <= SECOND_MARK_MS) return "3-days";
  if (left <= FIRST_MARK_MS) return "14-days";
  return null;
}

/** What the alert keeps of its key, so it still reads once the key is gone. */
const expiryData = z.object({
  name: z.string(),
  /** The key's expiry, as an ISO string. */
  expiresAt: z.string(),
  stage: z.enum(["14-days", "3-days", "expired"]),
});

export type ApiKeyExpiryNoticeData = z.infer<typeof expiryData>;

/**
 * The alert's text at `now`. The days are counted up from what is left, so a
 * key two and a half days away says 3 days, and a key past its expiry says it
 * expired whatever stage was last recorded, since the text is read later
 * than the check that recorded it.
 */
export function apiKeyExpiryWords(
  data: ApiKeyExpiryNoticeData,
  now: Date
): NoticeText {
  const left = new Date(data.expiresAt).getTime() - now.getTime();
  if (data.stage === "expired" || left <= 0) {
    return { title: `API key “${data.name}” expired` };
  }
  const days = Math.ceil(left / DAY_MS);
  return {
    title: `API key “${data.name}” expires in ${days} ${days === 1 ? "day" : "days"}`,
  };
}

/** A key's page in the admin, as a path: the id encoded as one segment. */
function apiKeyAdminPath(id: string): string {
  return `/admin/settings/api-keys/edit/${encodeURIComponent(id)}`;
}

/** The adapter's reads, and the dialect they run on. */
type KeysReader = Pick<VersionsDbApi, "select"> & { dialect?: string };

/** The adapter's reads, when the install has one. */
function keysReader(): KeysReader | undefined {
  return container.has("adapter")
    ? container.get<KeysReader>("adapter")
    : undefined;
}

/**
 * The keys that still exist, each with its page in the admin: one read for a
 * page of alerts. A key deleted since has none, and its alert says so.
 */
async function apiKeyNoticeLinks(
  ids: readonly string[]
): Promise<Map<string, string>> {
  const db = keysReader();
  if (ids.length === 0 || db === undefined) return new Map();
  const rows = await db.select<{ id: string }>(API_KEYS_TABLE, {
    columns: ["id"],
    where: { and: [{ column: "id", op: "IN", value: [...ids] }] },
  });
  return new Map(rows.map(row => [row.id, apiKeyAdminPath(row.id)]));
}

/**
 * A stored timestamp as the instant it names, through the shared reading of a
 * database timestamp, or `null` for none or an invalid one. A value that is
 * not already a date (a driver handing back a number or a string) is read as
 * one first.
 */
export function storedInstant(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  return dbTimestampToInstant(
    value instanceof Date ? value : new Date(value as string | number)
  );
}

/** A stored boolean: MySQL and SQLite answer a boolean column as 1 or 0. */
export function isStoredTrue(value: unknown): boolean {
  return value === true || value === 1;
}

/** Ids per statement: SQLite's lowest per-statement parameter limit is 999. */
const ID_CHUNK = 500;

/** `ids` in runs of {@link ID_CHUNK}. */
export function idChunks<T>(ids: readonly T[]): T[][] {
  const runs: T[][] = [];
  for (let at = 0; at < ids.length; at += ID_CHUNK) {
    runs.push(ids.slice(at, at + ID_CHUNK));
  }
  return runs;
}

/**
 * Of these keys, the ones whose expiry is no longer a problem at `now`: gone,
 * revoked, without an expiry, or expiring more than 14 days away. A key that
 * has expired is still one: its alert stays open until it is revoked. The one
 * rule both the kind's `resolve` and the regular check ask, so an alert the
 * Inbox shows fixed is the one the check closes. Read a statement per 500
 * keys, however many alerts are open.
 */
export async function apiKeysNoLongerExpiring(
  db: Pick<VersionsDbApi, "select">,
  ids: readonly string[],
  now: Date
): Promise<Set<string>> {
  const still = new Set<string>();
  for (const run of idChunks([...new Set(ids)])) {
    const rows = await db.select<{
      id: string;
      isActive: unknown;
      expiresAt: unknown;
    }>(API_KEYS_TABLE, {
      columns: ["id", "isActive", "expiresAt"],
      where: { and: [{ column: "id", op: "IN", value: run }] },
    });
    for (const row of rows) {
      if (!isStoredTrue(row.isActive)) continue;
      const expiresAt = storedInstant(row.expiresAt);
      if (expiresAt !== null && expiryStage(expiresAt, now) !== null) {
        still.add(String(row.id));
      }
    }
  }
  return new Set(ids.filter(id => !still.has(id)));
}

/**
 * Of these alerts, the ones this person may be told about now: every one for a
 * super admin, and only those about their own keys for anyone else. So a
 * person who stops being a super admin is no longer shown other people's keys,
 * though alerts recorded while they were one stay in their list, withheld.
 */
async function readableByOwnerOrSuperAdmin(
  userId: string,
  notices: readonly NoticeToJudge<ApiKeyExpiryNoticeData>[]
): Promise<Map<string, ApiKeyExpiryNoticeData>> {
  const all = new Map(notices.map(notice => [notice.id, notice.data]));
  if (notices.length === 0 || (await isSuperAdmin(userId))) return all;
  const db = keysReader();
  if (db === undefined) return new Map();
  // A key's row on MySQL may spell its owner's id in another case and still
  // be theirs, as the database compares ids.
  const sameUser = userIdMatchFor(db.dialect);
  const owned = new Set<string>();
  for (const run of idChunks([
    ...new Set(notices.map(notice => notice.subjectId)),
  ])) {
    const rows = await db.select<{ id: unknown; userId: unknown }>(
      API_KEYS_TABLE,
      {
        columns: ["id", "userId"],
        where: { and: [{ column: "id", op: "IN", value: run }] },
      }
    );
    for (const row of rows) {
      if (sameUser(String(row.userId), userId)) owned.add(String(row.id));
    }
  }
  return new Map(
    notices
      .filter(notice => owned.has(notice.subjectId))
      .map(notice => [notice.id, notice.data])
  );
}

export const API_KEY_EXPIRY_NOTICE: OperationalNoticeKind<ApiKeyExpiryNoticeData> =
  defineNoticeKind<ApiKeyExpiryNoticeData>({
    key: "api-keys.expiring",
    // A site problem: an alert, open until the key is dealt with. Not
    // critical: a key nearing its expiry warns ahead of time, so the Inbox
    // button carries no red mark for it.
    intent: "operational",
    critical: false,
    label: "API key expiring",
    subjectType: "api-key",
    data: expiryData,
    render: (data, { subjectGone }) => ({
      ...apiKeyExpiryWords(data, new Date()),
      ...(subjectGone ? { body: "The key has since been deleted." } : {}),
    }),
    link: apiKeyNoticeLinks,
    // Shown to a super admin, and to a key's owner for their own key: a
    // person no longer a super admin keeps the rows, withheld.
    readable: readableByOwnerOrSuperAdmin,
    goneText: "The key has since been deleted.",
    // Fixed once the key is no longer a problem, by the rule the regular
    // check closes alerts by. Without a database to ask, none: an alert is
    // never closed on a guess.
    resolve: async ids => {
      const db = keysReader();
      return db === undefined
        ? new Set<string>()
        : apiKeysNoLongerExpiring(db, ids, new Date());
    },
    // Its defaults: in the app, and by email an hour after the alert if it is
    // still unread. Declared for when notice emails follow each kind's
    // channels; until then nothing emails this kind.
    channels: { inApp: true, email: true, emailTiming: "ifUnread" },
  });
