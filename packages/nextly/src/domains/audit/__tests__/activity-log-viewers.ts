/**
 * The people the Activity log's access tests read the log as: a signed-in
 * session, and a person holding one of the seeded preset roles.
 *
 * @module domains/audit/__tests__/activity-log-viewers
 */
import { randomUUID } from "node:crypto";

import { expect } from "vitest";

import type { AuthContext } from "../../../auth/middleware";
import { getDialectTables } from "../../../database/index";
import type { TestNextly } from "../../../plugins/test-nextly";
import type { ReadCaller } from "../../../services/dashboard/readable-resources";
import { ServiceContainer } from "../../../services/index";

/** A signed-in person, as a route's authentication hands them over. */
export const session = (userId: string): AuthContext => ({
  userId,
  permissions: [],
  roles: [],
  authMethod: "session",
});

/** The same person, as the content read rules take them. */
export const readerOf = (userId: string): ReadCaller => ({
  user: { id: userId, roles: [] },
});

interface Inserts {
  insert(table: unknown): { values(row: unknown): Promise<unknown> };
}

/**
 * An active person holding the seeded preset role `slug`, and nothing else.
 * The boot must have seeded the presets (`seedPublic`).
 */
export async function presetHolder(
  t: TestNextly,
  slug: string
): Promise<string> {
  const id = `al-${slug}-${randomUUID().slice(0, 8)}`;
  const tables = getDialectTables(t.adapter.dialect);
  const db = t.adapter.getDrizzle() as unknown as Inserts;
  const now = new Date();
  await db.insert(tables.users).values({
    id,
    email: `${id}@example.test`,
    name: id,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  const role = await new ServiceContainer(t.adapter).roles.findRoleIdBySlug(
    slug
  );
  expect(role, `the ${slug} preset was seeded`).not.toBeNull();
  await db.insert(tables.userRoles).values({
    id: randomUUID(),
    userId: id,
    roleId: String(role?.id),
    createdAt: now,
  });
  return id;
}
