/**
 * Walking a list of statements in order: placing each statement, following
 * renames and settings that move the path, and MySQL's live-restate runs.
 */

import { createHash } from "node:crypto";

import type { SupportedDialect } from "../../../../database/schema-registry";
import {
  MYSQL_LIVE_RUN_LENGTH,
  mysqlLiveRunAt,
  plainMysqlStatement,
  type MysqlLiveRun,
} from "../../pipeline/sql-templates/mysql-live-restate";
import type { Deletion } from "../data-loss-consent";

import { readCalls } from "./code-calls";
import type { FactSource } from "./facts";
import { FileWalk } from "./file-walk";
import { readStatement } from "./read-statement";
import { rebuildsIn } from "./sqlite-rebuild";
import { labelOf, tokensOf } from "./steps";
import type { Step, Token } from "./steps";

/**
 * An unread step names the statement it was judged from by its whole text,
 * strings and bodies included, so agreeing to one statement before the lock
 * never agrees to a different one under it, and two different statements
 * under one label stay two deletions.
 */
function fingerprinted(step: Step, statement: string): Step {
  if (step.kind !== "unread" && step.kind !== "calls") return step;
  return {
    ...step,
    fingerprint: createHash("sha256").update(statement).digest("hex"),
  };
}

/**
 * What a MySQL run `migrate:create` writes does, named as statements name
 * things (lower-cased): a rename renames the column and deletes nothing; a
 * nullability change keeps the column's type, character set and collation,
 * and is judged by its nullability (`keepsEveryValue`).
 */
function liveRunSteps(run: MysqlLiveRun): Step[] {
  // A guarded index drop is read as the plain drop it amounts to.
  if (run.kind === "drop-index") {
    return readStatement(plainMysqlStatement(run), "mysql");
  }
  const table = run.tableName.toLowerCase();
  return run.kind === "rename"
    ? [
        {
          kind: "rename-column",
          table,
          from: run.fromColumn.toLowerCase(),
          to: run.toColumn.toLowerCase(),
        },
      ]
    : [
        {
          kind: "column",
          table,
          column: run.columnName.toLowerCase(),
          notNull: !run.toNullable,
          typeKept: true,
        },
      ];
}

/** Whether a step only notes a key no removal of rows but TRUNCATE CASCADE follows: nothing else of its statement was read. */
const isInertKey = (step: Step): boolean =>
  step.kind === "add-key" && step.onDelete === "none";

/** Every step of the list, with each SQLite rebuild judged as one. */
export function walk(
  statements: readonly string[],
  dialect: SupportedDialect,
  facts: FactSource,
  partOf: (at: number) => number = () => 0
): { deletion: Deletion; part: number }[] {
  const file = new FileWalk(facts, dialect);
  const rebuilds = rebuildsIn(statements, dialect);
  const byDrop = new Map(rebuilds.map(rebuild => [rebuild.dropAt, rebuild]));
  // The twin's creation, its copies and its rename back are the rebuild's
  // own, judged with it at its drop.
  const state: WalkState = { pathMoved: false, codeDefined: false };
  const owned = new Set(
    rebuilds.flatMap(rebuild => [
      rebuild.createAt,
      rebuild.renameAt,
      ...rebuild.copies,
    ])
  );
  statements.forEach((statement, at) => {
    file.enter(partOf(at));
    const rebuild = byDrop.get(at);
    if (rebuild !== undefined) file.rebuild(rebuild, statements);
    else if (!owned.has(at)) {
      // A MySQL run `migrate:create` writes builds its statement from the
      // catalog when the file runs: read as what it amounts to, its later
      // statements its own.
      const run =
        dialect === "mysql" ? mysqlLiveRunAt(statements, at) : undefined;
      if (run !== undefined) {
        for (let k = 1; k < MYSQL_LIVE_RUN_LENGTH; k++) owned.add(at + k);
      }
      const read = run === undefined ? statement : plainMysqlStatement(run);
      const tokens = tokensOf(read, dialect);
      const steps = placed(
        run === undefined
          ? readStatement(statement, dialect)
          : liveRunSteps(run),
        tokens,
        state
      );
      for (const step of steps) {
        file.apply(fingerprinted(step, statement));
      }
      if (steps.every(isInertKey)) file.unfollowed(tokens);
      const call = readCalls(tokens);
      if (call !== undefined) file.apply(fingerprinted(call, statement));
      advance(state, tokens);
      // A statement read whole as a write of rows leaves every name meaning what it meant.
      if (steps.length > 0 && steps.every(step => step.kind === "writes")) {
        file.saw(tokens);
        return;
      }
    }
    // Any other statement that names a table the run makes first may have given that name
    // to something else (a rename the walk does not follow, a table made to inherit from
    // it, a view): from here on a write to it is judged as a write to any table.
    const named = tokensOf(statement, dialect);
    file.named(named);
    file.saw(named);
  });
  return file.found;
}

