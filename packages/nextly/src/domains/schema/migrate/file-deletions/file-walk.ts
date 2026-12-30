/**
 * `FileWalk`: what a walk over one list of statements knows as it goes, and
 * the deletions it finds.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import type { Deletion } from "../data-loss-consent";
import { columnChangeDeletion, outranks } from "../made-not-null";

import { keepsEveryValue, typeSpelling } from "./column-types";
import type { ColumnState } from "./column-types";
import type { FactSource } from "./facts";
import {
  carriedAs,
  carriesEverything,
  readRebuildCopy,
} from "./sqlite-rebuild";
import type { Rebuild, TwinColumn } from "./sqlite-rebuild";
import type { KeyAction, Reach, Step, Token } from "./steps";
import type { AddedKey } from "./table-keys";

/**
 * A live table's columns as the list has left them so far: each name it
 * renamed a column to, with the live column it was, and the live columns no
 * longer under their own name (dropped or renamed away).
 */
interface ColumnNames {
  renamed: Map<string, string>;
  away: Set<string>;
}

/**
 * Every name a statement's tokens hold, lower-cased: a bare or quoted one, and each part of one
 * qualified by a schema. `unsure` where a name is written in a form the scan does not decode
 * (PostgreSQL's `U&"..."`), or is a quoted token with no text: it may be any name.
 */
function namesIn(tokens: readonly Token[]): {
  names: string[];
  unsure: boolean;
} {
  const names: string[] = [];
  let unsure = false;
  for (const token of tokens) {
    if (typeof token === "string") {
      names.push(...token.split(".").map(part => part.toLowerCase()));
    } else if (token.kind === "name") {
      if (token.name === undefined || token.escaped === true) unsure = true;
      else names.push(token.name.toLowerCase());
    }
  }
  return { names, unsure };
}

/** PostgreSQL keeps 63 bytes of a name and cuts the rest, without a word. */
const POSTGRES_NAME_BYTES = 63;

/**
 * Whether the catalog's answer for `name` (`DeletionFacts.nameFree`) can be trusted: the name as
 * a statement writes it is compared with the names the database stores, and the two can differ
 * where the name carries a dot (a schema, or a quoted dot, which the answer does not cover),
 * letters outside ASCII (folded differently here and by each database), or more bytes than
 * PostgreSQL keeps.
 */
function comparableName(name: string, dialect: SupportedDialect): boolean {
  if (name.includes(".")) return false;
  // Only printable ASCII folds the same way everywhere.
  if (!/^[\x20-\x7e]+$/.test(name)) return false;
  return dialect !== "postgresql" || name.length <= POSTGRES_NAME_BYTES;
}

/** One walk over a statement list, following names and collecting deletions. */
export class FileWalk {
  /** Each deletion with the part of the list (a file of a run) whose statement made it. */
  readonly found: { deletion: Deletion; part: number }[] = [];
  private readonly seen = new Set<string>();
  /** The part the statement being read belongs to. */
  private part = 0;
  /**
   * Each table name the list has given a meaning: the live table it reaches
   * (followed through renames), or null for one the list made itself.
   */
  private readonly origins = new Map<string, string | null>();
  /** Per live table, its columns as the list has left them. */
  private readonly columnNames = new Map<string, ColumnNames>();
  /** Per live table, the columns the list added, by the names they have now. */
  private readonly madeColumns = new Map<string, Set<string>>();
  /** Each temporary table's name, with what the name reached before it. */
  private readonly shadowed = new Map<string, string | null | undefined>();
  /** Per table, the tables the list made its descendants. */
  private readonly attached = new Map<string, Set<string>>();
  /**
   * The tables the run makes first (`FactSource.madeFirst`) that a statement other than a
   * plain write of rows has named: such a name may no longer reach the plain table the run
   * made, so a write to it is spared nothing.
   */
  private readonly renamed = new Set<string>();
  /** Every name a statement before the one being read holds (`saw`). */
  private readonly mentioned = new Set<string>();
  /** Whether such a statement held a name the reading could not be sure of. */
  private mentionedUnsure = false;
  /** The tables a conditional create made the run's own (`createIfAbsent`). */
  private readonly madeIfAbsent = new Set<string>();
  /** The functions the list defines, by the last part of their names; `*` for one it cannot name. */
  private readonly functions = new Set<string>();
  /** The foreign keys the list added, in order; `parent` undefined where it is not decided which table it is. */
  private readonly addedKeys: {
    parent: string | undefined;
    child: string;
    /** The app's own table a child written with its schema may be. */
    mayBe: string | undefined;
    live: boolean;
    columns: string[];
    onDelete: KeyAction;
  }[] = [];

