/**
 * A row keeps only the facts its kind declares.
 *
 * A writer that passes a fact its kind does not declare has it dropped, with
 * one warning naming the kind and the fact (never its value), and the row is
 * still written. A declared fact holding a credential is dropped the same
 * way. Held here for the security writer and the settings recorder, each with
 * a stand-in for the database; the integration suite
 * `no-values-in-rows.integration.test.ts` holds every kind to it as stored.
 */
import type { SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The MySQL tables, as a MySQL install's adapter would load them.
vi.mock("../../../database/index", async () => {
  const { auditLog } = await import("../../../schemas/audit/mysql");
  const { users } = await import("../../../schemas/users/mysql");
  return { getDialectTables: () => ({ auditLog, users }) };
});

const warn = vi.hoisted(() => vi.fn());
vi.mock("../../../observability/logger", () => ({
  getNextlyLogger: () => ({ warn, error: vi.fn(), info: vi.fn() }),
}));

const registered = vi.hoisted(() => ({
  logged: [] as unknown[],
}));
vi.mock("../../../di/container", () => ({
  container: {
    get: (name: string) =>
      name === "activityLogService"
        ? {
            logActivity: async (input: unknown) => {
              registered.logged.push(input);
            },
          }
        : undefined,
  },
}));

import { keepDeclaredFacts } from "../activity-types";
import { buildAuditLogWriter } from "../audit-log-writer";
import { recordSettingsActivity } from "../record-settings-activity";

/** A GitHub token's shape: what no row may ever hold. */
const TOKEN = "ghp_0123456789abcdefghijABCDEFGHIJ012345";

/**
 * A writer over a MySQL stand-in whose flow has the caller's transaction
 * open: every row it inserts is kept in `inserted`.
 */
function writerOverStandIn() {
  const inserted: Array<Record<string, unknown>> = [];
  const tx = {
    execute: async (_query: SQL) => [],
    insert: () => ({
      values: async (row: Record<string, unknown>) => {
        inserted.push(row);
      },
    }),
    transaction: async <T>(work: (inner: unknown) => Promise<T>) => work(tx),
  };
  const adapter = {
    dialect: "mysql",
    getCapabilities: () => ({ dialect: "mysql", sharedRowLock: true }),
    transactionOpenInFlow: () => true,
    transactionInFlow: () => ({
      transaction: {},
      undone: () => false,
      runsOn: (executor: unknown) => executor === tx,
    }),
  };
  const writer = buildAuditLogWriter(
    name => (name === "adapter" ? adapter : undefined),
    { secrets: () => ["test-secret"] }
  );
  return { writer, tx, inserted };
}

beforeEach(() => {
  warn.mockClear();
  registered.logged.length = 0;
});

describe("the security writer keeps a row to its kind's facts", () => {
  it("drops a fact its kind does not declare, warns naming the kind, and still writes the row", async () => {
    const { writer, tx, inserted } = writerOverStandIn();
    await writer.write(
      {
        kind: "role-assigned",
        actorKind: "core",
        metadata: { roleId: "r1", role: "editor", note: "a private note" },
      },
      { tx }
    );

    expect(inserted).toHaveLength(1);
    expect(inserted[0]?.kind).toBe("role-assigned");
    expect(inserted[0]?.metadata).toEqual({ roleId: "r1", role: "editor" });
    expect(warn).toHaveBeenCalledWith({
      kind: "activity-fact-dropped",
      trail: "audit",
      activityKind: "role-assigned",
      reason: "undeclared",
      facts: ["note"],
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("a private note");
  });

  it("drops a declared fact holding a credential, and still writes the row", async () => {
    const { writer, tx, inserted } = writerOverStandIn();
    await writer.write(
      {
        kind: "role-assigned",
        actorKind: "core",
        metadata: { roleId: "r1", role: TOKEN },
      },
      { tx }
    );

    expect(inserted[0]?.metadata).toEqual({ roleId: "r1" });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        activityKind: "role-assigned",
        reason: "credential",
        facts: ["role"],
      })
    );
  });

  it("keeps every declared fact, and warns about nothing", async () => {
    // The control: a writer that dropped all metadata would pass the two
    // cases above on what they assert was removed.
    const { writer, tx, inserted } = writerOverStandIn();
    await writer.write(
      {
        kind: "role-assigned",
        actorKind: "core",
        metadata: { roleId: "r1", role: "editor", expiresAt: "2027-01-01" },
      },
      { tx }
    );

    expect(inserted[0]?.metadata).toEqual({
      roleId: "r1",
      role: "editor",
      expiresAt: "2027-01-01",
    });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("the settings recorder keeps a row to its namespace's facts", () => {
  it("drops a fact the namespace does not declare, warns naming it, and still writes the row with its changed fields", async () => {
    await recordSettingsActivity({
      action: "update",
      collection: "email-providers",
      entityId: "p1",
      entityTitle: "Main SMTP",
      changedFields: ["host", "password"],
      metadata: { providerType: "smtp", password: "hunter2-value" },
      actor: { type: "user", id: "u1" },
    });

    expect(registered.logged).toHaveLength(1);
    expect(registered.logged[0]).toMatchObject({
      collection: "email-providers",
      metadata: { providerType: "smtp", changedFields: ["host", "password"] },
    });
    expect(
      (registered.logged[0] as { metadata: Record<string, unknown> }).metadata
    ).not.toHaveProperty("password");
    expect(warn).toHaveBeenCalledWith({
      kind: "activity-fact-dropped",
      trail: "activity",
      activityKind: "email-providers",
      reason: "undeclared",
      facts: ["password"],
    });
  });

  it("keeps no facts, not even the changed field names, on a namespace nothing declares", async () => {
    await recordSettingsActivity({
      action: "update",
      collection: "not-a-namespace",
      entityId: "x",
      entityTitle: "X",
      changedFields: ["a"],
      metadata: { anything: 1 },
      actor: { type: "user", id: "u1" },
    });
    expect(registered.logged[0]).toMatchObject({ metadata: {} });
  });
});

describe("keepDeclaredFacts", () => {
  it("names a dropped fact only when its name is a plain identifier, and counts the rest", () => {
    // A key built from a value (an address used as a key) must not reach the
    // log the row kept it out of.
    keepDeclaredFacts({ "someone@example.com": true, note: 1 }, [], {
      trail: "activity",
      kind: "k",
    });
    expect(warn).toHaveBeenCalledWith({
      kind: "activity-fact-dropped",
      trail: "activity",
      activityKind: "k",
      reason: "undeclared",
      facts: ["note"],
      unnamedFacts: 1,
    });
  });

  it("looks for a credential inside a list or an object fact", () => {
    expect(
      keepDeclaredFacts(
        {
          changedFields: ["title", TOKEN],
          grants: { step: { granted: ["r"] } },
        },
        ["changedFields", "grants"],
        { trail: "activity", kind: "k" }
      )
    ).toEqual({ grants: { step: { granted: ["r"] } } });
  });

  it("stores no metadata for a writer that passed none", () => {
    expect(
      keepDeclaredFacts(undefined, ["a"], { trail: "audit", kind: "k" })
    ).toBeUndefined();
  });
});