/**
 * The settings whose change moves where an unqualified name points:
 * PostgreSQL's search path (`SCHEMA` is its alias), the role its `"$user"`
 * entry resolves to, and `ALL`, which resets both.
 */
const NAME_SETTINGS = new Set([
  "SEARCH_PATH",
  "SCHEMA",
  "ROLE",
  "AUTHORIZATION",
  "ALL",
]);

/**
 * Whether a statement changes where an unqualified name points: a
 * `SET`/`RESET` of a setting names resolve by (`NAME_SETTINGS`, after an
 * optional `SESSION` or `LOCAL`), PostgreSQL's `DISCARD` (`ALL` resets the
 * path, `TEMP` gives shadowed names back), a `set_config` call, which may set it, and MySQL's `USE`. The live
 * facts were read for the names as they pointed before.
 */
function movesPath(tokens: readonly Token[]): boolean {
  const [first] = tokens;
  if (first === "USE" || first === "DISCARD") return true;
  if (first === "SET" || first === "RESET") {
    // The setting follows SESSION or LOCAL when one is written: `SET
    // CONSTRAINTS ALL` names no setting.
    const at = tokens[1] === "SESSION" || tokens[1] === "LOCAL" ? 2 : 1;
    const setting = tokens[at];
    return typeof setting === "string" && NAME_SETTINGS.has(setting);
  }
  return tokens.some(
    (token, at) =>
      (token === "SET_CONFIG" || token === "PG_CATALOG.SET_CONFIG") &&
      tokens[at + 1] === "("
  );
}

/** The kinds of step that place data in a table by its name. */
const PLACING = new Set<Step["kind"]>([
  "rows",
  "drop",
  "drop-column",
  "column",
  "writes",
]);

/**
 * A statement's steps once the path may have moved: one that places data by a
 * name stands as a statement that could not be read, which only the consent
 * without targets covers.
 */
function placed(
  steps: Step[],
  tokens: readonly Token[],
  state: WalkState
): Step[] {
  const why = unplacedBecause(steps, state);
  if (why === undefined) return steps;
  return [
    {
      kind: "unread",
      description: `${labelOf(tokens)} (${why}, not read, may delete data)`,
    },
  ];
}

/** Why a statement's steps cannot be placed: the path moved before it, or the list defined code before a row change. */
function unplacedBecause(
  steps: readonly Step[],
  state: WalkState
): string | undefined {
  if (state.pathMoved && steps.some(step => PLACING.has(step.kind))) {
    return "search path changed";
  }
  if (state.codeDefined && steps.some(step => ROW_CHANGES.has(step.kind))) {
    return "the run defined code before it";
  }
  return undefined;
}

/** The kinds of step that change rows, which code the list defines may reach. */
const ROW_CHANGES = new Set<Step["kind"]>(["rows", "writes"]);

/** What the walk carries from one statement to the next. */
interface WalkState {
  /** The search path moved (`movesPath`): names may point elsewhere. */
  pathMoved: boolean;
  /** The list defined code (`definesRunCode`): any later row change may run it. */
  codeDefined: boolean;
}

/** `state` once `tokens` ran. */
function advance(state: WalkState, tokens: readonly Token[]): void {
  state.pathMoved ||= movesPath(tokens);
  state.codeDefined ||= definesRunCode(tokens);
}

/**
 * What a CREATE defines that runs later, on rows or calls, unseen by any
 * catalog read before the run: a function, procedure, trigger (an event
 * trigger too), rule, aggregate, operator, cast, or MySQL's event.
 */
const RUN_CODE_FORMS = new Set([
  "FUNCTION",
  "PROCEDURE",
  "TRIGGER",
  "RULE",
  "AGGREGATE",
  "OPERATOR",
  "CAST",
  "EVENT",
]);

/** Whether a statement defines code the run may later reach (`RUN_CODE_FORMS`), qualified or not, after `OR REPLACE` or a MySQL definer. */
function definesRunCode(tokens: readonly Token[]): boolean {
  if (tokens[0] !== "CREATE") return false;
  return tokens
    .slice(1, 10)
    .some(token => typeof token === "string" && RUN_CODE_FORMS.has(token));
}
