/**
 * Every place the source reaches either log table, and what it does there.
 *
 * The instrument behind `append-only.test.ts`, kept apart so the test can run
 * it over the real source and over a planted one through the same code.
 *
 * What counts as reaching a log is decided by structure, not by a list of
 * files or functions:
 *
 * - the table's name in the database, as a string anywhere (an adapter call,
 *   a table-driven list such as the rename's, a guard's list), or as an
 *   object key;
 * - the Drizzle table object, by the property the dialect bundles expose it
 *   under, wherever it is read from (`tables.auditLog`, an import, a
 *   destructuring);
 * - any name bound to one of those (`const TABLE = "activity_log"`,
 *   `const { activityLog: log } = tables`), within the function or file that
 *   binds it, and a local function's parameter that one is passed to;
 * - raw SQL text that writes either table.
 *
 * Both lists of names are handed in, read from the schema by the caller, so
 * a table renamed in the schema is followed here.
 *
 * Each reference is then classified by where it stands: the target of an
 * insert, an update or a delete, a read, a column of the table, or HANDED ON
 * (an argument to another module's function, a value in a list or an object)
 * where this file cannot see what happens to it. Handed-on references are
 * reported rather than assumed harmless, so the test has to name each one and
 * say why: that is how a table-driven writer such as the rename's is seen at
 * all.
 *
 * What it cannot see, stated rather than covered badly:
 *
 * - code that reaches a table without naming it, as a loop over every table
 *   of a bundle would. Two exist, both run by an operator rather than the
 *   site: SQLite's one-time timestamp repair, which rewrites how every
 *   table's times are stored, and `nextly migrate:fresh`, which drops every
 *   table. A plugin's contributed columns are named at run time too; that
 *   door refuses a log itself (`ctx.db.contributed(...).set`);
 * - an insert that updates on conflict (`onConflictDoUpdate`,
 *   `onDuplicateKeyUpdate`), read as an insert; raw SQL naming a log with its
 *   schema (`"public"."audit_log"`) or writing it with `REPLACE INTO`; and an
 *   ORM-style `x.auditLog.deleteMany()`, read as a column;
 * - files other than `.ts` under the package's source, of which there are
 *   none today.
 *
 * The database permissions on the docs page are what stand against all of
 * these.
 *
 * @module domains/audit/__tests__/log-writes-scan
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { parseSource, walk } from "@nextlyhq/module-specifiers/parse-source";
import type { Node, Program } from "oxc-parser";

/** What a reference does with the table. */
export type LogUse =
  | "insert"
  | "update"
  | "delete"
  | "read"
  | "column"
  | "bound"
  | "followed"
  | "handed-on"
  | "raw-write";

/** One place a file reaches a log table. */
export interface LogReference {
  /** The file, from the scanned root, with `/` separators. */
  file: string;
  line: number;
  use: LogUse;
  /** The table, by its name in the database, where the scan can tell. */
  table?: string;
  /**
   * For an update, the columns it sets by SQL name, or the property names
   * where the table is unknown; `undefined` when they cannot be read.
   */
  sets?: string[];
  /** For a handed-on reference, what it is handed to. */
  to?: string;
  /**
   * The function the reference sits in, by the name a reader finds it under:
   * a declaration's, a method's, or what holds an arrow; `<module>` outside
   * any. What tells two writes in one file apart.
   */
  in: string;
  /** The source text of the reference's enclosing statement or call. */
  text: string;
}

/** What the scan needs to recognise the two tables. */
export interface LogTableNames {
  /** The tables' names in the database: `activity_log`, `audit_log`. */
  sqlNames: readonly string[];
  /**
   * The properties the dialect bundles expose the Drizzle tables under, each
   * with the table's name in the database.
   */
  bundleKeys: Readonly<Record<string, string>>;
}

/** Every `.ts` file under `root` that is product code: no tests, no fixtures. */
export function productSourceFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    const full = join(root, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "__tests__" ? [] : productSourceFiles(full);
    }
    return entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".d.ts") &&
      !/\.(test|integration\.test)(-d)?\.ts$/.test(entry.name)
      ? [full]
      : [];
  });
}

/** Methods that only read the table they are handed. */
const READ_CALLS = new Set([
  // A membership question about a list of the tables' names.
  "has",
  "select",
  "selectDistinct",
  "from",
  "innerJoin",
  "leftJoin",
  "rightJoin",
  "fullJoin",
  "count",
  "tableExists",
  "tableExistsThrough",
  "getTableName",
  "getColumns",
  // Drizzle v1's deprecated table-columns getter is left out: the v1 legacy
  // gate forbids its name anywhere in the repository, so no code calls it,
  // and a call the scan does not know is reported as handing the table on.
  "getTableConfig",
]);

