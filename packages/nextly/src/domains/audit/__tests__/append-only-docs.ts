/**
 * The database permissions `docs/audit-log/append-only.mdx` gives, read from
 * the page itself.
 *
 * The page is what an operator runs, so it is the list that counts: the
 * source scan holds every edit of either log to the columns it grants, and
 * the grants test runs its statements as written. A column or a statement
 * that changes on the page changes what both tests check, and neither keeps a
 * copy of its own to drift from it.
 *
 * @module domains/audit/__tests__/append-only-docs
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The page, from the repository root. */
export const APPEND_ONLY_PAGE = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "..",
  "..",
  "docs",
  "audit-log",
  "append-only.mdx"
);

/** The page's SQL blocks, by their `title`. */
export type AppendOnlyBlock =
  | "PostgreSQL"
  | "MySQL"
  | "PostgreSQL, a log kept forever"
  | "MySQL, a log kept forever"
  | "PostgreSQL, optional"
  | "MySQL, optional";

/**
 * The SQL of the block titled `title`. Exactly one such block, or the page
 * changed shape and the reader refuses rather than reading another.
 */
export function appendOnlySql(
  title: AppendOnlyBlock,
  page: string = readFileSync(APPEND_ONLY_PAGE, "utf8")
): string {
  const fence = /^```sql title="([^"]*)"\n([\s\S]*?)^```$/gm;
  const found = [...page.matchAll(fence)].filter(m => m[1] === title);
  if (found.length !== 1) {
    throw new Error(
      `${APPEND_ONLY_PAGE} has ${found.length} SQL blocks titled "${title}", expected one`
    );
  }
  return found[0][2];
}

/**
 * A block's statements, as the `mysql` client and `psql` split them: on the
 * current delimiter, which a `DELIMITER` line changes, with `--` comments
 * dropped.
 */
export function statementsOf(sql: string): string[] {
  const statements: string[] = [];
  let delimiter = ";";
  let current: string[] = [];
  for (const raw of sql.split("\n")) {
    const line = raw.replace(/\s+--.*$/, "").replace(/^--.*$/, "");
    const change = /^DELIMITER\s+(\S+)\s*$/i.exec(line.trim());
    if (change) {
      delimiter = change[1];
      continue;
    }
    if (line.trim().endsWith(delimiter)) {
      current.push(line.trimEnd().slice(0, -delimiter.length));
      statements.push(current.join("\n").trim());
      current = [];
    } else if (line.trim() !== "") {
      current.push(line);
    }
  }
  if (current.join("").trim() !== "") {
    throw new Error(`a statement is not ended: ${current.join("\n")}`);
  }
  return statements.filter(statement => statement !== "");
}

/**
 * The columns of each table the PostgreSQL block grants UPDATE on, by table:
 * what the site's database user may edit.
 */
export function grantedUpdateColumns(
  sql: string = appendOnlySql("PostgreSQL")
): Map<string, Set<string>> {
  const granted = new Map<string, Set<string>>();
  // The table is named with its schema (`public.audit_log`), which is read
  // past: the columns are the table's wherever it lives.
  const grant = /GRANT\s+UPDATE\s*\(([^)]*)\)\s*ON\s+(?:\w+\.)?(\w+)\s+TO\b/gi;
  for (const m of sql.matchAll(grant)) {
    const columns = granted.get(m[2]) ?? new Set<string>();
    for (const column of m[1].split(",")) columns.add(column.trim());
    granted.set(m[2], columns);
  }
  return granted;
}

/**
 * The columns the MySQL block's BEFORE UPDATE trigger on `table` refuses to
 * let change: each `NEW.c` it compares with `OLD.c`, which must be compared as
 * bytes (`CAST(NEW.c AS BINARY) <=> CAST(OLD.c AS BINARY)`). A comparison any
 * other way is refused rather than read: under the default collation it lets
 * an edit of case or accent through.
 */
export function triggerHeldColumns(
  table: string,
  sql: string = appendOnlySql("MySQL")
): Set<string> {
  const trigger = statementsOf(sql).filter(statement =>
    new RegExp(`BEFORE\\s+UPDATE\\s+ON\\s+${table}\\b`, "i").test(statement)
  );
  if (trigger.length !== 1) {
    throw new Error(
      `expected one BEFORE UPDATE trigger on ${table}, found ${trigger.length}`
    );
  }
  const held = new Set<string>();
  const asBytes =
    /CAST\(NEW\.(\w+) AS BINARY\)\s*<=>\s*CAST\(OLD\.(\w+) AS BINARY\)/g;
  for (const m of trigger[0].matchAll(asBytes)) {
    if (m[1] !== m[2]) {
      throw new Error(`NEW.${m[1]} is compared with OLD.${m[2]}`);
    }
    held.add(m[1]);
  }
  const compared = trigger[0].match(/\bNEW\.\w+/g) ?? [];
  if (compared.length !== held.size) {
    throw new Error(
      `the trigger on ${table} compares ${compared.length} columns, ${held.size} of them as bytes`
    );
  }
  return held;
}

/**
 * The database's own delete windows for `table` in an optional block, in
 * days and in the order the statement names them: the PostgreSQL delete
 * policy's intervals, or the MySQL delete trigger's. The log's own comes
 * first, then, on the activity log, agents' reads'. Exactly one statement, or
 * the page changed shape and the reader refuses.
 */
export function deleteWindowsDays(
  table: string,
  block: "PostgreSQL, optional" | "MySQL, optional"
): number[] {
  const statements = statementsOf(appendOnlySql(block)).filter(statement =>
    block === "PostgreSQL, optional"
      ? new RegExp(`FOR\\s+DELETE\\b`, "i").test(statement) &&
        new RegExp(`ON\\s+(?:\\w+\\.)?${table}\\s`, "i").test(statement)
      : new RegExp(`BEFORE\\s+DELETE\\s+ON\\s+${table}\\b`, "i").test(statement)
  );
  const days = statements.flatMap(statement => [
    ...statement.matchAll(/INTERVAL\s+'?(\d+)\s*DAYS?'?/gi),
  ]);
  if (statements.length !== 1) {
    throw new Error(
      `expected one delete rule for ${table} in "${block}", found ${statements.length}`
    );
  }
  return days.map(match => Number(match[1]));
}
