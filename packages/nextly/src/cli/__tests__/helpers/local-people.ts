/**
 * People of a test database, as the local owner rule reads them: accounts made at a time the
 * test names, given the super-admin role or any other, deactivated or deleted. Written straight
 * to the tables, as the workflows' step harness writes its people, so a test controls exactly
 * what the rule reads.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { eq } from "drizzle-orm";

import { getDialectTables } from "../../../database/index";
import {
  giveRole,
  superAdminRole,
} from "../../../domains/workflows/__tests__/helpers/step-harness";
import type { TestNextly } from "../../../plugins/test-nextly";
import type { ActingPersonPlace } from "../../local-owner/acting-person";
import { LOCAL_OWNERS_FOLDER } from "../../local-owner/choice-store";

/** The slice of the query builder these writes use. */
interface Writes {
  insert(table: unknown): { values(row: unknown): Promise<unknown> };
  update(table: unknown): {
    set(values: unknown): { where(condition: unknown): Promise<unknown> };
  };
  delete(table: unknown): { where(condition: unknown): Promise<unknown> };
}

const writesOf = (t: TestNextly) => t.adapter.getDrizzle() as unknown as Writes;
const tablesOf = (t: TestNextly) => getDialectTables(t.adapter.dialect);

/** The harness's adapter, as the command line's reads take it. */
export const adapterOf = (t: TestNextly): DrizzleAdapter =>
  t.adapter as unknown as DrizzleAdapter;

/** An active account `id`, `<id>@example.test`, named `name`, made at `createdAt`. */
export async function account(
  t: TestNextly,
  id: string,
  name: string,
  createdAt: Date
): Promise<string> {
  await writesOf(t)
    .insert(tablesOf(t).users)
    .values({
      id,
      email: `${id}@example.test`,
      name,
      isActive: true,
      createdAt,
      updatedAt: createdAt,
    });
  return `${id}@example.test`;
}

/** Makes `userId` a super-admin, until `expiresAt` when given. */
export async function makeSuperAdmin(
  t: TestNextly,
  userId: string,
  expiresAt?: Date
): Promise<void> {
  await giveRole(t, userId, await superAdminRole(t), expiresAt);
}

/** Deactivates `userId`, as the admin's deactivation writes it. */
export async function deactivate(t: TestNextly, userId: string): Promise<void> {
  const { users } = tablesOf(t);
  await writesOf(t)
    .update(users)
    .set({ isActive: false, deactivatedAt: new Date() })
    .where(eq(users.id, userId));
}

/** Deletes `userId` and their role assignments. */
export async function deleteAccount(
  t: TestNextly,
  userId: string
): Promise<void> {
  const { users, userRoles } = tablesOf(t);
  await writesOf(t).delete(userRoles).where(eq(userRoles.userId, userId));
  await writesOf(t).delete(users).where(eq(users.id, userId));
}

/** A place of its own: a new project folder, and a record of choices in a new settings folder. */
export function newPlace(command = "workflow:stranded"): ActingPersonPlace {
  const home = mkdtempSync(join(tmpdir(), "nextly-local-owner-"));
  return {
    projectFolder: home,
    database: { target: "localhost:5432/site", dialect: "PostgreSQL" },
    ownersFolder: join(home, "settings", LOCAL_OWNERS_FOLDER),
    command,
  };
}

/** Times a minute apart, in order: the earliest first. */
export const minute = (n: number): Date =>
  new Date(Date.UTC(2026, 0, 1, 9, n, 0));