/** Methods that write to the table they are handed, by what they do. */
const WRITE_CALLS: Readonly<Record<string, LogUse>> = {
  insert: "insert",
  update: "update",
  delete: "delete",
  upsert: "update",
};

/** Raw SQL writing to a named table. */
function rawWritePattern(sqlNames: readonly string[]): RegExp {
  return new RegExp(
    `\\b(?:UPDATE|DELETE\\s+FROM|TRUNCATE(?:\\s+TABLE)?|DROP\\s+TABLE(?:\\s+IF\\s+EXISTS)?)\\s+[\`"']?(?:${sqlNames.join("|")})\\b`,
    "i"
  );
}

/** A write verb that ends a raw SQL fragment, so the next value is its target. */
const RAW_WRITE_TAIL =
  /\b(?:UPDATE|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?|DROP\s+TABLE(?:\s+IF\s+EXISTS)?)\s*$/i;

/** Wrappers that change a value's type or grouping, never the value. */
const TRANSPARENT = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
  "ChainExpression",
]);

/** Where a value handed on goes, as a reader names it. */
const HANDED_TO: Readonly<Record<string, string>> = {
  Property: "an object",
  ArrayExpression: "a list",
  ReturnStatement: "the caller",
};

/**
 * The operators that compare a value rather than build a new one from it. A
 * table's name compared is a question about it; added to a string it is a
 * statement being assembled, which this scan cannot read through.
 */
const COMPARISONS = new Set(["===", "!==", "==", "!=", "in", "instanceof"]);

/** Type-level nodes: a table's name there is a type, never a value. */
const TYPE_ONLY = new Set([
  "TSTypeAnnotation",
  "TSInterfaceDeclaration",
  "TSTypeAliasDeclaration",
  "TSTypeParameterInstantiation",
  "TSTypeLiteral",
  "TSPropertySignature",
  "TSIndexedAccessType",
  "TSTypeReference",
]);

interface Source {
  text: string;
  program: Program;
}

function textOf(source: Source, node: Node): string {
  return source.text.slice(node.start, node.end);
}

function lineOf(source: Source, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i++) if (source.text[i] === "\n") line++;
  return line;
}

/** A string's value, for a quoted string or a template with no substitutions. */
function stringValue(node: Node): string | null {
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? null;
  }
  return null;
}

/** A property key's name: an identifier or a string. */
function keyName(node: Node): string | null {
  if (node.type === "Identifier") return node.name;
  return stringValue(node);
}

/** A name bound to a table, valid between `start` and `end`. */
interface Alias {
  name: string;
  start: number;
  end: number;
  /** The table it holds; `undefined` where it may hold either. */
  table: string | undefined;
  /**
   * A declaration of the name that holds no table: a parameter or a
   * variable. Found as the innermost binding, it hides any outer alias of
   * the same name, as the language's own scoping does.
   */
  shadow?: true;
}

/** The function (or the whole file) a binding at `ancestors` is visible in. */
function scopeOf(
  ancestors: readonly Node[],
  program: Program
): { start: number; end: number } {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const a = ancestors[i];
    if (
      a.type === "FunctionDeclaration" ||
      a.type === "FunctionExpression" ||
      a.type === "ArrowFunctionExpression"
    ) {
      return { start: a.start, end: a.end };
    }
  }
  return { start: program.start, end: program.end };
}

/** The scanner for one pair of table names. */
export class LogWritesScan {
  private readonly sqlNames: ReadonlySet<string>;
  private readonly bundleKeys: ReadonlyMap<string, string>;
  private readonly rawWrite: RegExp;

  constructor(private readonly names: LogTableNames) {
    this.sqlNames = new Set(names.sqlNames);
    this.bundleKeys = new Map(Object.entries(names.bundleKeys));
    this.rawWrite = rawWritePattern(names.sqlNames);
  }

