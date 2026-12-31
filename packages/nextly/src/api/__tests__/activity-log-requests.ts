/**
 * Reading the Activity log through its route as a signed-in person, and
 * writing the rows it reads straight into its two tables, for the suites
 * that hold the read to what it answers.
 *
 * Rows are written with the times and ids a case names, so the order a page
 * comes back in is the case's to state. Times are whole seconds: MySQL keeps
 * these columns to the second, and a fraction would be rounded there.
 *
 * @module api/__tests__/activity-log-requests
 */
import { randomUUID } from "node:crypto";

import { getDialectTables } from "../../database/index";
import { sessionCookie } from "../../domains/audit/__tests__/security-rows-fixture";
import type { TestNextly } from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { sanitizeConfig } from "../../shared/types/config";

/** One item of a page, as the route answers it. */
export interface Item {
  id: string;
  record: "activity" | "security";
  at: string;
  type: { id: string; label: string };
  kind: { id: string; label: string };
  what: { action: string; event?: string };
  actor: { kind: string; source: string; words: string };
  target: Record<string, unknown> | null;
  [key: string]: unknown;
}

/** One page of the log, as the route answers it. */
export interface Page {
  items: Item[];
  meta: {
    hasNext: boolean;
    nextBefore?: string;
    incomplete: boolean;
    limit: number;
  };
}

/** A GET through the route handler as `userId`, with `search` as its query. */
export async function get(
  userId: string,
  path: string[],
  search: Record<string, string> = {}
): Promise<Response> {
  const handlers = createDynamicHandlers({
    config: sanitizeConfig({ collections: [] }),
  });
  const query = new URLSearchParams(search).toString();
  const req = new Request(
    `http://localhost/api/${path.join("/")}${query ? `?${query}` : ""}`,
    { method: "GET", headers: { cookie: await sessionCookie(userId) } }
  );
  return handlers.GET(req, { params: Promise.resolve({ params: path }) });
}

/** One page of the log as `userId` reads it, failing on any other answer. */
export async function page(
  userId: string,
  search: Record<string, string> = {}
): Promise<Page> {
  const response = await get(userId, ["activity-log"], search);
  if (response.status !== 200) {
    throw new Error(
      `the log answered ${response.status}: ${await response.text()}`
    );
  }
  return (await response.json()) as Page;
}

/** An instant `seconds` after a fixed start, in whole seconds. */
export const at = (seconds: number): Date =>
  new Date(Date.UTC(2026, 10, 20, 12, 0, 0) + seconds * 1000);

interface Inserts {
  insert(table: unknown): { values(rows: unknown): Promise<unknown> };
}

/** An activity row, with what a case leaves out filled in. */
export type ActivityRowInput = Record<string, unknown> & {
  id?: string;
  createdAt: Date;
};

/** A security row, with what a case leaves out filled in. */
export type SecurityRowInput = Record<string, unknown> & {
  id?: string;
  kind: string;
  createdAt: Date;
};

/** Writes `rows` to the activity log, `metadata` as the column holds it. */
export async function insertActivity(
  t: TestNextly,
  rows: readonly ActivityRowInput[]
): Promise<void> {
  const db = t.adapter.getDrizzle() as unknown as Inserts;
  const table = getDialectTables(t.adapter.dialect).activityLog;
  for (let from = 0; from < rows.length; from += 200) {
    await db.insert(table).values(
      rows.slice(from, from + 200).map(row => ({
        id: randomUUID(),
        userId: "system",
        action: "update",
        collection: "settings",
        ...row,
        metadata:
          row.metadata === undefined || row.metadata === null
            ? null
            : JSON.stringify(row.metadata),
      }))
    );
  }
}

/** Writes `rows` to the security log, `metadata` as the dialect's column holds it. */
export async function insertSecurity(
  t: TestNextly,
  rows: readonly SecurityRowInput[]
): Promise<void> {
  const db = t.adapter.getDrizzle() as unknown as Inserts;
  const table = getDialectTables(t.adapter.dialect).auditLog;
  const encode = (metadata: unknown) =>
    metadata === undefined || metadata === null
      ? null
      : t.adapter.dialect === "sqlite"
        ? JSON.stringify(metadata)
        : metadata;
  for (let from = 0; from < rows.length; from += 200) {
    await db.insert(table).values(
      rows.slice(from, from + 200).map(row => ({
        id: randomUUID(),
        ...row,
        metadata: encode(row.metadata),
      }))
    );
  }
}

/** Empties both of the log's tables, so a case reads its own rows alone. */
export async function emptyTheLog(t: TestNextly): Promise<void> {
  for (const table of ["activity_log", "audit_log"]) {
    await t.adapter.delete(table, {
      and: [{ column: "id", op: "IS NOT NULL" }],
    });
  }
}

/** Every page of the log as `userId` reads it, walked by its cursor. */
export async function walk(
  userId: string,
  search: Record<string, string>,
  between?: () => Promise<void>
): Promise<{ items: Item[]; pages: number }> {
  const items: Item[] = [];
  const seen = new Set<string>();
  let before: string | undefined;
  let pages = 0;
  for (;;) {
    const read = await page(userId, {
      ...search,
      ...(before ? { before } : {}),
    });
    pages += 1;
    items.push(...read.items);
    // A page repeating a row already read is a walk that did not move on:
    // stopped here, so the caller's check that each row came once says so,
    // rather than the walk running on until something else stops it.
    const repeated = read.items.some(item => seen.has(item.id));
    for (const item of read.items) seen.add(item.id);
    if (repeated || !read.meta.hasNext) break;
    before = read.meta.nextBefore;
    if (pages > 500) throw new Error("the walk did not end");
    await between?.();
  }
  return { items, pages };
}
