/**
 * A security row written with the change's transaction (`{ tx }`) commits and
 * rolls back with that change, whoever the actor; one written without is
 * written as it always was.
 *
 * The case that separates the two is a row naming no account. Without a
 * transaction, PostgreSQL and MySQL write it straight to the pool, on a
 * connection of its own, so it outlived the rollback of a change it was
 * written for. Handed the change's transaction, it is part of the change. A
 * failed sign-in, which hands none, keeps its row though its request fails.
 *
 * Also recorded here, as it stands: what a row that cannot be stored does to
 * the change it joined. PostgreSQL and SQLite commit the change without the
 * row; MySQL's join is flat, so the failure takes the change with it.
 */
import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { buildAuthRouterDeps } from "../../../auth/handlers/deps-bridge";
import { handleLogin } from "../../../auth/handlers/login";
import { getDialectTables } from "../../../database/index";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { buildAuditLogWriter, type AuditEvent } from "../audit-log-writer";

import { makeUser, securityRows } from "./security-rows-fixture";

const ORIGIN = "http://localhost:3000";

let handle: TestNextly | undefined;
afterEach(async () => {
  await handle?.destroy();
  handle = undefined;
});

interface TxDb {
  insert: (table: unknown) => { values: (row: unknown) => Promise<unknown> };
  select: (fields: unknown) => {
    from: (table: unknown) => {
      where: (cond: unknown) => Promise<Array<Record<string, unknown>>>;
    };
  };
  transaction: <T>(work: (tx: TxDb) => Promise<T>) => Promise<T>;
}

function db(): TxDb {
  return handle!.adapter.getDrizzle() as unknown as TxDb;
}

/**
 * Run `work` in a transaction as a service does (`withTransaction`): the
 * adapter's on SQLite, whose Drizzle handle refuses async work, and the
 * Drizzle handle's elsewhere.
 */
function inTransaction<T>(
  dialect: TestDialect,
  work: (tx: TxDb) => Promise<T>
): Promise<T> {
  if (dialect === "sqlite") {
    return handle!.adapter.transaction(() => work(db()));
  }
  return db().transaction(work);
}

function writer() {
  return buildAuditLogWriter(
    handle!.getService as unknown as (name: string) => unknown
  );
}

/** A row naming no account: trusted server code's. */
const CORE_ROW: AuditEvent = {
  kind: "role-assigned",
  actorKind: "core",
  metadata: { roleId: "r", role: "desk-editor" },
};

/** Rows of `CORE_ROW`'s kind. */
async function stored(): Promise<number> {
  return (await securityRows(handle!, ["role-assigned"])).length;
}

/** A change of state the transaction makes: a role row. */
async function change(tx: TxDb): Promise<string> {
  const id = randomUUID();
  await tx.insert(getDialectTables().roles).values({
    id,
    name: `role-${id}`,
    slug: `role-${id}`,
    level: 10,
    isSystem: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return id;
}

async function changeStands(id: string): Promise<boolean> {
  const { roles } = getDialectTables();
  return (
    (await db().select({ id: roles.id }).from(roles).where(eq(roles.id, id)))
      .length > 0
  );
}

describe.each(getConfiguredTestDialects())(
  "a security row and the change's transaction (%s)",
  dialect => {
    it("rolls back with the change it joined, though it names no account", async () => {
      handle = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
      let made = "";

      await expect(
        inTransaction(dialect, async tx => {
          made = await change(tx);
          await writer().write(CORE_ROW, { tx });
          throw new Error("rolled back on purpose");
        })
      ).rejects.toThrow("rolled back on purpose");

      expect(await changeStands(made)).toBe(false);
      expect(await stored()).toBe(0);

      // The control: committed, the same write is stored with the change.
      await inTransaction(dialect, async tx => {
        made = await change(tx);
        await writer().write(CORE_ROW, { tx });
      });
      expect(await changeStands(made)).toBe(true);
      expect(await stored()).toBe(1);
    });

    it("still keeps a failed sign-in's row, written with no transaction, though its request fails", async () => {
      handle = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
      await makeUser(handle, "owner@example.com");
      const deps = buildAuthRouterDeps(
        handle.getService as unknown as (name: string) => unknown
      );

      const res = await handleLogin(
        new Request(`${ORIGIN}/admin/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: ORIGIN,
            cookie: "nextly_csrf=tok",
          },
          body: JSON.stringify({
            csrfToken: "tok",
            email: "owner@example.com",
            password: "Wr0ng-P@ssw0rd!",
          }),
        }),
        deps
      );

      expect(res.status).toBe(401);
      expect(
        (await securityRows(handle, ["login-failed"])).map(row => row.kind)
      ).toEqual(["login-failed"]);
    });

    it("leaves the change as each dialect's join does when the row cannot be stored", async () => {
      handle = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
      let made = "";

      // The table moved aside, so the database refuses the row's insert.
      await handle.adapter.executeQuery(
        "ALTER TABLE audit_log RENAME TO audit_log_aside"
      );
      let outcome: unknown;
      try {
        outcome = await inTransaction(dialect, async tx => {
          made = await change(tx);
          await writer().write(CORE_ROW, { tx });
        }).then(
          () => "committed",
          (error: unknown) => error
        );
      } finally {
        await handle.adapter.executeQuery(
          "ALTER TABLE audit_log_aside RENAME TO audit_log"
        );
      }

      // The writer never throws; MySQL's flat join fails the change at its
      // commit, while PostgreSQL's savepoint and SQLite's keep it.
      if (dialect === "mysql") {
        expect(outcome).toBeInstanceOf(Error);
        expect(await changeStands(made)).toBe(false);
      } else {
        expect(outcome).toBe("committed");
        expect(await changeStands(made)).toBe(true);
      }
      expect(await stored()).toBe(0);
    });
  }
);
