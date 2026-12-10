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
 * A row that cannot be stored never takes the change with it where the write
 * is not strict, on any dialect: PostgreSQL's savepoint and SQLite's undo the
 * insert alone, and on MySQL the writer sets a savepoint of its own. A strict
 * row (a person's change to people and their access) refuses its change,
 * except where the security log is behind the code, as one deployed before
 * `nextly migrate` ran: that database still gives and takes roles, revokes
 * keys and deletes users.
 */
import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { buildAuthRouterDeps } from "../../../auth/handlers/deps-bridge";
import { handleLogin } from "../../../auth/handlers/login";
import { getDialectTables } from "../../../database/index";
import {
  getNextlyLogger,
  setNextlyLogger,
  type NextlyLogger,
} from "../../../observability/logger";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { buildAuditLogWriter, type AuditEvent } from "../audit-log-writer";

import { ServiceContainer } from "../../../services/index";
import type { ApiKeyService } from "../../auth/services/api-key-service";

import { makeRole, makeUser, securityRows } from "./security-rows-fixture";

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

    it("keeps the change when the row cannot be stored", async () => {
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

      // The writer never throws, and the failed insert is undone alone.
      expect(outcome).toBe("committed");
      expect(await changeStands(made)).toBe(true);
      expect(await stored()).toBe(0);
    });

    it("still gives a role, revokes a key and deletes a user when the security log is behind the code", async () => {
      handle = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
      const admin = await makeUser(handle, "admin@example.com");
      const person = await makeUser(handle, "person@example.com");
      const role = await makeRole(handle, "desk-editor");
      const services = new ServiceContainer(handle.adapter);
      const apiKeys = handle.getService(
        "apiKeyService"
      ) as unknown as ApiKeyService;
      const { meta } = await apiKeys.createApiKey(admin, {
        name: "kept",
        tokenType: "read-only",
        expiresIn: "7d",
      });
      // The log as an install had it before its newest columns: every insert
      // names every column, so each security row now fails. That install had
      // no index over the agent's name either.
      await handle.adapter.executeQuery(
        dialect === "mysql"
          ? "DROP INDEX idx_audit_log_agent_name ON audit_log"
          : "DROP INDEX idx_audit_log_agent_name"
      );
      for (const column of ["approval_decision", "agent_name"]) {
        await handle.adapter.executeQuery(
          `ALTER TABLE audit_log DROP COLUMN ${column}`
        );
      }
      const by = { userId: admin, actor: { type: "user" as const, id: admin } };
      // Each row the writer could not store, as it reports it: the three
      // changes must each have tried to write theirs, not skipped it.
      const failedRows: unknown[] = [];
      const saved = getNextlyLogger();
      const capture: NextlyLogger = {
        error: () => {},
        warn: (...args: unknown[]) => {
          for (const arg of args) {
            const line = arg as { kind?: unknown; eventKind?: unknown };
            if (line?.kind === "audit-log-write-failed") {
              failedRows.push(line.eventKind);
            }
          }
        },
        info: () => {},
        debug: () => {},
      };

      let given: Awaited<
        ReturnType<typeof services.userRoles.assignRoleToUser>
      >;
      setNextlyLogger(capture);
      try {
        given = await services.userRoles.assignRoleToUser(person, role, {
          by,
        });
        await apiKeys.revokeApiKey(meta.id, admin, { allUsers: true });
        await services.users.deleteUser(person, { type: "user", id: admin });
      } finally {
        setNextlyLogger(saved);
      }

      expect(failedRows).toEqual([
        "role-assigned",
        "api-key-revoked",
        "user-deleted",
      ]);

      expect(given.success).toBe(true);
      const keys = await apiKeys.listApiKeys(admin, { allUsers: true });
      expect(keys.map(key => key.isActive)).toEqual([false]);
      const { users } = getDialectTables();
      expect(
        await db()
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, person))
      ).toEqual([]);
      // None of the three was recorded: each row's insert failed and was
      // undone alone. Only the rows written before the columns went stand:
      // the two accounts made and the key's creation. Read by name, as the
      // table no longer has every column the code's own table names.
      const kinds = (
        await handle.adapter.executeQuery<{ kind: string }>(
          "SELECT kind FROM audit_log"
        )
      )
        .map(row => row.kind)
        .sort();
      expect(kinds).toEqual([
        "api-key-created",
        "user-created",
        "user-created",
      ]);
    });

    // A person's change to people and their access commits with its row or
    // not at all: a log behind the code (above) is the one failure that keeps
    // the change. Any other, here a log the database cannot find, refuses it.
    it("refuses giving a role whose row the security log refuses for any other reason", async () => {
      handle = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
      const admin = await makeUser(handle, "admin@example.com");
      const person = await makeUser(handle, "person@example.com");
      const role = await makeRole(handle, "desk-editor");
      const services = new ServiceContainer(handle.adapter);
      const by = { userId: admin, actor: { type: "user" as const, id: admin } };
      await handle.adapter.executeQuery(
        "ALTER TABLE audit_log RENAME TO audit_log_aside"
      );
      let outcome: unknown;
      try {
        outcome = await services.userRoles
          .assignRoleToUser(person, role, { by })
          .then(
            given => (given.success ? "given" : "refused"),
            () => "refused"
          );
      } finally {
        await handle.adapter.executeQuery(
          "ALTER TABLE audit_log_aside RENAME TO audit_log"
        );
      }
      expect(outcome).toBe("refused");
      const { userRoles } = getDialectTables();
      expect(
        await db()
          .select({ id: userRoles.id })
          .from(userRoles)
          .where(eq(userRoles.userId, person))
      ).toEqual([]);
    });
  }
);
