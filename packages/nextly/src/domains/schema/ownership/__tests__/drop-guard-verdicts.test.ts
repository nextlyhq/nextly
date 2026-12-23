/**
 * Every verdict the drop guard gives, pinned in one file.
 *
 * The inputs are what the guard's own tests and its importers' tests hand its
 * public functions, recorded from those runs, and inputs written for each
 * refusal no test reaches (`fixtures/drop-guard-verdict-inputs.jsonl`). Each
 * statement kind they hold also gets a seeded, bounded set of variants: a
 * statement with its keywords' case changed, its spacing changed, or a block
 * comment put between two of its words. Each answer is written as what the
 * function returned, or as the refusal's class, code, message and log context,
 * byte for byte (`drop-guard-verdicts.txt`).
 *
 * A change to the guard that is meant to change no verdict, such as moving its
 * code between modules, leaves that file as it is. When a verdict moves on
 * purpose, rerun with `-u`: the diff of `drop-guard-verdicts.txt` is the record
 * of what moved.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import * as guard from "../drop-guard";

/** The public functions the inputs are handed to, by name. */
const FUNCTIONS = {
  tablesDroppedBy: guard.tablesDroppedBy,
  tablesDroppedIn: guard.tablesDroppedIn,
  tablesCreatedBy: guard.tablesCreatedBy,
  tablesLeftInPlace: guard.tablesLeftInPlace,
  tableNamedByCreate: guard.tableNamedByCreate,
  createsEmptyTable: guard.createsEmptyTable,
  tableInsertedInto: guard.tableInsertedInto,
  rebuildBlockStatements: guard.rebuildBlockStatements,
  columnsAfter: guard.columnsAfter,
  rebuiltTables: guard.rebuiltTables,
  rebuildCopyStatements: guard.rebuildCopyStatements,
  liveTablesAfter: guard.liveTablesAfter,
  indexesNamedWithoutTable: guard.indexesNamedWithoutTable,
  assertNoForeignDrops: guard.assertNoForeignDrops,
  pushMayDropTable: guard.pushMayDropTable,
  dropsPluginMigratedTable: guard.dropsPluginMigratedTable,
  pluginMigratedTablesOf: guard.pluginMigratedTablesOf,
};
type GuardFunction = keyof typeof FUNCTIONS;

/**
 * An input as the fixture keeps it: JSON, with what JSON cannot hold tagged,
 * so it reads back as the value it was. `{ $undef: 1 }` is undefined, `$map`
 * and `$set` hold their entries and `$props` any properties set on them (a
 * `LiveTables` carries its descendants so), `$date` an ISO time.
 * `{ $statements: name }` is the statement list the fixture keeps once under
 * that name, for the generated migrations several functions are handed.
 */
interface VerdictCase {
  /** The function's name and a hash of its input: stable while both are. */
  id: string;
  /** The test that handed it this input, or why it was written. */
  from: string;
  fn: GuardFunction;
  args: unknown[];
}

/**
 * The fixture is JSON Lines: a header line with its description and the shared
 * statement lists, then one case a line. Kept out of `*.json` so formatting on
 * commit leaves it as written, and a changed case is a one-line diff.
 */
const [headerLine = "{}", ...caseLines] = readFileSync(
  join(__dirname, "fixtures/drop-guard-verdict-inputs.jsonl"),
  "utf8"
)
  .split("\n")
  .filter(line => line.trim() !== "");
const fixture = {
  ...(JSON.parse(headerLine) as { statements?: Record<string, string[]> }),
  cases: caseLines.map(line => JSON.parse(line) as VerdictCase),
};

/** `value` with each named statement list put in place, a copy of its own. */
function expanded(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(expanded);
  if (value === null || typeof value !== "object") return value;
  const tagged = value as Record<string, unknown>;
  if ("$statements" in tagged) {
    const list = fixture.statements?.[String(tagged.$statements)];
    if (list === undefined) {
      throw new TypeError(
        `No statement list named ${String(tagged.$statements)}`
      );
    }
    return [...list];
  }
  return Object.fromEntries(
    Object.entries(tagged).map(([key, inner]) => [key, expanded(inner)])
  );
}

const inputs = {
  cases: fixture.cases.map(each => ({
    ...each,
    args: expanded(each.args) as unknown[],
  })),
};

function decode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decode);
  if (value === null || typeof value !== "object") return value;
  const tagged = value as Record<string, unknown>;
  if ("$undef" in tagged) return undefined;
  if ("$date" in tagged) return new Date(String(tagged.$date));
  if ("$num" in tagged) return Number(tagged.$num);
  if ("$map" in tagged) {
    const entries = tagged.$map as [unknown, unknown][];
    const map = new Map(entries.map(([k, v]) => [decode(k), decode(v)]));
    return Object.assign(map, decode(tagged.$props ?? {}));
  }
  if ("$set" in tagged) {
    const set = new Set((tagged.$set as unknown[]).map(decode));
    return Object.assign(set, decode(tagged.$props ?? {}));
  }
  return Object.fromEntries(
    Object.entries(tagged).map(([key, inner]) => [key, decode(inner)])
  );
}

