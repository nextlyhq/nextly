/**
 * The Activity log's read stays quick on a large log.
 *
 * Two parts.
 *
 * Every run, on MySQL and SQLite: the plans. A log of 12,000 activity rows and
 * 12,000 security rows is read once for each single filter the read takes,
 * the SQL each read sends is captured (never written here), and the plan the
 * database chooses for it is read after the statistics are current. Each of
 * the two tables must be read through an index, never scanned whole, for
 * every filter: MySQL's plan holds no `ALL` read, SQLite's no `SCAN` without
 * an index.
 *
 * On request (`NEXTLY_ACTIVITY_READ_PERF=1`): the timing, on whichever
 * dialects the run is given. One million activity rows and 200,000 security
 * rows, seeded in the database; on PostgreSQL the first page for each single
 * filter must answer within 500 ms (the median of five reads after one to
 * warm up), through the route, as an owner. Every dialect's times and plans
 * are recorded: a plan may read a table whole where no index can lead (the
 * security record's undeclared kinds, a `NOT IN` over every declared one),
 * which the time it takes is the judge of. It also times 1,000 rows written
 * to each table, with the indexes the read added and without them, and
 * prints both, with the time each index takes to build on the seed: the cost
 * an upgrade of an existing install pays once.
 *
 * With `NEXTLY_ACTIVITY_READ_PERF_PLUGIN_ROWS=1`, four in six security rows
 * are plugins' kinds rather than two, as on a site whose plugins record much
 * of what happens: the security record's target filters read every plugin
 * row as a candidate, so their cost is the one this measures. With
 * `NEXTLY_ACTIVITY_READ_PERF_FILTERS=target`, only the target filters are
 * timed. With `NEXTLY_ACTIVITY_READ_PERF_SEED=rows`, the same mix is written
 * in plain multi-row inserts of 1,000 rows built here, rather than generated
 * in the database: a generated series held in a database with little memory
 * can take more than it has.
 *
 * @module domains/audit/__tests__/activity-read.perf.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";

import type { SqlParam } from "@nextlyhq/adapter-drizzle/types";
import { sql as rawSql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  at,
  emptyTheLog,
  insertActivity,
  insertSecurity,
  page,
} from "../../../api/__tests__/activity-log-requests";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  ACTIVITY_LOG_INDEXES,
  AUDIT_LOG_INDEXES,
} from "../../../schemas/_internal/core-indexes";

type Statement = { sql: string; params: SqlParam[] };
type Doc = Record<string, unknown>;

const PERSON = "perf-person";
const OTHER = "perf-other";
const KEY = "perf-key";

/** The indexes the read added, by name. */
const ADDED_ACTIVITY: string[] = [
  "idx_activity_log_actor_type",
  "idx_activity_log_entry",
  "idx_activity_log_action",
  "idx_activity_log_door",
];
const ADDED_AUDIT: string[] = [
  "idx_audit_log_actor_kind",
  "idx_audit_log_agent_name",
  "idx_audit_log_agent_session",
  "idx_audit_log_door",
];

/** Every single filter the read takes, as the page's address asks it. */
const FILTERS: Record<string, string>[] = [
  {},
  ...["content", "settings", "people", "security", "agents", "data"].map(
    type => ({ type })
  ),
  ...["people", "agents", "keys", "automations", "system"].map(source => ({
    source,
  })),
  { from: at(-86_400).toISOString(), to: at(-3_600).toISOString() },
  { who: `user:${PERSON}` },
  { who: `key:${KEY}` },
  { target: "collection:perf_posts" },
  { target: "entry:perf_posts:entry-7" },
  { target: `user:${OTHER}` },
  { target: "settings:email-providers" },
  { action: "created" },
  { action: "login-failed" },
  { action: "settings" },
  { agent: "Claude Code" },
  { agents: "only" },
  { door: "chat-app" },
  { session: "0b1c2d3e-4f50-4617-8899-aabbccddee07" },
];