  /**
   * Per live table and column (`table` NUL `column`), the type and
   * nullability the list's last change of it left, each undefined when not
   * known: a later change is judged against them rather than the live ones.
   */
  private readonly changedColumns = new Map<string, ColumnState>();

  constructor(
    private readonly facts: FactSource,
    private readonly dialect: SupportedDialect
  ) {}

  /**
   * Notes each table the run makes first that `tokens`, a statement not read as a plain write
   * of rows, names: bare, quoted, or qualified by a schema.
   */
  named(tokens: readonly Token[]): void {
    for (const table of namesIn(tokens).names) {
      if (this.facts.madeFirst(table)) this.renamed.add(table);
    }
  }

  /** The live table a name reaches here, or null for one the list made. */
  private origin(name: string): string | null {
    const origin = this.origins.get(name);
    return origin === undefined ? name : origin;
  }

  private columnsOf(table: string): ColumnNames {
    const names = this.columnNames.get(table) ?? {
      renamed: new Map<string, string>(),
      away: new Set<string>(),
    };
    this.columnNames.set(table, names);
    return names;
  }

  /** The live column a column name of a live table reaches here. */
  private columnOrigin(table: string, column: string): string {
    return this.columnNames.get(table)?.renamed.get(column) ?? column;
  }

  /** The name a live column has here, or undefined once it is gone. */
  private currentColumn(table: string, live: string): string | undefined {
    const names = this.columnNames.get(table);
    for (const [current, origin] of names?.renamed ?? []) {
      if (origin === live) return current;
    }
    return names?.away.has(live) === true ? undefined : live;
  }

  /** The statements read next belong to `part`. */
  enter(part: number): void {
    this.part = part;
  }

  /** Records a deletion, once per part by kind, table and column. */
  private emit(deletion: Deletion): void {
    const key =
      deletion.kind === "unnamed"
        ? `unnamed:${deletion.description}:${deletion.fingerprint ?? ""}`
        : deletion.kind === "column"
          ? `column:${deletion.table}.${deletion.column}`
          : `${deletion.kind}:${deletion.table}`;
    const once = `${String(this.part)}|${key}`;
    if (this.seen.has(once)) {
      // A later change that loses values outranks an earlier NOT NULL on the same column.
      const held = this.found.findIndex(
        f => f.part === this.part && outranks(deletion, f.deletion)
      );
      if (held !== -1) this.found[held] = { deletion, part: this.part };
      return;
    }
    this.seen.add(once);
    this.found.push({ deletion, part: this.part });
  }

  apply(step: Step): void {
    if (this.applyToTable(step) || this.applyToColumn(step)) return;
    this.applyToCode(step);
  }

  /** A step on a table or its rows; false for any other. */
  private applyToTable(step: Step): boolean {
    switch (step.kind) {
      case "create":
        if (step.conditional === true) this.createIfAbsent(step.table);
        else this.create(step.table, step.temporary === true);
        return true;
      case "drop":
        this.drop(step.table, step.temporary === true, step.ifExists === true);
        return true;
      case "rows":
        this.removeRows(step);
        return true;
      case "writes":
        this.write(step);
        return true;
      case "rename-table":
        this.renameTable(step.from, step.to);
        return true;
      case "add-key":
        this.addKey(step);
        return true;
      case "inherit":
        this.inherit(step.parent, step.child);
        return true;
      default:
        return false;
    }
  }

  /** A step on a column; false for any other. */
  private applyToColumn(step: Step): boolean {
    switch (step.kind) {
      case "column":
        this.changeColumn(step);
        return true;
      case "drop-column":
        this.dropColumn(step.table, step.column);
        return true;
      case "add-column":
        this.addColumn(step.table, step.column);
        return true;
      case "rename-column":
        this.renameColumn(step.table, step.from, step.to);
        return true;
      default:
        return false;
    }
  }

  /** A step that runs or defines code, or that could not be read. */
  private applyToCode(step: Step): void {
    switch (step.kind) {
      case "create-function":
        this.functions.add(step.name);
        return;
      case "calls":
        this.call(step);
        return;
      case "unread":
        this.emit(unnamedOf(step));
        return;
      default:
        return;
    }
  }

