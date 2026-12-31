/**
 * Reading the security log's rows back, and making the REST calls that write
 * them, for the suites that hold role changes and API key changes to the rows
 * they record.
 *
 * Rows are read through Drizzle on the dialect's own `audit_log` table, with
 * `metadata` decoded: it is a JSON column on PostgreSQL and MySQL and text on
 * SQLite.
 *
 * @module domains/audit/__tests__/security-rows-fixture
 */
import { randomUUID } from "node:crypto";

import { asc, inArray } from "drizzle-orm";
import { expect } from "vitest";

import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { getDialectTables } from "../../../database/index";
import type { TestNextly } from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { runReadsInTransaction } from "../../../shared/lib/read-transaction-scope";
import { sanitizeConfig } from "../../../shared/types/config";

/** One security row, as the suites assert on it. */
export interface SecurityRow {
  kind: string;
  actorKind: string;
  actorUserId: string | null;
  targetUserId: string | null;
  metadata: Record<string, unknown> | null;
  /** Every stored column, for scanning a row for a value it must not hold. */
  raw: Record<string, unknown>;
}

interface SelectAllDb {
  select: () => {
    from: (table: unknown) => {
      where: (condition: unknown) => {
        orderBy: (...order: unknown[]) => Promise<Record<string, unknown>[]>;
      };
    };
  };
}

/**
 * The rows of these kinds, in the order `kinds` lists them, then by the role
 * or key they name. Not by time: SQLite stores whole seconds, so rows written
 * in one second tie.
 */
export async function securityRows(
  t: TestNextly,
  kinds: readonly string[]
): Promise<SecurityRow[]> {
  const { auditLog } = getDialectTables();
  const db = t.adapter.getDrizzle() as unknown as SelectAllDb;
  const rows = await db
    .select()
    .from(auditLog)
    .where(inArray(auditLog.kind, [...kinds]))
    .orderBy(asc(auditLog.createdAt));
  const decoded = rows.map(row => ({
    kind: String(row.kind),
    actorKind: String(row.actorKind),
    actorUserId: row.actorUserId == null ? null : String(row.actorUserId),
    targetUserId: row.targetUserId == null ? null : String(row.targetUserId),
    metadata:
      typeof row.metadata === "string"
        ? (JSON.parse(row.metadata) as Record<string, unknown>)
        : ((row.metadata as Record<string, unknown> | null) ?? null),
    raw: row,
  }));
  const subject = (row: SecurityRow) =>
    String(row.metadata?.role ?? row.metadata?.name ?? "");
  return decoded.sort(
    (a, b) =>
      kinds.indexOf(a.kind) - kinds.indexOf(b.kind) ||
      subject(a).localeCompare(subject(b))
  );
}

/** A session cookie for `userId`, as the admin's requests carry one. */
export async function sessionCookie(userId: string): Promise<string> {
  const token = await signAccessToken(
    buildClaims({
      userId,
      email: `${userId}@example.com`,
      name: userId,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  return `nextly_session=${token}`;
}

/** Who a REST call is made as: a session, or a key in its header. */
export type RestCaller = { session: string } | { key: string };

/** One REST call through the route handler, as an app's `/api` route makes it. */
export async function rest(
  caller: RestCaller,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string[],
  body?: Record<string, unknown>
): Promise<Response> {
  const handlers = createDynamicHandlers({
    config: sanitizeConfig({ collections: [] }),
  });
  const credentials: Record<string, string> =
    "key" in caller
      ? { authorization: `Bearer ${caller.key}` }
      : {
          cookie: await sessionCookie(caller.session),
          // The admin's own origin, as its pages name it: a session's write
          // naming none is refused before it runs.
          origin: "http://localhost",
        };
  const req = new Request(`http://localhost/api/${path.join("/")}`, {
    method,
    headers: {
      ...credentials,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const ctx = { params: Promise.resolve({ params: path }) };
  return handlers[method](req, ctx);
}

interface InsertDb {
  insert: (table: unknown) => { values: (row: unknown) => Promise<unknown> };
}

/**
 * An active account made through the Direct API. The install's first one is
 * made super-admin by its creation.
 */
export async function makeUser(t: TestNextly, email: string): Promise<string> {
  const users = (
    t.nextly as unknown as {
      users: {
        create: (a: {
          data: Record<string, unknown>;
        }) => Promise<{ item: { id: string } }>;
      };
    }
  ).users;
  const created = await users.create({
    data: { email, password: "Str0ng-P@ssw0rd!", name: email, isActive: true },
  });
  return String(created.item.id);
}

/** A role with no permissions or inheritance, named by `slug`. */
export async function makeRole(t: TestNextly, slug: string): Promise<string> {
  const id = randomUUID();
  await (t.adapter.getDrizzle() as unknown as InsertDb)
    .insert(getDialectTables().roles)
    .values({
      id,
      name: slug,
      slug,
      level: 10,
      isSystem: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  return id;
}

/**
 * Make a change inside a transaction that then rolls back, with the services'
 * reads routed to it as they are for work nested in a caller's transaction:
 * otherwise a read on another connection could not see what the transaction
 * wrote. SQLite's adapter hands the error back wrapped, so it is matched by
 * its message.
 */
export async function rolledBack(
  t: TestNextly,
  work: () => Promise<unknown>
): Promise<void> {
  await expect(
    t.adapter.transaction(tx =>
      runReadsInTransaction(tx, async () => {
        await work();
        throw new Error("rolled back on purpose");
      })
    )
  ).rejects.toThrow("rolled back on purpose");
}