/** Records the SQL and parameters of every select the adapter's Drizzle runs. */
function captureSelects(adapter: unknown, sink: Statement[]): () => void {
  const host = adapter as { getDrizzle: (...args: unknown[]) => unknown };
  const original = host.getDrizzle;
  const bound = original.bind(host);
  const wrap = (builder: object): object =>
    new Proxy(builder, {
      get(target, prop, receiver) {
        if (prop === "then") {
          const toSql = (target as { toSQL?: () => Statement }).toSQL;
          if (typeof toSql === "function") sink.push(toSql.call(target));
        }
        const value = Reflect.get(target, prop, receiver) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          const out = (value as (...a: unknown[]) => unknown).apply(
            target,
            args
          );
          return out && typeof out === "object" && "toSQL" in out
            ? wrap(out as object)
            : out;
        };
      },
    });
  host.getDrizzle = (...args: unknown[]) =>
    new Proxy(bound(...args) as object, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver) as unknown;
        if (typeof value !== "function") return value;
        const fn = (value as (...a: unknown[]) => unknown).bind(target);
        return prop === "select" || prop === "selectDistinct"
          ? (...args: unknown[]) => wrap(fn(...args) as object)
          : fn;
      },
    });
  return () => {
    host.getDrizzle = original;
  };
}

/** `value` as an SQL literal, for a statement SQLite explains as written. */
function literal(value: SqlParam): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "1" : "0";
  const text = value instanceof Date ? String(value.getTime()) : String(value);
  return `'${text.replace(/'/g, "''")}'`;
}

/** How `table` is read in `statement`'s plan, when it is read whole. */
async function fullScansIn(
  t: TestNextly,
  dialect: TestDialect,
  statement: Statement,
  table: string
): Promise<string[]> {
  if (dialect === "sqlite") {
    let next = 0;
    const bound = statement.sql.replace(/\?/g, () =>
      literal(statement.params[next++])
    );
    const rows = await (
      t.adapter as unknown as {
        queryStatement: (s: unknown) => Promise<{ detail: string }[]>;
      }
    ).queryStatement(rawSql.raw(`EXPLAIN QUERY PLAN ${bound}`));
    return rows
      .map(row => row.detail)
      .filter(
        detail =>
          new RegExp(`^SCAN "?${table}"?`).test(detail) &&
          !/USING (COVERING )?INDEX/.test(detail)
      );
  }
  if (dialect === "mysql") {
    const rows = await t.adapter.executeQuery<Doc>(
      `EXPLAIN FORMAT=TRADITIONAL ${statement.sql}`,
      statement.params
    );
    return rows
      .filter(row => row.table === table && row.type === "ALL")
      .map(row => `ALL ${String(row.table)}`);
  }
  const rows = await t.adapter.executeQuery<Doc>(
    `EXPLAIN (FORMAT JSON) ${statement.sql}`,
    statement.params
  );
  const raw = rows[0]?.["QUERY PLAN"];
  const text = typeof raw === "string" ? raw : JSON.stringify(raw);
  const scans: string[] = [];
  const walk = (node: Doc) => {
    if (node["Node Type"] === "Seq Scan" && node["Relation Name"] === table) {
      scans.push(`Seq Scan ${table}`);
    }
    for (const child of (node.Plans as Doc[] | undefined) ?? []) walk(child);
  };
  for (const plan of JSON.parse(text) as { Plan: Doc }[]) walk(plan.Plan);
  return scans;
}

/** The plan of `statement` in short lines, for the record of a timed run. */
async function planLines(
  t: TestNextly,
  dialect: TestDialect,
  statement: Statement
): Promise<string[]> {
  if (dialect === "mysql") {
    const rows = await t.adapter.executeQuery<Doc>(
      `EXPLAIN FORMAT=TRADITIONAL ${statement.sql}`,
      statement.params
    );
    return rows.map(
      row =>
        `${String(row.table)} ${String(row.type)} key=${String(row.key)} rows=${String(row.rows)} ${String(row.Extra)}`
    );
  }
  if (dialect === "postgresql") {
    const rows = await t.adapter.executeQuery<Doc>(
      `EXPLAIN ${statement.sql}`,
      statement.params
    );
    return rows.map(row => String(row["QUERY PLAN"]).trim());
  }
  return [];
}

/** The current statistics, so a plan is chosen for the rows as they are. */
async function analyze(t: TestNextly, dialect: TestDialect): Promise<void> {
  for (const table of ["activity_log", "audit_log"]) {
    await t.adapter.executeQuery(
      dialect === "mysql" ? `ANALYZE TABLE ${table}` : `ANALYZE ${table}`
    );
  }
}

/**
 * A seed of `n` activity rows and `n` security rows, in the read's mix. As
 * many of each, so neither table is small beside a read's batch: a planner
 * reads a table whole when a batch is a large share of it, which a large log
 * never is.
 */
