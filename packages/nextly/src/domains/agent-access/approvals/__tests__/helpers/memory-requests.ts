/**
 * An approval requests table in memory, and a request to hold in it: for unit
 * suites of the service. It answers the conditions the repository writes (`=`,
 * `IN`, `>`, `<=`, `IS NULL`).
 */
import type { HoldRequest } from "../../approval-requests";
import type { ApprovalRequestsDatabase } from "../../requests-repository";

type Row = Record<string, unknown>;
type Condition = {
  column?: string;
  op?: string;
  value?: unknown;
  and?: Condition[];
};

/** snake_case as the writes name a column, camelCase as the reads do. */
const camel = (column: string) =>
  column.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

function matches(row: Row, where: Condition | undefined): boolean {
  if (where === undefined) return true;
  if (where.and !== undefined) return where.and.every(c => matches(row, c));
  const value = row[where.column ?? ""];
  switch (where.op) {
    case "=":
      return value === where.value;
    case "IN":
      return (where.value as unknown[]).includes(value);
    case ">":
      return Number(value) > Number(where.value);
    case "<=":
      return Number(value) <= Number(where.value);
    case "IS NULL":
      return value === null || value === undefined;
    default:
      throw new Error(`unexpected condition ${String(where.op)}`);
  }
}

/**
 * The requests table in memory: it refuses a second row of one dedupe key, as
 * the unique index does.
 */
export function memoryTable(): ApprovalRequestsDatabase & { rows: Row[] } {
  const rows: Row[] = [];
  const camelOf = (data: Row) =>
    Object.fromEntries(
      Object.entries(data).map(([key, value]) => [camel(key), value])
    );
  return {
    rows,
    insert: (_table, data) => {
      const row = camelOf(data);
      if (
        row.dedupeKey !== null &&
        rows.some(other => other.dedupeKey === row.dedupeKey)
      ) {
        return Promise.reject(
          Object.assign(new Error("duplicate"), { code: "23505" })
        );
      }
      rows.push(row);
      return Promise.resolve(undefined as never);
    },
    select: (_table, options) =>
      Promise.resolve(
        rows
          .filter(row => matches(row, options?.where as Condition))
          .map(row => ({ ...row })) as never
      ),
    updateCount: (_table, data, where) => {
      const hit = rows.filter(row => matches(row, where as Condition));
      for (const row of hit) Object.assign(row, camelOf(data));
      return Promise.resolve(hit.length);
    },
    count: (_table, options) =>
      Promise.resolve(
        rows.filter(row => matches(row, options?.where as Condition)).length
      ),
  };
}

/** What an agent's pass asks to hold: one operation that purges 40 posts. */
export const HOLD: HoldRequest = {
  caller: {
    kind: "agent-pass",
    credentialId: "pass-1",
    familyId: "sign-in-1",
    personId: "ada",
    agentName: "Build agent",
    machine: null,
  },
  door: "site",
  environment: "production",
  items: [
    {
      operation: "posts.purge",
      command: ["posts", "purge"],
      input: { older: "2025-01-01" },
      planId: "plan-1",
      fingerprint: "sha256:one",
      level: "critical",
      cannotBeUndone: true,
      group: "cannot-be-undone",
      steps: ["Purge 40 posts"],
      summary: {
        action: "Purge",
        count: 40,
        unit: { one: "post", other: "posts" },
      },
    },
  ],
};