/** An answer as the answers file writes it, in the fixture's tagging. */
function encode(value: unknown): unknown {
  if (value === undefined) return { $undef: 1 };
  if (typeof value === "number" && !Number.isFinite(value)) {
    return { $num: String(value) };
  }
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return { $date: value.toISOString() };
  const own = (from: object) =>
    Object.fromEntries(
      Object.keys(from).map(key => [
        key,
        encode((from as Record<string, unknown>)[key]),
      ])
    );
  const withProps = (tagged: Record<string, unknown>, from: object) =>
    Object.keys(from).length > 0 ? { ...tagged, $props: own(from) } : tagged;
  if (value instanceof Map) {
    const entries = [...value].map(([k, v]) => [encode(k), encode(v)]);
    return withProps({ $map: entries }, value);
  }
  if (value instanceof Set) {
    return withProps({ $set: [...value].map(encode) }, value);
  }
  if (Array.isArray(value)) return value.map(encode);
  return own(value);
}

/** What a call answered, written as the answers file writes it. */
function answerOf(fn: GuardFunction, args: unknown[]): string {
  const call = FUNCTIONS[fn] as (...given: unknown[]) => unknown;
  try {
    return `  -> ${JSON.stringify(encode(call(...args.map(decode))))}`;
  } catch (error) {
    if (!(error instanceof Error)) return `  threw ${JSON.stringify(error)}`;
    // Every property the refusal carries but its time and stack, in order.
    const rest = Object.fromEntries(
      Object.getOwnPropertyNames(error)
        .filter(key => !["stack", "timestamp", "message"].includes(key))
        .map(key => [
          key,
          encode((error as unknown as Record<string, unknown>)[key]),
        ])
    );
    return [
      `  refused ${error.constructor.name}`,
      `  message: ${error.message}`,
      `  rest: ${JSON.stringify(rest)}`,
    ].join("\n");
  }
}

// --- The seeded variants -------------------------------------------------

/** Where each function takes its statements: a list, or one statement. */
const LIST_AT: Partial<Record<GuardFunction, number>> = {
  tablesDroppedBy: 0,
  tablesCreatedBy: 0,
  tablesLeftInPlace: 0,
  rebuildBlockStatements: 0,
  columnsAfter: 0,
  rebuiltTables: 0,
  rebuildCopyStatements: 0,
  indexesNamedWithoutTable: 0,
  liveTablesAfter: 1,
};
const ONE_AT: Partial<Record<GuardFunction, number>> = {
  tablesDroppedIn: 0,
  tableNamedByCreate: 0,
  createsEmptyTable: 0,
  tableInsertedInto: 0,
  dropsPluginMigratedTable: 0,
};

/** The statements of an input, each with how to put another in its place. */
function statementsOf(
  fn: GuardFunction,
  args: unknown[]
): { text: string; replace: (text: string) => void }[] {
  const one = ONE_AT[fn];
  if (one !== undefined && typeof args[one] === "string") {
    return [{ text: args[one], replace: text => (args[one] = text) }];
  }
  const at = LIST_AT[fn];
  const list =
    fn === "assertNoForeignDrops"
      ? (args[0] as { statements?: unknown }).statements
      : at === undefined
        ? undefined
        : args[at];
  if (!Array.isArray(list)) return [];
  return list.flatMap((text, index) =>
    typeof text === "string"
      ? [{ text, replace: (next: string) => (list[index] = next) }]
      : []
  );
}

/**
 * A statement cut into the parts a variant may change (`code`) and those it
 * leaves alone: strings, quoted names, dollar-quoted bodies and comments.
 */