async function seedMix(t: TestNextly, n: number): Promise<void> {
  const collections = [
    "perf_posts",
    "perf_pages",
    "email-providers",
    "settings",
  ];
  await insertActivity(
    t,
    Array.from({ length: n }, (_, i) => {
      const agent = i % 5 === 0;
      const settings = i % 7 === 0;
      return {
        id: randomUUID(),
        createdAt: at(-i * 7),
        userId: i % 11 === 0 ? KEY : i % 2 === 0 ? PERSON : OTHER,
        actorType:
          i % 11 === 0 ? "apiKey" : i % 97 === 0 ? "automation" : "user",
        action:
          i % 13 === 0 ? "create" : agent && i % 2 === 0 ? "read" : "update",
        collection: settings ? collections[2 + (i % 2)] : collections[i % 2],
        subjectKind: settings ? "settings" : "collection",
        entryId: settings ? null : `entry-${i % 500}`,
        agentName: agent ? (i % 3 === 0 ? "Claude Code" : "Cursor") : null,
        agentSessionId: agent
          ? `0b1c2d3e-4f50-4617-8899-aabbccddee${String(i % 100).padStart(2, "0")}`
          : null,
        door: agent ? (i % 2 === 0 ? "command" : "chat-app") : null,
      };
    })
  );
  const kinds = [
    "login-succeeded",
    "login-failed",
    "role-assigned",
    "api-key-created",
    "file.downloaded",
    "password-changed",
  ];
  await insertSecurity(
    t,
    Array.from({ length: n }, (_, i) => ({
      id: randomUUID(),
      createdAt: at(-i * 7),
      kind: kinds[i % kinds.length],
      actorKind: i % kinds.length === 1 ? "anonymous" : "staff",
      actorUserId: i % kinds.length === 1 ? null : i % 2 === 0 ? PERSON : OTHER,
      targetUserId: i % 4 === 0 ? OTHER : PERSON,
    }))
  );
}

/**
 * The whole-table reads in the plans of the SQL one page with `filter` sends,
 * each named with its filter. Fails when the page sent no read of the log.
 */
async function scansOfRead(
  t: TestNextly,
  dialect: TestDialect,
  owner: string,
  filter: Record<string, string>
): Promise<string[]> {
  const statements: Statement[] = [];
  const restore = captureSelects(t.adapter, statements);
  try {
    await page(owner, filter);
  } finally {
    restore();
  }
  const scans: string[] = [];
  let reads = 0;
  for (const statement of statements) {
    for (const table of ["activity_log", "audit_log"]) {
      if (
        !new RegExp(`from\\s+[\`"]?${table}[\`"]?`, "i").test(statement.sql)
      ) {
        continue;
      }
      reads += 1;
      for (const scan of await fullScansIn(t, dialect, statement, table)) {
        scans.push(`${JSON.stringify(filter)}: ${scan}`);
      }
    }
  }
  // The read reached the database for this filter at all.
  expect(reads, JSON.stringify(filter)).toBeGreaterThan(0);
  return scans;
}

let current: TestNextly | undefined;

afterAll(async () => {
  await current?.destroy();
  current = undefined;
});

/**
 * The dialects whose plans are judged on the small seed: MySQL and SQLite.
 * PostgreSQL rightly reads a table this small whole for a condition no index
 * leads with (Type "data" on the security record, a `NOT IN` over every
 * declared kind), and reads it through an index once it is large, so its
 * plans are judged on the large log, with its timing.
 */
const PLAN_DIALECTS = getConfiguredTestDialects().filter(
  dialect => dialect !== "postgresql"
);

describe.each(PLAN_DIALECTS)("the Activity log read's plans (%s)", dialect => {
  it("reads both tables through an index for every single filter", async () => {
    const t = await createTestNextly({ dialect, seedPublic: true });
    current = t;
    const owner = await superAdminUser(t, "perf-owner");
    await emptyTheLog(t);
    await seedMix(t, 12_000);
    await analyze(t, dialect);
    const scans: string[] = [];
    for (const filter of FILTERS) {
      scans.push(...(await scansOfRead(t, dialect, owner, filter)));
    }
    expect(scans).toEqual([]);
    await t.destroy();
    current = undefined;
  }, 300_000);
});