  /** The name a table goes by in the walk's keys: its live table, or the run's own name. */
  private identity(name: string): string {
    return this.origin(name) ?? name;
  }

  /** Whether `column` of live `table` is one the list itself added. */
  private made(table: string, column: string): boolean {
    return this.madeColumns.get(table)?.has(column) === true;
  }

  private create(table: string, temporary: boolean): void {
    // A temporary table shadows the name until it is dropped again.
    if (temporary) this.shadowed.set(table, this.origins.get(table));
    // A table already there is not the run's: its file may be adopted rather
    // than run, and the live rows stay. Unknown counts as there.
    else if (
      this.origin(table) !== null &&
      this.facts.liveTable(table) !== false
    )
      return;
    this.origins.set(table, null);
  }

  /**
   * A table created only if absent (`CREATE TABLE IF NOT EXISTS`). Where a
   * relation has the name already the statement makes nothing and says
   * nothing, so the name keeps what it meant unless this statement is sure
   * to be what creates the table:
   * - the walk has not resolved the name: a rename onto it, a table the list
   *   made or a temporary one shadowing it stand as they are;
   * - no earlier statement of the run names it in any form, or holds a name
   *   the reading cannot be sure of: the walk does not follow every statement
   *   (a rename with a schema, a view, a partition attached), and one of them
   *   may have given the name to something live;
   * - the name is one the catalog's answer can be trusted for
   *   (`comparableName`);
   * - the catalog says no relation of any kind has the name before the run.
   * Then the table holds only what the run puts in it, as one created
   * plainly does, until a statement the walk does not follow alters it
   * (`unfollowed`).
   */
  private createIfAbsent(table: string): void {
    if (this.origins.has(table) || this.shadowed.has(table)) return;
    if (this.mentionedUnsure || this.mentioned.has(table)) return;
    if (!comparableName(table, this.dialect)) return;
    if (this.facts.nameFree(table) !== true) return;
    this.origins.set(table, null);
    this.madeIfAbsent.add(table);
  }

  /**
   * Notes every name `tokens`, a statement the walk is done with, holds
   * (`namesIn`): what a later conditional create asks (`createIfAbsent`). A
   * name the reading cannot be sure of counts as every name.
   */
  saw(tokens: readonly Token[]): void {
    const { names, unsure } = namesIn(tokens);
    for (const name of names) this.mentioned.add(name);
    this.mentionedUnsure ||= unsure;
  }

  /**
   * `tokens` is a statement the walk read nothing of (a rename with a schema,
   * a partition attached, a table made to inherit): where it alters a table
   * and names one a conditional create made, the name may now reach something
   * else, so the table is the run's own no longer and is judged as a live one.
   */
  unfollowed(tokens: readonly Token[]): void {
    if (tokens[0] !== "ALTER") return;
    const { names, unsure } = namesIn(tokens);
    for (const table of this.madeIfAbsent) {
      if (!unsure && !names.includes(table)) continue;
      this.madeIfAbsent.delete(table);
      if (this.origins.get(table) === null) this.origins.delete(table);
    }
  }

  private drop(name: string, temporary: boolean, ifExists = false): void {
    if (this.shadowed.has(name)) {
      // Dropping a temporary table loses only what the run put in it, and
      // the name reaches what it reached before again.
      const before = this.shadowed.get(name);
      this.shadowed.delete(name);
      if (before === undefined) this.origins.delete(name);
      else this.origins.set(name, before);
      return;
    }
    // A temporary drop of a name the run made no temporary table for drops
    // a session's temporary table, never the live one.
    if (temporary) return;
    const table = this.origin(name);
    if (table !== null) {
      this.emit({
        kind: "table",
        table,
        ...this.translationsTableOf(table, ifExists),
      });
    }
    this.origins.set(name, null);
  }