  /**
   * Every reference under `root`, and the files read, so a caller can show
   * the scan read the files it means to judge.
   */
  scanTree(root: string): { files: string[]; references: LogReference[] } {
    const files = productSourceFiles(root);
    const references: LogReference[] = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      const where = relative(root, file).split(sep).join("/");
      references.push(...this.scanText(text, where));
    }
    return {
      files: files.map(file => relative(root, file).split(sep).join("/")),
      references,
    };
  }

  /** Every reference in one file's text. */
  scanText(text: string, file: string): LogReference[] {
    // Cheap reject: a file naming neither table, by either spelling, cannot
    // reach one through anything this scan follows.
    // The tables' names compared as SQL compares an unquoted name, whatever
    // the case, as the raw-SQL matcher reads them; the bundle keys are
    // JavaScript names, compared exactly.
    const lower = text.toLowerCase();
    const named =
      [...this.sqlNames].some(name => lower.includes(name)) ||
      [...this.bundleKeys.keys()].some(key => text.includes(key));
    if (!named) return [];
    const source: Source = {
      text,
      program: parseSource(text, file).program,
    };
    const aliases = this.aliasesIn(source);
    const found: LogReference[] = [];
    const seen = new Set<number>();
    walk(source.program, (node, ancestors) => {
      if (TYPE_ONLY.has(node.type)) return false;
      const raw = this.rawWriteAt(source, node, aliases);
      if (raw) {
        found.push({
          file,
          line: lineOf(source, node.start),
          use: "raw-write",
          in: enclosingName(source, ancestors),
          text: raw,
        });
        return false;
      }
      if (!this.isReference(node, ancestors, aliases)) return;
      if (seen.has(node.start)) return false;
      seen.add(node.start);
      const table = this.tableOf(node, aliases);
      found.push({
        file,
        line: lineOf(source, node.start),
        ...(table ? { table } : {}),
        in: enclosingName(source, ancestors),
        ...this.classify(source, node, ancestors),
      });
      return false;
    });
    return found;
  }

  /**
   * Raw SQL writing a log: a string or template naming one after a write
   * verb, or a template whose value after a write verb is a reference.
   */
  private rawWriteAt(
    source: Source,
    node: Node,
    aliases: readonly Alias[]
  ): string | null {
    if (node.type === "Literal" && typeof node.value === "string") {
      return this.rawWrite.test(node.value) ? node.value : null;
    }
    if (node.type === "TemplateLiteral") {
      const parts = node.quasis.map(q => q.value.cooked ?? q.value.raw);
      if (parts.some(part => this.rawWrite.test(part))) {
        return textOf(source, node);
      }
      for (let i = 0; i < node.expressions.length; i++) {
        if (!RAW_WRITE_TAIL.test(parts[i] ?? "")) continue;
        const value = node.expressions[i];
        if (
          this.targetsLog(value, aliases) ||
          this.namesTable(textOf(source, value))
        ) {
          return textOf(source, node);
        }
      }
    }
    return null;
  }

  /**
   * Whether a value interpolated as a statement's target holds a log: a
   * name bound to one, a bundle property, or either through
   * `sql.identifier(…)`. Read from the bindings the scan already found, so an
   * alias is followed into raw SQL as it is everywhere else.
   */
  private targetsLog(value: Node, aliases: readonly Alias[]): boolean {
    const bare = unwrap(value);
    if (
      bare.type === "CallExpression" &&
      bare.arguments.length === 1 &&
      calledName(bare.callee) === "identifier"
    ) {
      return this.targetsLog(bare.arguments[0], aliases);
    }
    if (bare.type === "Identifier") return aliasAt(bare, aliases) !== undefined;
    return this.tableOf(bare, aliases) !== undefined;
  }

  /** Whether an expression's text spells a table outright. */
  private namesTable(value: string): boolean {
    const trimmed = value.trim().replace(/^sql\.identifier\((.*)\)$/, "$1");
    const quoted = /^["'`](\w+)["'`]$/.exec(trimmed);
    if (quoted) return this.sqlNames.has(quoted[1]);
    const last = /(?:^|\.)(\w+)$/.exec(trimmed);
    return last !== null && this.bundleKeys.has(last[1]);
  }

  /** Whether `node` evaluates to a log table or its name. */
  private isReference(
    node: Node,
    ancestors: readonly Node[],
    aliases: readonly Alias[]
  ): boolean {
    const parent = ancestors[ancestors.length - 1];
    const value = stringValue(node);
    if (value !== null) {
      // The table's name, or the property it is published under read by name
      // (`Reflect.get(tables, "auditLog")`).
      return (
        isNameInValuePosition(node, parent) &&
        (this.sqlNames.has(value) || this.bundleKeys.has(value))
      );
    }
    if (node.type === "MemberExpression") {
      const name = node.computed
        ? stringValue(node.property)
        : node.property.type === "Identifier"
          ? node.property.name
          : null;
      return name !== null && this.bundleKeys.has(name);
    }
    if (node.type === "Property" && parent?.type === "ObjectExpression") {
      // `{ audit_log: … }`: an object keyed by the table's name, such as the
      // schema's own list of what each table holds. A key spelled as a
      // bundle property is not enough on its own (`{ auditLog: writer }`
      // names a writer): its value is read as a reference if it is one.
      const name = keyName(node.key);
      return name !== null && this.sqlNames.has(name);
    }
    if (node.type === "Property" && parent?.type === "ObjectPattern") {
      // `export const { auditLog: SEC } = schema`: a destructured export,
      // which hands the table to every importer of `SEC`. A destructuring
      // that is not exported binds a local name, followed as an alias.
      const name = keyName(node.key);
      return (
        name !== null && this.bundleKeys.has(name) && exportedPattern(ancestors)
      );
    }
    if (node.type === "ExportSpecifier") {
      // `export { auditLog as securityLog } from "…"`, or a bound name
      // exported: another module reaches the table under a name this scan,
      // reading one file at a time, does not follow.
      const local = keyName(node.local);
      return (
        local !== null &&
        (this.bundleKeys.has(local) ||
          aliasAt(node.local, aliases) !== undefined)
      );
    }
    if (node.type === "Identifier") {
      if (!isValuePosition(node, ancestors)) return false;
      return aliasAt(node, aliases) !== undefined;
    }
    return false;
  }

  /**
   * Which table a reference holds, by its name in the database, or
   * `undefined` where it may hold either (`cond ? a : b` over both).
   */
  private tableOf(node: Node, aliases: readonly Alias[]): string | undefined {
    const bare = unwrap(node);
    if (bare.type === "ConditionalExpression") {
      const a = this.tableOf(bare.consequent, aliases);
      return a === this.tableOf(bare.alternate, aliases) ? a : undefined;
    }
    if (bare.type === "LogicalExpression") {
      const a = this.tableOf(bare.left, aliases);
      return a === this.tableOf(bare.right, aliases) ? a : undefined;
    }
    const value = stringValue(bare);
    if (value !== null) {
      return this.sqlNames.has(value) ? value : this.bundleKeys.get(value);
    }
    if (bare.type === "MemberExpression") {
      const name = bare.computed
        ? stringValue(bare.property)
        : bare.property.type === "Identifier"
          ? bare.property.name
          : null;
      return name === null ? undefined : this.bundleKeys.get(name);
    }
    if (bare.type === "Property") {
      const name = keyName(bare.key);
      if (name === null) return undefined;
      return this.sqlNames.has(name) ? name : this.bundleKeys.get(name);
    }
    if (bare.type === "Identifier") return aliasAt(bare, aliases)?.table;
    if (bare.type === "ExportSpecifier") {
      const local = keyName(bare.local) ?? "";
      return this.bundleKeys.get(local) ?? aliasAt(bare.local, aliases)?.table;
    }
    return undefined;
  }

  /**
   * Names bound to a table within one file, to a fixed point, so a name
   * bound from another bound name counts too: imports of a bundle key,
   * `const x = <reference>`, a destructured bundle key, and the parameter of
   * a function in this file that a reference is passed to.
   */
  private aliasesIn(source: Source): Alias[] {
    const aliases: Alias[] = [];
    // One binding holding different tables at different calls holds either,
    // which is recorded as unknown rather than as the first one seen.
    const add = (a: Alias): boolean => {
      const same = aliases.find(
        b =>
          !b.shadow &&
          b.name === a.name &&
          b.start === a.start &&
          b.end === a.end
      );
      if (!same) {
        aliases.push(a);
        return true;
      }
      if (same.table !== undefined && same.table !== a.table) {
        same.table = undefined;
        return true;
      }
      return false;
    };
    const functions = new Map<string, Node>();
    walk(source.program, (node, ancestors) => {
      if (node.type === "FunctionDeclaration" && node.id) {
        functions.set(node.id.name, node);
      }
      aliases.push(...declarationsAt(node, ancestors, source.program));
    });
    for (let changed = true; changed; ) {
      changed = false;
      walk(source.program, (node, ancestors) => {
        if (TYPE_ONLY.has(node.type)) return false;
        const scope = scopeOf(ancestors, source.program);
        for (const bound of this.bindingsAt(node, ancestors, scope, {
          aliases,
          functions,
          program: source.program,
        })) {
          changed = add(bound) || changed;
        }
      });
    }
    return aliases;
  }

  /**
   * The names `node` binds to a table: an import of a bundle key, a
   * `const` holding a reference, a destructured bundle key, or the
   * parameters of a function in this file that a call hands a reference to.
   */
  private bindingsAt(
    node: Node,
    ancestors: readonly Node[],
    scope: { start: number; end: number },
    file: {
      aliases: readonly Alias[];
      functions: ReadonlyMap<string, Node>;
      program: Program;
    }
  ): Alias[] {
    const { aliases, functions, program } = file;
    const inside = [...ancestors, node];
    switch (node.type) {
      case "ImportSpecifier": {
        const table = this.bundleKeys.get(keyName(node.imported) ?? "");
        return table === undefined
          ? []
          : [
              {
                name: node.local.name,
                start: program.start,
                end: program.end,
                table,
              },
            ];
      }
      case "VariableDeclarator":
        return node.id.type === "Identifier" &&
          node.init &&
          this.referencesIn(node.init, inside, aliases)
          ? [
              {
                name: node.id.name,
                ...scope,
                table: this.tableOf(node.init, aliases),
              },
            ]
          : [];
      case "ObjectPattern":
        return node.properties.flatMap(property => {
          if (property.type !== "Property") return [];
          const name = keyName(property.key);
          const table = name === null ? undefined : this.bundleKeys.get(name);
          const bound =
            property.value.type === "AssignmentPattern"
              ? property.value.left
              : property.value;
          return table !== undefined && bound.type === "Identifier"
            ? [{ name: bound.name, ...scope, table }]
            : [];
        });
      case "CallExpression": {
        const fn =
          node.callee.type === "Identifier"
            ? functions.get(node.callee.name)
            : undefined;
        if (fn?.type !== "FunctionDeclaration") return [];
        return node.arguments.flatMap((argument, index) => {
          const param = boundParameter(fn.params[index]);
          return param !== null && this.referencesIn(argument, inside, aliases)
            ? [
                {
                  name: param,
                  start: fn.start,
                  end: fn.end,
                  table: this.tableOf(argument, aliases),
                },
              ]
            : [];
        });
      }
      default:
        return [];
    }
  }

  /**
   * Whether an argument is a reference, or a choice between values one of
   * which is (`cond ? ACTIVITY_TABLE : AUTH_TABLE`).
   */
  private referencesIn(
    node: Node,
    ancestors: readonly Node[],
    aliases: readonly Alias[]
  ): boolean {
    // Each step down keeps the node it leaves as the next one's parent, so a
    // value under a cast (`auditLog as X`) is judged with the cast above it,
    // as the walk sees it, rather than with the declaration it sits in.
    const inside = [...ancestors, node];
    if (TRANSPARENT.has(node.type)) {
      return this.referencesIn(
        (node as Node & { expression: Node }).expression,
        inside,
        aliases
      );
    }
    if (node.type === "ConditionalExpression") {
      return (
        this.referencesIn(node.consequent, inside, aliases) ||
        this.referencesIn(node.alternate, inside, aliases)
      );
    }
    if (node.type === "LogicalExpression") {
      return (
        this.referencesIn(node.left, inside, aliases) ||
        this.referencesIn(node.right, inside, aliases)
      );
    }
    return this.isReference(node, ancestors, aliases);
  }

  /** What a reference does with the table, read from what encloses it. */
  private classify(
    source: Source,
    node: Node,
    ancestors: readonly Node[]
  ): Omit<LogReference, "file" | "line" | "in"> {
    const { at, depth } = usedValue(node, ancestors);
    const parent = ancestors[depth];
    const text = (n: Node) => textOf(source, n).slice(0, 240);

    // Exported, by name or bound to an exported name: whoever imports it is
    // in another file, which this scan does not follow from here. Named by
    // the name it is exported under, so a list of exports that are expected
    // does not also excuse one under another name.
    const exported = exportedName(node, at, ancestors, depth);
    if (exported !== null) {
      return {
        use: "handed-on",
        to: `an export (${exported})`,
        text: text(parent ?? node),
      };
    }
    // An object key placing the table itself (`{ audit_log: … }`).
    if (node.type === "Property") {
      return { use: "handed-on", to: "an object", text: text(node) };
    }
    // Built into a longer string: a statement, if what comes before it ends
    // in a write, and otherwise a name handed on in a form this scan cannot
    // read through.
    if (
      parent?.type === "BinaryExpression" &&
      !COMPARISONS.has(parent.operator)
    ) {
      const before = textOf(source, parent.left).replace(/["'`+\s]+/g, " ");
      return parent.right === at && RAW_WRITE_TAIL.test(before.trimEnd())
        ? { use: "raw-write", text: text(parent) }
        : { use: "handed-on", to: "a concatenation", text: text(parent) };
    }
    const quiet = quietUse(at, parent);
    if (quiet && parent) return { use: quiet, text: text(parent) };
    if (parent?.type === "CallExpression" && parent.callee !== at) {
      return {
        ...this.callUse(source, parent, at, ancestors.slice(0, depth)),
        text: text(parent),
      };
    }
    return {
      use: "handed-on",
      to: HANDED_TO[parent?.type ?? ""] ?? parent?.type ?? "the file",
      text: text(parent ?? node),
    };
  }

  /** What a call does with the table it is handed as `at`. */
  private callUse(
    source: Source,
    call: Node & { type: "CallExpression" },
    at: Node,
    above: readonly Node[]
  ): Pick<LogReference, "use" | "sets" | "to"> {
    const method = calledName(call.callee);
    if (method !== null && call.arguments[0] === at && method in WRITE_CALLS) {
      const use = WRITE_CALLS[method];
      return use === "update"
        ? { use, sets: this.updatedKeys(call, above) }
        : { use };
    }
    if (method !== null && READ_CALLS.has(method)) return { use: "read" };
    // A function of this file that the table is passed to is followed
    // through its parameter (`aliasesIn`), so what it does there is
    // reported where it does it: only when that parameter is one the scan
    // binds (a plain name, or one with a default). A destructured or rest
    // parameter is not followed, so the call is reported as handing the
    // table on.
    const local =
      call.callee.type === "Identifier"
        ? this.localFunction(source, call.callee.name)
        : undefined;
    if (local) {
      const index = call.arguments.findIndex(argument => argument === at);
      if (index >= 0 && boundParameter(local.params[index]) !== null) {
        return { use: "followed" };
      }
    }
    return { use: "handed-on", to: method ?? textOf(source, call.callee) };
  }

  /** The parameters of the function this file declares as `name`, if any. */
  private localFunction(
    source: Source,
    name: string
  ): { params: readonly Node[] } | undefined {
    let found: { params: readonly Node[] } | undefined;
    walk(source.program, node => {
      if (node.type === "FunctionDeclaration" && node.id?.name === name) {
        found = { params: node.params };
      }
      return found === undefined;
    });
    return found;
  }

  /**
   * The keys an update sets: Drizzle's `.update(t).set({…})`, or an
   * adapter's `update(t, {…})`. Spreads of object literals and of a choice
   * between them are read through; anything else makes the keys unknown.
   */
  private updatedKeys(
    call: Node,
    above: readonly Node[]
  ): string[] | undefined {
    if (call.type !== "CallExpression") return undefined;
    const data = call.arguments[1];
    if (data) return keysOf(data);
    const member = above[above.length - 1];
    const setCall = above[above.length - 2];
    if (
      member?.type === "MemberExpression" &&
      member.object === call &&
      member.property.type === "Identifier" &&
      member.property.name === "set" &&
      setCall?.type === "CallExpression" &&
      setCall.arguments[0]
    ) {
      return keysOf(setCall.arguments[0]);
    }
    return undefined;
  }
}

/**
 * The value a reference is used as: itself, or the wrapper or choice that
 * passes it on unchanged, with the index of what encloses that.
 */
function usedValue(
  node: Node,
  ancestors: readonly Node[]
): { at: Node; depth: number } {
  let at = node;
  let depth = ancestors.length - 1;
  while (depth >= 0) {
    const up = ancestors[depth];
    const passes =
      TRANSPARENT.has(up.type) ||
      (up.type === "ConditionalExpression" && up.test !== at) ||
      up.type === "LogicalExpression";
    if (!passes) break;
    at = up;
    depth--;
  }
  return { at, depth };
}

/**
 * A use that neither writes nor hands the table on: a column of it
 * (`auditLog.createdAt`), a name bound to it (followed as an alias of its
 * own), or a question about it (compared, tested, asked its type, or an
 * operand of a SQL template).
 */
function quietUse(at: Node, parent: Node | undefined): LogUse | null {
  if (!parent) return null;
  if (parent.type === "MemberExpression" && parent.object === at) {
    return "column";
  }
  if (parent.type === "VariableDeclarator" && parent.init === at) {
    return "bound";
  }
  const tested =
    (parent.type === "BinaryExpression" && COMPARISONS.has(parent.operator)) ||
    parent.type === "SwitchCase" ||
    parent.type === "UnaryExpression" ||
    parent.type === "TaggedTemplateExpression" ||
    ((parent.type === "IfStatement" ||
      parent.type === "ConditionalExpression") &&
      parent.test === at);
  return tested ? "read" : null;
}

/**
 * Whether a string here is a value, rather than a member's or an object's key
 * (read where the member or the property is) or a module specifier.
 */
function isNameInValuePosition(node: Node, parent: Node | undefined): boolean {
  if (parent?.type === "MemberExpression") return parent.property !== node;
  if (parent?.type === "Property") return parent.key !== node;
  return (
    parent?.type !== "ImportDeclaration" &&
    parent?.type !== "ExportNamedDeclaration"
  );
}

/**
 * Whether `at` is the value an exported `const` is bound to
 * (`export const LOG = "audit_log"`).
 */
function exportedBinding(
  at: Node,
  ancestors: readonly Node[],
  depth: number
): boolean {
  const declarator = ancestors[depth];
  return (
    declarator?.type === "VariableDeclarator" &&
    declarator.init === at &&
    ancestors[depth - 1]?.type === "VariableDeclaration" &&
    ancestors[depth - 2]?.type === "ExportNamedDeclaration"
  );
}

/**
 * The name a reference is exported under, or null for one not exported: an
 * `export { local as name }`, an `export const name = <reference>`, a
 * destructured `export const { auditLog: name } = …`, or `export default`.
 */
function exportedName(
  node: Node,
  at: Node,
  ancestors: readonly Node[],
  depth: number
): string | null {
  if (node.type === "ExportSpecifier") return keyName(node.exported);
  if (node.type === "Property" && exportedPattern(ancestors)) {
    const bound =
      node.value.type === "AssignmentPattern" ? node.value.left : node.value;
    return bound.type === "Identifier" ? bound.name : "a pattern";
  }
  if (exportedBinding(at, ancestors, depth)) {
    const declarator = ancestors[depth];
    return declarator?.type === "VariableDeclarator" &&
      declarator.id.type === "Identifier"
      ? declarator.id.name
      : "a binding";
  }
  return ancestors[depth]?.type === "ExportDefaultDeclaration"
    ? "default"
    : null;
}

/**
 * Whether the object pattern a property sits in is the binding of an
 * exported `const` (`export const { auditLog: SEC } = schema`).
 */
function exportedPattern(ancestors: readonly Node[]): boolean {
  const n = ancestors.length;
  const pattern = ancestors[n - 1];
  const declarator = ancestors[n - 2];
  return (
    pattern?.type === "ObjectPattern" &&
    declarator?.type === "VariableDeclarator" &&
    declarator.id === pattern &&
    ancestors[n - 3]?.type === "VariableDeclaration" &&
    ancestors[n - 4]?.type === "ExportNamedDeclaration"
  );
}

/** The name a call is made by: a method's, or a plain function's. */
function calledName(callee: Node): string | null {
  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.property.type === "Identifier"
  ) {
    return callee.property.name;
  }
  return callee.type === "Identifier" ? callee.name : null;
}

/** Whether an identifier here is a value being read, not a name being bound. */
function isValuePosition(node: Node, ancestors: readonly Node[]): boolean {
  const parent = ancestors[ancestors.length - 1];
  if (!parent || NAMING_PARENTS.has(parent.type)) return false;
  if (parent.type === "VariableDeclarator") return parent.init === node;
  if (parent.type === "MemberExpression") {
    return parent.object === node || parent.computed;
  }
  if (parent.type === "Property") {
    // In a destructuring the names are bindings; in an object literal the
    // value is read, and a shorthand's one name is that value.
    return (
      ancestors[ancestors.length - 2]?.type !== "ObjectPattern" &&
      (parent.shorthand || parent.value === node)
    );
  }
  return true;
}

/** Where an identifier names something rather than reading a value. */
const NAMING_PARENTS: ReadonlySet<string> = new Set([
  "ImportSpecifier",
  "ImportDefaultSpecifier",
  "ImportNamespaceSpecifier",
  "ExportSpecifier",
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "AssignmentPattern",
  "ObjectPattern",
  "ArrayPattern",
  "RestElement",
  "LabeledStatement",
  "BreakStatement",
  "ContinueStatement",
  "MethodDefinition",
  "PropertyDefinition",
]);

/**
 * The binding an identifier reads: the innermost in-scope alias of its name,
 * so a function's own binding wins over the file's.
 */
function aliasAt(node: Node, aliases: readonly Alias[]): Alias | undefined {
  if (node.type !== "Identifier") return undefined;
  let found: Alias | undefined;
  for (const a of aliases) {
    if (a.name !== node.name || node.start < a.start || node.end > a.end) {
      continue;
    }
    const narrower = !found || a.end - a.start < found.end - found.start;
    // At one scope the table's binding wins over the plain declaration of
    // the same name, which is that binding's own declaration.
    const sameScopeAlias =
      found !== undefined &&
      found.shadow === true &&
      a.shadow !== true &&
      a.end - a.start === found.end - found.start;
    if (narrower || sameScopeAlias) found = a;
  }
  return found?.shadow ? undefined : found;
}

/**
 * The names a parameter list or a declaration introduces, as plain
 * declarations holding no table, each visible where the language makes it:
 * a parameter in its function, a variable in its function or the file.
 */
function declarationsAt(
  node: Node,
  ancestors: readonly Node[],
  program: Program
): Alias[] {
  const declared = (names: string[], range: { start: number; end: number }) =>
    names.map(name => ({
      name,
      ...range,
      table: undefined,
      shadow: true as const,
    }));
  if (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  ) {
    return declared(node.params.flatMap(namesIn), {
      start: node.start,
      end: node.end,
    });
  }
  if (node.type === "VariableDeclarator") {
    return declared(namesIn(node.id), scopeOf(ancestors, program));
  }
  return [];
}

/** Every name a binding pattern binds. */
function namesIn(pattern: Node): string[] {
  switch (pattern.type) {
    case "Identifier":
      return [pattern.name];
    case "AssignmentPattern":
      return namesIn(pattern.left);
    case "RestElement":
      return namesIn(pattern.argument);
    case "ArrayPattern":
      return pattern.elements.flatMap(each => (each ? namesIn(each) : []));
    case "ObjectPattern":
      return pattern.properties.flatMap(each =>
        each.type === "RestElement" ? namesIn(each) : namesIn(each.value)
      );
    default:
      return [];
  }
}

/**
 * The name a parameter binds when the scan can follow a table into it: a
 * plain name, or one with a default. Null for a destructured or rest
 * parameter, or none.
 */
function boundParameter(param: Node | undefined): string | null {
  if (param?.type === "Identifier") return param.name;
  if (param?.type === "AssignmentPattern" && param.left.type === "Identifier") {
    return param.left.name;
  }
  return null;
}

/**
 * The function a node sits in, by the name a reader finds it under: a
 * declaration's or a method's own, or the variable or class field holding
 * an arrow or a function expression; `<module>` outside any.
 */
function enclosingName(source: Source, ancestors: readonly Node[]): string {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const a = ancestors[i];
    if (a.type === "FunctionDeclaration" && a.id) return a.id.name;
    if (a.type === "MethodDefinition" || (a.type === "Property" && a.method)) {
      return textOf(source, a.key);
    }
    const held =
      (a.type === "VariableDeclarator" || a.type === "PropertyDefinition") &&
      (ancestors[i + 1]?.type === "ArrowFunctionExpression" ||
        ancestors[i + 1]?.type === "FunctionExpression");
    if (held) {
      const id = a.type === "VariableDeclarator" ? a.id : a.key;
      if (id.type === "Identifier") return id.name;
    }
  }
  return "<module>";
}

/** A value through the wrappers that only retype it. */
function unwrap(node: Node): Node {
  let at = node;
  while (TRANSPARENT.has(at.type)) {
    at = (at as Node & { expression: Node }).expression;
  }
  return at;
}

/** The keys an object literal sets, through spreads it can read. */
function keysOf(node: Node): string[] | undefined {
  const bare = unwrap(node);
  if (bare.type === "ConditionalExpression") {
    const a = keysOf(bare.consequent);
    const b = keysOf(bare.alternate);
    return a && b ? [...new Set([...a, ...b])] : undefined;
  }
  if (bare.type !== "ObjectExpression") return undefined;
  const keys: string[] = [];
  for (const property of bare.properties) {
    if (property.type === "SpreadElement") {
      const spread = keysOf(property.argument);
      if (!spread) return undefined;
      keys.push(...spread);
      continue;
    }
    if (property.computed) return undefined;
    const name = keyName(property.key);
    if (name === null) return undefined;
    keys.push(name);
  }
  return keys;
}