const PERF = process.env.NEXTLY_ACTIVITY_READ_PERF === "1";
/** Whether most security rows are plugins' kinds. */
const PLUGIN_HEAVY = process.env.NEXTLY_ACTIVITY_READ_PERF_PLUGIN_ROWS === "1";
/** Whether the seed is written as rows built here (see the header). */
const SEED_AS_ROWS = process.env.NEXTLY_ACTIVITY_READ_PERF_SEED === "rows";
/** The filters timed: every one, or the target filters alone. */
const TIMED_FILTERS =
  process.env.NEXTLY_ACTIVITY_READ_PERF_FILTERS === "target"
    ? FILTERS.filter(filter => "target" in filter)
    : FILTERS;
const ACTIVITY_ROWS = 1_000_000;
const SECURITY_ROWS = 200_000;
const BUDGET_MS = 500;

/**
 * The indexes the read added, by table, with their stored columns: dropped
 * and built again to time writes without them, and to time the build an
 * upgrade of an existing install runs once.
 */
const ADDED_INDEXES: { table: string; name: string; columns: string[] }[] = [
  ...ACTIVITY_LOG_INDEXES.filter(i => ADDED_ACTIVITY.includes(i.name)).map(
    i => ({ table: "activity_log", name: i.name, columns: [...i.columns] })
  ),
  ...AUDIT_LOG_INDEXES.filter(i => ADDED_AUDIT.includes(i.name)).map(i => ({
    table: "audit_log",
    name: i.name,
    columns: [...i.columns],
  })),
];

/** A schema property as its column is named. */
const columnOf = (property: string) =>
  property.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);

/** Two digits, as the seed's session ids end. */
const twoDigits = (n: number) => String(n).padStart(2, "0");

/** Activity row `i` of the seed: the same mix as {@link seedSql}'s. */
function activitySeedRow(i: number): Record<string, unknown> & {
  createdAt: Date;
} {
  const settings = i % 7 === 0;
  const agent = i % 5 === 0;
  return {
    id: `a-${i}`,
    userId: i % 11 === 0 ? KEY : i % 2 === 0 ? PERSON : OTHER,
    actorType: i % 11 === 0 ? "apiKey" : i % 97 === 0 ? "automation" : "user",
    action: i % 13 === 0 ? "create" : i % 10 === 0 ? "read" : "update",
    collection: settings
      ? i % 2 === 0
        ? "email-providers"
        : "settings"
      : i % 2 === 0
        ? "perf_posts"
        : "perf_pages",
    entryId: settings ? null : `entry-${i % 500}`,
    subjectKind: settings ? "settings" : "collection",
    agentName: agent ? (i % 3 === 0 ? "Claude Code" : "Cursor") : null,
    agentSessionId: agent
      ? `0b1c2d3e-4f50-4617-8899-aabbccddee${twoDigits(i % 100)}`
      : null,
    door: agent ? (i % 2 === 0 ? "command" : "chat-app") : null,
    createdAt: at(-i * 7),
  };
}

/** Security row `i` of the seed: the same mix as {@link seedSql}'s. */
function securitySeedRow(i: number): Record<string, unknown> & {
  kind: string;
  createdAt: Date;
} {
  const kinds = PLUGIN_HEAVY
    ? [
        "login-succeeded",
        "login-failed",
        "shop.order-placed",
        "acme.thing-done",
        "forms.entry-submitted",
        "seo.page-audited",
      ]
    : [
        "login-succeeded",
        "login-failed",
        "role-assigned",
        "api-key-created",
        "file.downloaded",
        "password-changed",
      ];
  const anonymous = i % 6 === 1;
  return {
    id: `s-${i}`,
    kind: kinds[i % 6],
    actorKind: anonymous ? "anonymous" : "staff",
    actorUserId: anonymous ? null : i % 2 === 0 ? PERSON : OTHER,
    targetUserId: i % 4 === 0 ? OTHER : PERSON,
    createdAt: at(-i * 21),
  };
}