  /**
   * `{ translates: X }` where `table` is the translations table of `X`: named
   * `<X>_locales` and, where it stands, holding `_locale` with `_parent` a
   * foreign key to `X`, as every translations table is made. Neither a name
   * nor two column names prove it of a table that stands: an entity's own
   * table, or one a plugin made, may be named and laid out so.
   *
   * A drop written `IF EXISTS` (`ifExists`, a delete file's) of one the facts
   * say is not there deletes nothing, however it is named, and goes with the
   * table it would translate. Only so written: facts read from a snapshot
   * (`migrate:create`) never hold a translations table, and a plain drop of one
   * there (translation turned off) is the table's own deletion.
   */
  private translationsTableOf(
    table: string,
    ifExists: boolean
  ): { translates?: string } {
    const suffix = "_locales";
    if (!table.endsWith(suffix) || table.length <= suffix.length) return {};
    const owner = table.slice(0, -suffix.length);
    if (ifExists && this.facts.liveTable(table) === false) {
      return { translates: owner };
    }
    const live = this.facts.liveColumns(table);
    const parent = this.facts.keyTargets(table)?.get("_parent");
    if (live?.has("_locale") !== true || parent?.includes(owner) !== true) {
      return {};
    }
    return { translates: owner };
  }

  private changeColumn(step: Extract<Step, { kind: "column" }>): void {
    const table = this.origin(step.table);
    if (table === null) return;
    if (!this.made(table, step.column)) {
      const live = this.columnOrigin(table, step.column);
      const before = this.columnNow(table, live);
      const keeps = (change: Extract<Step, { kind: "column" }>): boolean =>
        keepsEveryValue(before, change, this.dialect, {
          keepsCharacterSet: () => this.facts.keepsCharacterSet(table, live),
          unseenCollation: this.facts.unseenCollation,
        });
      if (!keeps(step)) {
        this.emit(
          columnChangeDeletion(table, live, step, before.notNull, keeps)
        );
      }
      this.changedColumns.set(`${table}\0${live}`, {
        type: step.typeKept === true ? before.type : step.to,
        notNull: step.notNull ?? before.notNull,
        // A restatement naming no collation gives the column its table's default.
        collation:
          step.typeKept === true ? before.collation : (step.collation ?? null),
      });
    }
    this.rewrite(table);
  }

  /** Live `column` as the list has left it so far. */
  private columnNow(table: string, column: string): ColumnState {
    return (
      this.changedColumns.get(`${table}\0${column}`) ?? {
        type: this.facts.liveType(table, column),
        notNull: this.facts.liveNotNull(table, column),
        collation: this.facts.liveCollation(table, column),
      }
    );
  }

  /**
   * PostgreSQL's conversion of a column rewrites its live table and re-checks
   * every row against the table's CHECK constraints: one calling a function
   * runs it, which only blanket consent covers (`HiddenCode.rewrite`).
   */
  private rewrite(table: string): void {
    const runs = this.facts.hiddenCode(table, "rewrite");
    if (runs === false) return;
    this.emit({
      kind: "unnamed",
      description:
        runs === true
          ? `converting a column of ${table} re-checks its CHECK constraints, which call a function and may delete other data`
          : `converting a column of ${table} re-checks CHECK constraints that could not be read`,
    });
  }

  private dropColumn(name: string, column: string): void {
    const table = this.origin(name);
    if (table === null) return;
    if (this.made(table, column)) {
      this.madeColumns.get(table)?.delete(column);
      return;
    }
    const live = this.columnOrigin(table, column);
    this.emit({ kind: "column", table, column: live, dropped: true });
    const names = this.columnsOf(table);
    names.renamed.delete(column);
    names.away.add(live);
  }

  private addColumn(name: string, column: string): void {
    const table = this.origin(name);
    if (table === null) return;
    // A column the live table may already hold is not the run's own.
    const live = this.facts.liveColumns(table);
    if (live === undefined || live.has(column)) return;
    const made = this.madeColumns.get(table) ?? new Set<string>();
    made.add(column);
    this.madeColumns.set(table, made);
  }

  private addKey(step: AddedKey): void {
    const child = this.origin(step.table);
    const dot = step.table.indexOf(".");
    this.addedKeys.push({
      parent:
        step.references === undefined
          ? undefined
          : this.identity(step.references),
      child: this.identity(step.table),
      mayBe: dot === -1 ? undefined : this.identity(step.table.slice(dot + 1)),
      // A table the run makes holds only its own rows; one made only if absent
      // that stands already keeps the keys it has, which the live reading follows.
      live: child !== null && step.declared !== true,
      columns:
        child === null
          ? step.columns
          : step.columns.map(column => this.columnOrigin(child, column)),
      onDelete: step.onDelete,
    });
  }

