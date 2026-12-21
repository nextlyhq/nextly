/**
 * Schema journal REST handler. One read-only endpoint that powers the admin's
 * Schema changes page under Builders:
 *
 *   GET /api/schema/journal?limit=20&before=<ISO>&beforeId=<id> -> list
 *     of recent applies in the `nextly_schema_events` table, newest
 *     first, paginated by the last row's `started_at` and id together.
 *
 * Auth: a super-admin, as their actor decides it. Schema applies are
 * admin-level operations, and their audit log is gated the same way: a
 * session is judged by the person's roles, and an API key by its own actor,
 * so only a full-access key whose maker is an active super-admin reads it.
 *
 * Wire shape: `respondData` with body `{ rows, hasMore }`. Pagination is
 * cursor-style (caller passes `before=<ISO>` and `beforeId=<id>`, the last
 * row shown, to "load more"); there is no
 * total count, no page index, and no totalPages, so the canonical
 * `respondList` meta shape would either need sentinel values (`total: -1`,
 * `totalPages: -1`) or be filled in with synthetic data the underlying
 * query never produced. `respondData` matches the cursor semantics; the
 * caller keys off the `hasMore` flag rather than meta.
 *
 * Caching: `private, no-store` so the response never leaks across user
 * sessions in shared caches. `Vary: Cookie` reinforces this for any
 * cooperating intermediary.
 *
 * @module api/schema-journal
 */

import { z } from "zod";

import { isSuperAdmin } from "../auth/access/actor";
import { actorForKey, userIsSuperAdmin } from "../auth/access/resolve-actor";
import { keyCallerHoldsSuperAdmin } from "../auth/authenticated-scope";
import {
  isErrorResponse,
  requireAuthentication,
  type AuthContext,
} from "../auth/middleware";
import { toNextlyAuthError } from "../auth/middleware/to-nextly-error";
import { container, getService } from "../di";
import {
  readJournal,
  type JournalRowApi,
} from "../domains/schema/journal/read-journal";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";

import { respondData } from "./response-shapes";
import { withErrorHandler } from "./with-error-handler";

const PRIVATE_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  Vary: "Cookie",
} as const;

const DEFAULT_LIMIT = 20;
const MIN_LIMIT = 1;
const MAX_LIMIT = 100;

/**
 * A journal row's id as a cursor carries it: the events table keeps ids of
 * at most 36 characters (a UUID), so anything longer names no row.
 */
const CURSOR_ID = z.string().min(1).max(36);

interface AdapterLike {
  dialect: "postgresql" | "mysql" | "sqlite";
  getDrizzle: () => unknown;
}

/**
 * Whether the authenticated caller holds super-admin authority, asked of the
 * one decision's actor: a session by the person's roles, a key by the key's
 * own actor rather than its maker's.
 */
function holdsSuperAdmin(auth: AuthContext): Promise<boolean> {
  if (auth.authMethod === "api-key") {
    const key = actorForKey({
      keyId: auth.apiKeyId ?? "",
      userId: auth.userId,
      grants: auth.grants ?? [],
      roles: auth.roles,
      // Bounded as the key's scope is: the raw flag would outlast the bound.
      superAdmin: keyCallerHoldsSuperAdmin(auth),
    });
    return Promise.resolve(isSuperAdmin(key));
  }
  return userIsSuperAdmin(auth.userId);
}

/**
 * Who made a change, as the page names them. `standing` says what the users
 * read found: the person (`name` null where they never set one), no one by
 * that id (`deleted`), or nothing, the read having failed (`unknown`), which
 * claims no deletion.
 */
interface JournalAuthor {
  kind: "person" | "apiKey";
  name: string | null;
  standing: "found" | "deleted" | "unknown";
}

/** A journal row as the route answers it, its maker named. */
type NamedJournalRow = Omit<JournalRowApi, "appliedBy"> & {
  appliedBy: JournalAuthor | null;
};

/**
 * The users the rows name, by id, every distinct one in a single read of
 * users (`listUsersByIds`, which reads no more than id and name), so a page
 * of rows costs one query however many people it names; none when no row
 * names anyone. `undefined` where the read failed: the journal still answers.
 */
async function usersNamed(
  rows: JournalRowApi[]
): Promise<Map<string, string | null> | undefined> {
  const ids = [
    ...new Set(
      rows.flatMap(row => (row.appliedBy ? [row.appliedBy.userId] : []))
    ),
  ];
  if (ids.length === 0) return new Map();
  try {
    const users = await getService("userService").listUsersByIds(ids);
    return new Map(users.map(user => [user.id, user.name]));
  } catch {
    return undefined;
  }
}