/** The SQL that seeds rows `from` to `to` of one table, on `dialect`. */
function seedSql(
  dialect: TestDialect,
  table: "activity_log" | "audit_log",
  from: number,
  to: number
): string {
  const cat = (...parts: string[]) =>
    dialect === "mysql" ? `CONCAT(${parts.join(", ")})` : parts.join(" || ");
  const text = (expr: string) =>
    dialect === "postgresql" ? `(${expr})::text` : `${expr}`;
  const pad = (expr: string) =>
    dialect === "sqlite"
      ? `printf('%02d', ${expr})`
      : `LPAD(${text(expr)}, 2, '0')`;
  const step = table === "activity_log" ? 7 : 21;
  const when =
    dialect === "postgresql"
      ? `timestamp '2026-11-20 12:00:00' - (i * interval '${step} seconds')`
      : dialect === "mysql"
        ? `TIMESTAMP('2026-11-20 12:00:00') - INTERVAL (i * ${step}) SECOND`
        : `${Math.floor(at(0).getTime() / 1000)} - i * ${step}`;
  const numbers =
    dialect === "postgresql"
      ? { head: "", source: `generate_series(${from}, ${to}) AS s(i)` }
      : {
          head: `WITH RECURSIVE s(i) AS (SELECT ${from} UNION ALL SELECT i + 1 FROM s WHERE i < ${to}) `,
          source: "s",
        };
  const insert =
    table === "activity_log"
      ? `INSERT INTO activity_log (id, user_id, actor_type, action, collection,
          entry_id, subject_kind, agent_name, agent_session_id, door, created_at)
        ${numbers.head}SELECT ${cat("'a-'", text("i"))},
          CASE WHEN i % 11 = 0 THEN '${KEY}' WHEN i % 2 = 0 THEN '${PERSON}' ELSE '${OTHER}' END,
          CASE WHEN i % 11 = 0 THEN 'apiKey' WHEN i % 97 = 0 THEN 'automation' ELSE 'user' END,
          CASE WHEN i % 13 = 0 THEN 'create' WHEN i % 10 = 0 THEN 'read' ELSE 'update' END,
          CASE WHEN i % 7 = 0 THEN (CASE WHEN i % 2 = 0 THEN 'email-providers' ELSE 'settings' END)
               ELSE (CASE WHEN i % 2 = 0 THEN 'perf_posts' ELSE 'perf_pages' END) END,
          CASE WHEN i % 7 = 0 THEN NULL ELSE ${cat("'entry-'", text("i % 500"))} END,
          CASE WHEN i % 7 = 0 THEN 'settings' ELSE 'collection' END,
          CASE WHEN i % 5 = 0 THEN (CASE WHEN i % 3 = 0 THEN 'Claude Code' ELSE 'Cursor' END) END,
          CASE WHEN i % 5 = 0 THEN ${cat("'0b1c2d3e-4f50-4617-8899-aabbccddee'", pad("i % 100"))} END,
          CASE WHEN i % 5 = 0 THEN (CASE WHEN i % 2 = 0 THEN 'command' ELSE 'chat-app' END) END,
          ${when}
        FROM ${numbers.source}`
      : `INSERT INTO audit_log (id, kind, actor_kind, actor_user_id, target_user_id, created_at)
        ${numbers.head}SELECT ${cat("'s-'", text("i"))},
          ${
            PLUGIN_HEAVY
              ? `CASE i % 6 WHEN 0 THEN 'login-succeeded' WHEN 1 THEN 'login-failed'
            WHEN 2 THEN 'shop.order-placed' WHEN 3 THEN 'acme.thing-done'
            WHEN 4 THEN 'forms.entry-submitted' ELSE 'seo.page-audited' END,`
              : `CASE i % 6 WHEN 0 THEN 'login-succeeded' WHEN 1 THEN 'login-failed'
            WHEN 2 THEN 'role-assigned' WHEN 3 THEN 'api-key-created'
            WHEN 4 THEN 'file.downloaded' ELSE 'password-changed' END,`
          }
          CASE WHEN i % 6 = 1 THEN 'anonymous' ELSE 'staff' END,
          CASE WHEN i % 6 = 1 THEN NULL WHEN i % 2 = 0 THEN '${PERSON}' ELSE '${OTHER}' END,
          CASE WHEN i % 4 = 0 THEN '${OTHER}' ELSE '${PERSON}' END,
          ${when}
        FROM ${numbers.source}`;
  return insert;
}