  private renameTable(from: string, to: string): void {
    if (this.shadowed.has(from)) {
      // A temporary table renamed away gives its old name back to what it
      // shadowed, and shadows its new one instead.
      const before = this.shadowed.get(from);
      this.shadowed.delete(from);
      this.shadowed.set(to, this.origins.get(to));
      if (before === undefined) this.origins.delete(from);
      else this.origins.set(from, before);
      this.origins.set(to, null);
      return;
    }
    this.origins.set(to, this.origin(from));
    this.origins.set(from, null);
    // A table a conditional create made is still that table under its new name: a statement
    // the walk does not follow that alters it there ends the run's hold on it (`unfollowed`).
    if (this.madeIfAbsent.delete(from)) this.madeIfAbsent.add(to);
  }

  private renameColumn(name: string, from: string, to: string): void {
    const table = this.origin(name);
    if (table === null) return;
    if (this.made(table, from)) {
      this.madeColumns.get(table)?.delete(from);
      this.addColumn(name, to);
      return;
    }
    const column = this.columnOrigin(table, from);
    const names = this.columnsOf(table);
    names.renamed.delete(from);
    if (to === column) {
      names.away.delete(column);
    } else {
      names.renamed.set(to, column);
      names.away.add(column);
    }
  }

  /** A statement calling a function the list defined, or one that may delete. */
  private call(step: Extract<Step, { kind: "calls" }>): void {
    const deleting =
      this.functions.has("*") ||
      step.names.some(
        name => this.functions.has(name) || this.facts.mayDeleteThrough(name)
      );
    if (deleting) this.emit(unnamedOf(step));
  }

  /**
   * A removal of the rows of the table `name` means, and of what its foreign
   * keys reach: the live keys as read before the run, and the keys the list
   * itself added before this statement, from a table the list made as well.
   */
  private removeRows(step: Extract<Step, { kind: "rows" }>): void {
    const table = this.origin(step.table);
    if (table !== null) this.emit({ kind: "rows", table });
    // The live tables whose rows go, for the triggers they fire.
    const removed = table === null ? [] : [table];
    // Without ONLY, PostgreSQL's DELETE and TRUNCATE reach every descendant.
    if (table !== null && step.only !== true && step.removal !== "partition") {
      removed.push(...this.descendants(table));
    }
    // No key of a table that lasts references a temporary one.
    if (step.reach !== "none" && !this.shadowed.has(step.table)) {
      const start = [this.identity(step.table), ...removed.slice(1)];
      removed.push(...this.reach(start, table !== null, step.reach));
    }
    // A MySQL partition truncated fires none of its table's triggers.
    if (step.removal !== "partition") this.hidden(removed, "rows removed from");
  }