/**
 * Name the people the rows were made by. The ids stay here: the page needs
 * only a name, and whether the person was found.
 */
async function nameAuthors(rows: JournalRowApi[]): Promise<NamedJournalRow[]> {
  const users = await usersNamed(rows);
  const authorOf = (by: NonNullable<JournalRowApi["appliedBy"]>) => {
    if (users === undefined)
      return { kind: by.kind, name: null, standing: "unknown" as const };
    if (!users.has(by.userId))
      return { kind: by.kind, name: null, standing: "deleted" as const };
    return {
      kind: by.kind,
      name: users.get(by.userId) ?? null,
      standing: "found" as const,
    };
  };
  return rows.map(row => ({
    ...row,
    appliedBy: row.appliedBy ? authorOf(row.appliedBy) : null,
  }));
}

async function getAdapter(): Promise<AdapterLike> {
  await getCachedNextly();
  return container.get<AdapterLike>("adapter");
}

/**
 * GET /api/schema/journal
 *
 * Query params:
 *   - limit: number (default 20, clamped to [1, 100]); page size.
 *   - before: ISO 8601 timestamp, the last row shown's time. Alone, it
 *     returns rows whose `startedAt` is strictly older than this value
 *     ("load more" for an older caller); with `beforeId`, it places the
 *     page only when that row is gone.
 *   - beforeId: the id of the last row shown, sent with its time as
 *     `before`; the page is then the rows after that row, by time then id,
 *     so rows sharing its millisecond are not skipped. Optional: a caller
 *     sending `before` alone is answered by time, as before.
 *
 * Response: `{ rows: JournalRow[], hasMore: boolean }` (bare body via
 * `respondData`; cursor semantics, no pagination meta).
 *
 * Errors:
 *   - 400 NEXTLY_VALIDATION when `limit`, `before` or `beforeId` is
 *     malformed, or `beforeId` comes without `before`.
 *   - 401 unauthorized when no session cookie is present.
 *   - 403 NEXTLY_FORBIDDEN when the caller holds no super-admin authority:
 *     a session that is no super-admin's, or any key but a super-admin's
 *     full-access one.
 *   - 500 NEXTLY_INTERNAL when the DB query fails.
 */
export const getSchemaJournal = withErrorHandler(async (req: Request) => {
  const auth = await requireAuthentication(req);
  if (isErrorResponse(auth)) throw toNextlyAuthError(auth);

  if (!(await holdsSuperAdmin(auth))) {
    // Generic forbidden message; the operator detail goes to logs.
    throw NextlyError.forbidden({
      logContext: { reason: "schema-journal-super-admin-required" },
    });
  }

  const { searchParams } = new URL(req.url);

  const limitParam = searchParams.get("limit");
  let limit = DEFAULT_LIMIT;
  if (limitParam !== null) {
    const parsed = Number(limitParam);
    if (!Number.isFinite(parsed) || parsed < MIN_LIMIT || parsed > MAX_LIMIT) {
      throw NextlyError.validation({
        errors: [
          {
            path: "limit",
            code: "out_of_range",
            message: `limit must be a number between ${MIN_LIMIT} and ${MAX_LIMIT}`,
          },
        ],
      });
    }
    limit = Math.floor(parsed);
  }

  const beforeParam = searchParams.get("before");
  let before: string | undefined;
  if (beforeParam !== null) {
    const parsed = new Date(beforeParam);
    if (Number.isNaN(parsed.getTime())) {
      throw NextlyError.validation({
        errors: [
          {
            path: "before",
            code: "invalid_date",
            message: "before must be a valid ISO 8601 timestamp",
          },
        ],
      });
    }
    before = beforeParam;
  }

  // The cursor's second part: only with its first, which places the page
  // should the row it names be gone.
  const beforeIdParam = searchParams.get("beforeId");
  let beforeId: string | undefined;
  if (beforeIdParam !== null) {
    const parsed = CURSOR_ID.safeParse(beforeIdParam);
    if (before === undefined || !parsed.success) {
      throw NextlyError.validation({
        errors: [
          {
            path: "beforeId",
            code: "invalid_cursor",
            message:
              "beforeId must be the id of a journal row, sent with before",
          },
        ],
      });
    }
    beforeId = parsed.data;
  }

  const adapter = await getAdapter();
  const db = adapter.getDrizzle();

  const result = await readJournal({
    db,
    dialect: adapter.dialect,
    limit,
    before,
    beforeId,
  });

  // Bare cursor read, no envelope, with each row's maker named.
  return respondData(
    { rows: await nameAuthors(result.rows), hasMore: result.hasMore },
    { headers: PRIVATE_NO_STORE_HEADERS }
  );
});
