/**
 * The steps a statement is read as, and the words and helpers every reader
 * shares: the token type, a statement's label, and an unread statement.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import type { QuotedToken } from "../split-sql";
import { cursorOf } from "../statement-cursor";

export type Token = string | QuotedToken;

/** What a foreign key a run adds does to its rows when a referenced row goes. */
export type KeyAction = "cascade" | "set null" | "set default" | "none";

/** How rows go, for the triggers it fires. */
type Removal = "delete" | "truncate" | "partition";

/** How a removal of rows reaches other tables. */
export type Reach = "delete" | "truncate" | "none";

/** What one statement does that can delete data, or change which name means which table. */
export type Step =
  | {
      kind: "create";
      table: string;
      temporary?: boolean;
      /** Written IF NOT EXISTS: it makes the table only where the name is free. */
      conditional?: boolean;
    }
  /**
   * A table dropped; `temporary` when only a temporary table of the name can be (MySQL's DROP
   * TEMPORARY), `ifExists` when written to do nothing where the table is not there.
   */
  | { kind: "drop"; table: string; temporary?: boolean; ifExists?: boolean }
  | { kind: "add-column"; table: string; column: string }
  | {
      kind: "add-key";
      /** The table the key is on; with its schema (`s.t`) where it is written so. */
      table: string;
      columns: string[];
      /** The table it references, or undefined for one written with its schema (`keyAt`). */
      references: string | undefined;
      onDelete: KeyAction;
      /** Declared by the statement that makes the table, whose rows are then the run's own. */
      declared?: true;
    }
  | { kind: "create-function"; name: string }
  /** `child` made a descendant of `parent` (ATTACH PARTITION, INHERIT): a later removal from `parent` reaches it. */
  | { kind: "inherit"; parent: string; child: string }
  /** Rows written to `table`, firing the triggers of each event. */
  | {
      kind: "writes";
      table: string;
      events: ("insert" | "update")[];
      /** PostgreSQL's ONLY: the table without its descendants, whose triggers a write otherwise fires. */
      only?: boolean;
    }
  | {
      kind: "calls";
      names: string[];
      description: string;
      fingerprint?: string;
    }
  | {
      kind: "rows";
      table: string;
      reach: Reach;
      /** Which triggers the removal fires; a MySQL partition truncated fires none. */
      removal: Removal;
      /** PostgreSQL's ONLY: the table without its descendants. */
      only?: boolean;
    }
  | {
      kind: "column";
      table: string;
      column: string;
      /** The type the change gives the column, when it states nothing else that converts it (`plainTypeStated`). */
      to?: string;
      /** MySQL's restatement: the collation it names, lower-cased (`collationStated`). */
      collation?: string;
      /**
       * MySQL's restatement: whether the column is NOT NULL after it (`MODIFY`
       * and `CHANGE` set nullability whatever they omit). Absent where the
       * change keeps nullability (PostgreSQL's `ALTER ... TYPE`).
       */
      notNull?: boolean;
      /**
       * The change restates the column's live type, character set and collation as the
       * database has them when it runs (`mysqlLiveRunAt`): only its nullability changes.
       */
      typeKept?: true;
    }
  | { kind: "drop-column"; table: string; column: string }
  | { kind: "rename-table"; from: string; to: string }
  | { kind: "rename-column"; table: string; from: string; to: string }
  | { kind: "unread"; description: string; fingerprint?: string };

/** Words whose presence in an unread statement's code means it may delete. */
export const DELETING_WORDS = new Set([
  "DROP",
  "DELETE",
  "TRUNCATE",
  "REPLACE",
]);

/** First words of a statement that runs code its text does not show. */
export const CODE_WORDS = new Set(["DO", "CALL", "EXECUTE", "EXEC", "PREPARE"]);

/** Longest label, in characters, the ellipsis included. */
const LABEL_LIMIT = 60;

/**
 * A statement's leading words, for a person to find it by, up to its first
 * string literal or `(`. A string can hold row data, so none reaches a label.
 */
export function labelOf(tokens: readonly Token[]): string {
  const words: string[] = [];
  for (const token of tokens) {
    if (typeof token !== "string") {
      if (token.name === undefined) break;
      words.push(`"${token.name.toLowerCase()}"`);
      continue;
    }
    if (token === "(") break;
    words.push(token);
  }
  const label = words.join(" ");
  return label.length > LABEL_LIMIT
    ? `${label.slice(0, LABEL_LIMIT - 1).trimEnd()}…`
    : label;
}

/** The deletion standing for a statement this reading does not place. */
export function unread(tokens: readonly Token[]): Step {
  return {
    kind: "unread",
    description: `${labelOf(tokens)} (not read, may delete data)`,
  };
}

/** Whether a statement's code (not its strings or comments) says it may delete. */
export function saysDelete(tokens: readonly Token[]): boolean {
  return tokens.some(
    token => typeof token === "string" && DELETING_WORDS.has(token)
  );
}

/** Nothing, or `unread` when the code says it may delete. */
export function unreadIfDeleting(tokens: readonly Token[]): Step[] {
  return saysDelete(tokens) ? [unread(tokens)] : [];
}

/** All of a statement's tokens, its trailing `;` dropped (`cursorOf`). */
export function tokensOf(
  statement: string,
  dialect: SupportedDialect
): Token[] {
  return cursorOf(statement, dialect).rest();
}