  /**
   * Every live table the keys reach from `start` (the first maybe one the list
   * made, when `live` is false), named; the live tables reached.
   */
  private reach(
    start: readonly string[],
    live: boolean,
    reach: Reach
  ): string[] {
    const queue = start.map((table, at) => ({
      table,
      askLive: at > 0 || live,
    }));
    const visited = new Set<string>();
    const removed: string[] = [];
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      if (visited.has(next.table)) continue;
      visited.add(next.table);
      const reached = next.askLive ? this.reachLive(next.table, reach) : [];
      removed.push(...reached);
      // A live table its keys reach may be one the list added a key to.
      queue.push(...reached.map(other => ({ table: other, askLive: false })));
      const added = this.reachAdded(next.table, reach);
      removed.push(...added.filter(key => key.askLive).map(key => key.table));
      queue.push(...added);
    }
    return removed;
  }

  /** The descendants a removal of `table`'s rows reaches, named; none when unreadable, which only blanket consent covers. */
  private descendants(table: string): readonly string[] {
    const found = this.facts.descendantsOf(table);
    if (found === undefined) {
      this.emit({
        kind: "unnamed",
        description: `rows removed from tables that inherit from ${table} or partition it, which could not be read`,
      });
    }
    const all = [...(found ?? []), ...this.attachedTo(table)];
    for (const other of all) this.emit({ kind: "rows", table: other });
    return all;
  }

  /** The live tables the list made descendants of `table`, followed through their own. */
  private attachedTo(table: string): string[] {
    const found: string[] = [];
    const queue = [table];
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      for (const child of this.attached.get(next) ?? []) {
        if (found.includes(child)) continue;
        found.push(child);
        queue.push(child);
      }
    }
    return found.filter(child => this.origin(child) !== null);
  }

  private inherit(parent: string, child: string): void {
    const key = this.identity(parent);
    const children = this.attached.get(key) ?? new Set<string>();
    children.add(this.identity(child));
    this.attached.set(key, children);
  }

  /**
   * Code a live table carries runs when a row change reaches it (`HiddenCode`):
   * each such table stands for a deletion only blanket consent covers, as does
   * one whose code could not be read. `change` says how its rows are reached.
   */
  private hidden(tables: readonly string[], change: string): void {
    for (const table of new Set(tables)) {
      const runs = this.facts.hiddenCode(table, "rows");
      if (runs === false) continue;
      this.emit({
        kind: "unnamed",
        description:
          runs === true
            ? `${change} ${table} run code the table carries (a trigger, a rule, or a default or check calling a function), which may delete other data`
            : `${change} ${table} may run code the table carries, which could not be read`,
      });
    }
  }

  /**
   * Rows written to a live table run the code it carries; a table the list
   * made holds only the run's rows, and code the list defines makes the write
   * unread before it gets here (`placed`).
   */
  private write(step: Extract<Step, { kind: "writes" }>): void {
    const table = this.origin(step.table);
    if (table === null) return;
    // A table the run makes itself before the list runs, which the database
    // lacks now, is a plain table with no code and no descendants when the
    // statement reaches it: nothing of it is unread, there is nothing to read.
    // A first deploy writes a Builder collection's registry rows so. Only where
    // the catalog says the table is not there: one that is, or may be, is
    // judged as any live table, and so is every other table the database lacks,
    // and this one once a statement that is not a plain write has named it.
    if (
      this.facts.madeFirst(table) &&
      !this.renamed.has(table) &&
      this.facts.liveTable(table) === false
    ) {
      return;
    }
    // Without ONLY, PostgreSQL writes through a parent reach its descendants
    // (an UPDATE their rows, an INSERT into a partitioned table its
    // partitions), whose own code runs.
    const written =
      step.only === true ? [table] : [table, ...this.writtenDescendants(table)];
    this.hidden(written, "rows written to");
  }

  /** The descendants a write through `table` may reach; none when unreadable, which only blanket consent covers. */
  private writtenDescendants(table: string): readonly string[] {
    const found = this.facts.descendantsOf(table);
    if (found === undefined) {
      this.emit({
        kind: "unnamed",
        description: `rows written to tables that inherit from ${table} or partition it, whose triggers could not be read`,
      });
    }
    return [...(found ?? []), ...this.attachedTo(table)];
  }

  /** What the live keys of `table` reach, named; the tables reached. */
  private reachLive(table: string, reach: Reach): readonly string[] {
    const reached =
      reach === "delete"
        ? this.facts.cascadeFrom(table)
        : this.facts.truncateCascadeFrom(table);
    const nulled = reach === "delete" ? this.facts.nulledBy(table) : [];
    if (reached === undefined || nulled === undefined) {
      // Fails closed: tables nobody could read cannot be named, so only
      // consent without targets covers them.
      this.emit({
        kind: "unnamed",
        description:
          reach === "delete"
            ? `rows removed from tables ${table}'s foreign keys cascade to, which could not be read`
            : `rows removed from tables TRUNCATE ${table} CASCADE also empties, which could not be read`,
      });
      return [];
    }
    for (const other of reached) this.emit({ kind: "rows", table: other });
    for (const { table: on, column } of nulled) {
      this.emit({ kind: "column", table: on, column });
    }
    // Blanking a key updates the child's rows, which runs the code it carries.
    this.hidden(
      nulled.map(({ table: on }) => on),
      "rows changed in"
    );
    return reached;
  }

  /**
   * What the keys the list added on `table` do, and those on a table not
   * decided, which may be it: a cascade (or a TRUNCATE CASCADE, whatever the
   * action) removes a live child's rows, a SET NULL or SET DEFAULT blanks its
   * key columns. Returns the children to follow on.
   */
  private reachAdded(
    table: string,
    reach: Reach
  ): { table: string; askLive: boolean }[] {
    const follow: { table: string; askLive: boolean }[] = [];
    for (const key of this.addedKeys) {
      if (key.parent !== undefined && key.parent !== table) continue;
      if (reach === "truncate" || key.onDelete === "cascade") {
        if (key.live) this.emit({ kind: "rows", table: key.child });
        follow.push({ table: key.child, askLive: key.live });
        if (key.mayBe !== undefined) {
          follow.push({ table: key.mayBe, askLive: false });
        }
      } else if (key.live && key.onDelete !== "none") {
        this.blank(key.child, key.columns);
      }
    }
    return follow;
  }

  /** The key columns of live `table` a SET NULL or SET DEFAULT blanks; a column the list added holds only its own values. */
  private blank(table: string, columns: readonly string[]): void {
    for (const column of columns) {
      if (!this.made(table, column))
        this.emit({ kind: "column", table, column });
    }
    this.hidden([table], "rows changed in");
  }

  /**
   * One live column of a rebuilt table: named when the twin does not carry
   * it, or carries it converted (an unreadable type counts as converted), and
   * followed under the name the twin gives it. `filled` is the copy's
   * twin-to-source columns, undefined without a single copy from the table,
   * when a column the twin declares counts as carried.
   */
  private rebuildColumn(
    table: string,
    liveColumn: string,
    declared: ReadonlyMap<string, TwinColumn>,
    filled: ReadonlyMap<string, string> | undefined,
    after: ColumnNames
  ): void {
    const current = this.currentColumn(table, liveColumn);
    const twinColumn =
      current === undefined
        ? undefined
        : declared.get(carriedAs(current, declared, filled) ?? "");
    if (twinColumn === undefined) {
      // Gone before the rebuild already, or left out by it: dropped with the old table.
      if (current !== undefined) {
        this.emit({ kind: "column", table, column: liveColumn, dropped: true });
      }
      after.away.add(liveColumn);
      return;
    }
    const liveType = this.facts.liveType(table, liveColumn);
    if (liveType === undefined || typeSpelling(liveType) !== twinColumn.type) {
      this.emit({ kind: "column", table, column: liveColumn });
    }
    if (twinColumn.name !== liveColumn) {
      after.renamed.set(twinColumn.name, liveColumn);
      after.away.add(liveColumn);
    }
  }

  /**
   * A rebuild of a table whose live columns are unknown: the drop it then is,
   * unless the facts defer it to the run (`migrate:check`), which names it as
   * one the run judges, and nothing when its copy carries every column the
   * twin declares, by the same name, and every row.
   */
  private rebuildUnseen(
    rebuild: Rebuild,
    statements: readonly string[],
    table: string
  ): void {
    if (this.facts.unseenRebuild === "drop") {
      this.emit({ kind: "table", table });
      return;
    }
    if (carriesEverything(rebuild, statements)) return;
    this.emit({
      kind: "unnamed",
      description: `${table} rebuilt (may delete data, checked at run time)`,
    });
  }

  /**
   * A rebuild, judged at its drop by what it does to its table: each live
   * column the twin does not carry, or carries converted, and the rows when
   * the copy does not take them all. A table whose live columns could not
   * be read is judged as the drop the block then is, which consent naming
   * the table covers as it covers each of its columns and rows.
   */
  rebuild(rebuild: Rebuild, statements: readonly string[]): void {
    // The twin is the list's own: dropping it again deletes nothing.
    this.origins.set(rebuild.twin, null);
    const table = this.origin(rebuild.table);
    if (table === null) return;
    const live = this.facts.liveColumns(table);
    if (live === undefined || live.size === 0) {
      this.rebuildUnseen(rebuild, statements, table);
      return;
    }
    const { filled, allRows } = readRebuildCopy(rebuild, statements);
    const declared = new Map(
      rebuild.columns.map(column => [column.name, column])
    );
    const after: ColumnNames = { renamed: new Map(), away: new Set() };
    for (const liveColumn of live) {
      this.rebuildColumn(table, liveColumn, declared, filled, after);
    }
    if (filled === undefined || !allRows) this.emit({ kind: "rows", table });
    this.columnNames.set(table, after);
  }
}

/** The deletion an unread statement, or a call that may delete, stands for. */
function unnamedOf(
  step: Extract<Step, { kind: "unread" | "calls" }>
): Deletion {
  return {
    kind: "unnamed",
    description: step.description,
    ...(step.fingerprint === undefined
      ? {}
      : { fingerprint: step.fingerprint }),
  };
}