function partsOf(sql: string): { code: boolean; text: string }[] {
  const parts: { code: boolean; text: string }[] = [];
  let code = "";
  let i = 0;
  const keep = (end: number) => {
    if (code) parts.push({ code: true, text: code });
    code = "";
    parts.push({ code: false, text: sql.slice(i, end) });
    i = end;
  };
  while (i < sql.length) {
    const rest = sql.slice(i);
    const quote = /^['"`]/.exec(rest)?.[0];
    if (quote) {
      let end = i + 1;
      while (end < sql.length) {
        if (sql[end] === "\\" && quote === "'") end += 2;
        else if (sql[end] === quote && sql[end + 1] === quote) end += 2;
        else if (sql[end] === quote) break;
        else end++;
      }
      keep(Math.min(end + 1, sql.length));
      continue;
    }
    const dollar = /^\$[A-Za-z_]*\$/.exec(rest)?.[0];
    if (dollar) {
      const close = sql.indexOf(dollar, i + dollar.length);
      keep(close < 0 ? sql.length : close + dollar.length);
      continue;
    }
    if (rest.startsWith("--")) {
      const close = sql.indexOf("\n", i);
      // The newline that ends the comment is part of it: left among the code,
      // a spacing or comment variant could replace it, and the comment would
      // then swallow the SQL that follows on the next line.
      keep(close < 0 ? sql.length : close + 1);
      continue;
    }
    if (rest.startsWith("/*")) {
      const close = sql.indexOf("*/", i + 2);
      keep(close < 0 ? sql.length : close + 2);
      continue;
    }
    code += sql[i];
    i++;
  }
  if (code) parts.push({ code: true, text: code });
  return parts;
}

/** The words a statement's kind is named by: its first, and a second here. */
const SECOND_WORDS = new Set(
  "TABLE INDEX UNIQUE VIEW MATERIALIZED TYPE SCHEMA SEQUENCE TRIGGER FUNCTION PROCEDURE INTO TEMPORARY TEMP DOMAIN EXTENSION CONSTRAINT COLUMN DATABASE OR POLICY RULE FROM ALL".split(
    " "
  )
);

function kindOf(sql: string): string {
  const words =
    partsOf(sql)
      .filter(part => part.code)
      .map(part => part.text)
      .join(" ")
      .match(/[A-Za-z_]+/g) ?? [];
  const [first = "", second = ""] = words.map(word => word.toUpperCase());
  return SECOND_WORDS.has(second) ? `${first} ${second}` : first;
}

/** A small seeded generator (mulberry32), so every run makes the same variants. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a, to seed each variant from its own name. */
function hashOf(text: string): number {
  let hash = 0x811c9dc5;
  for (const char of text) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  }
  return hash;
}

const SEED = 20261223;
/** At most this many inputs of each statement kind get variants. */
const PER_KIND = 3;
const SPACES = [" ", "  ", "\n", "\t", " \n\t"];

const VARIANTS: Record<string, (sql: string, next: () => number) => string> = {
  // Upper-case words are the keywords generated SQL writes: each is written
  // in lower case, or capitalised, instead.
  case: (sql, next) =>
    partsOf(sql)
      .map(part =>
        part.code
          ? part.text.replace(/\b[A-Z][A-Z_]+\b/g, word =>
              next() < 0.5
                ? word.toLowerCase()
                : word[0] + word.slice(1).toLowerCase()
            )
          : part.text
      )
      .join(""),
  // Each run of white space becomes another.
  spacing: (sql, next) =>
    partsOf(sql)
      .map(part =>
        part.code
          ? part.text.replace(
              /\s+/g,
              () => SPACES[Math.floor(next() * SPACES.length)] ?? " "
            )
          : part.text
      )
      .join(""),
  // One run of white space between two words becomes a block comment.
  comment: (sql, next) => {
    const parts = partsOf(sql);
    const runs = parts.flatMap((part, at) =>
      part.code ? [...part.text.matchAll(/\s+/g)].map(run => ({ at, run })) : []
    );
    const chosen = runs[Math.floor(next() * runs.length)];
    if (chosen === undefined || chosen.run.index === undefined) return sql;
    const part = parts[chosen.at];
    if (part === undefined) return sql;
    const index = chosen.run.index;
    part.text = `${part.text.slice(0, index)} /* v */ ${part.text.slice(index + chosen.run[0].length)}`;
    return parts.map(each => each.text).join("");
  },
};

/** Up to `PER_KIND` inputs of each kind, in id order, and their variants. */
interface Variant {
  id: string;
  fn: GuardFunction;
  args: unknown[];
  /** The statement as the variant writes it. */
  text: string;
}

function variants(): Variant[] {
  const taken = new Map<string, number>();
  const made: Variant[] = [];
  const ordered = [...inputs.cases].sort((a, b) => a.id.localeCompare(b.id));
  for (const each of ordered) {
    statementsOf(each.fn, structuredClone(each.args)).forEach(
      (statement, index) => {
        const kind = kindOf(statement.text);
        const count = taken.get(kind) ?? 0;
        if (!kind || count >= PER_KIND) return;
        taken.set(kind, count + 1);
        for (const [name, vary] of Object.entries(VARIANTS)) {
          const id = `${each.id}~${name}@${index}`;
          const text = vary(statement.text, generator(SEED ^ hashOf(id)));
          if (text === statement.text) continue;
          const args = structuredClone(each.args);
          statementsOf(each.fn, args)[index]?.replace(text);
          made.push({ id, fn: each.fn, args, text });
        }
      }
    );
  }
  return made;
}

describe("drop guard verdicts", () => {
  it("answers every recorded input as it did, and each seeded variant", async () => {
    const lines = ["# recorded and written inputs"];
    for (const each of inputs.cases) {
      lines.push(`${each.id}`, answerOf(each.fn, each.args));
    }
    lines.push(
      "",
      `# seeded variants (seed ${SEED}, at most ${PER_KIND} inputs of each kind)`
    );
    for (const each of variants()) {
      lines.push(
        `${each.id}`,
        `  sql: ${JSON.stringify(each.text)}`,
        answerOf(each.fn, each.args)
      );
    }
    await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot(
      join(__dirname, "drop-guard-verdicts.txt")
    );
  });
});