describe.runIf(PERF)("the Activity log read's speed on a large log", () => {
  it.each(getConfiguredTestDialects())(
    "answers the first page with any one filter quickly, and writes as cheaply (%s)",
    async dialect => {
      const t = await createTestNextly({ dialect, seedPublic: true });
      current = t;
      const owner = await superAdminUser(t, "perf-owner");
      await emptyTheLog(t);
      const sql = (statement: string) => t.adapter.executeQuery(statement);
      const seeded = Date.now();
      // Seeded in the database: a million rows through the driver would take
      // the run's whole budget. The mix is the plan part's, at scale. In
      // steps, each its own statement, so no one statement outlives the
      // connection's bounds (MySQL's recursion is bounded at 1,000).
      const STEP = SEED_AS_ROWS ? 1_000 : dialect === "mysql" ? 900 : 100_000;
      for (const [table, rows] of [
        ["activity_log", ACTIVITY_ROWS],
        ["audit_log", SECURITY_ROWS],
      ] as const) {
        for (let from = 1; from <= rows; from += STEP) {
          const to = Math.min(rows, from + STEP - 1);
          if (!SEED_AS_ROWS) {
            await sql(seedSql(dialect, table, from, to));
            continue;
          }
          const numbers = Array.from(
            { length: to - from + 1 },
            (_, k) => from + k
          );
          await (table === "activity_log"
            ? insertActivity(t, numbers.map(activitySeedRow))
            : insertSecurity(t, numbers.map(securitySeedRow)));
        }
      }
      await analyze(t, dialect);
      const seedSeconds = (Date.now() - seeded) / 1000;

      const timings: Record<string, number> = {};
      const plans: string[] = [];
      const plansAtScale: Record<string, string[]> = {};
      for (const filter of TIMED_FILTERS) {
        await page(owner, filter);
        const runs: number[] = [];
        for (let run = 0; run < 5; run++) {
          const started = performance.now();
          await page(owner, filter);
          runs.push(performance.now() - started);
        }
        runs.sort((a, b) => a - b);
        timings[JSON.stringify(filter)] = Math.round(runs[2]);
        plans.push(...(await scansOfRead(t, dialect, owner, filter)));
        const statements: Statement[] = [];
        const restore = captureSelects(t.adapter, statements);
        try {
          await page(owner, filter);
        } finally {
          restore();
        }
        const lines: string[] = [];
        for (const statement of statements.filter(st =>
          /from\s+[`"]?(activity_log|audit_log)[`"]?/i.test(st.sql)
        )) {
          lines.push(...(await planLines(t, dialect, statement)));
        }
        plansAtScale[JSON.stringify(filter)] = lines;
      }

      // Writes: 1,000 rows to each table with the indexes the read added,
      // then without them; then each built again, timed.
      const writes = async () => {
        const started = performance.now();
        for (let i = 0; i < 1_000; i++) {
          await insertActivity(t, [
            {
              id: randomUUID(),
              createdAt: new Date(),
              actorType: "user",
              userId: PERSON,
            },
          ]);
          await insertSecurity(t, [
            {
              id: randomUUID(),
              createdAt: new Date(),
              kind: "login-succeeded",
              actorKind: "staff",
              actorUserId: PERSON,
            },
          ]);
        }
        return Math.round(performance.now() - started);
      };
      // A warm-up first, and the indexes' run twice, before and after the
      // run without them, so the order the runs take does not decide which
      // is quicker.
      await writes();
      const withIndexesBefore = await writes();
      for (const index of ADDED_INDEXES) {
        await sql(
          dialect === "mysql"
            ? `DROP INDEX ${index.name} ON ${index.table}`
            : `DROP INDEX ${index.name}`
        );
      }
      const withoutIndexes = await writes();
      const built: Record<string, number> = {};
      for (const index of ADDED_INDEXES) {
        const started = performance.now();
        await sql(
          `CREATE INDEX ${index.name} ON ${index.table} (${index.columns.map(columnOf).join(", ")})`
        );
        built[index.name] = Math.round(performance.now() - started);
      }
      await analyze(t, dialect);
      const withIndexesAfter = await writes();

      // The run keeps no console output, so the numbers are written where
      // `NEXTLY_ACTIVITY_READ_PERF_OUT` names, for the record of the run.
      const out = process.env.NEXTLY_ACTIVITY_READ_PERF_OUT;
      if (out) {
        writeFileSync(
          out.replace("{dialect}", dialect),
          JSON.stringify(
            {
              dialect,
              pluginHeavy: PLUGIN_HEAVY,
              seedSeconds,
              firstPageMedianMs: timings,
              fullScansAtScale: plans,
              plansAtScale,
              thousandWritesEachTableMs: {
                withIndexesBefore,
                withoutIndexes,
                withIndexesAfter,
              },
              indexBuildMs: built,
            },
            null,
            2
          )
        );
      }
      if (dialect === "postgresql") {
        for (const [filter, ms] of Object.entries(timings)) {
          expect(ms, filter).toBeLessThan(BUDGET_MS);
        }
      }
      await t.destroy();
      current = undefined;
    },
    1_800_000
  );
});
