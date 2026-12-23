/**
 * A cursor over one statement's tokens: stepping through items, nesting and the names it
 * holds, as each reader walks a statement.
 */

import type { Token } from "./lexer";
import { TABLE_CONSTRAINT_WORDS, writtenName } from "./words";

/** Reads one statement's tokens in order, consuming what matches. */
export class TokenCursor {
  private at = 0;

  constructor(private readonly tokens: readonly Token[]) {}

  /** Consumes the next token when it is `word`. */
  word(word: string): boolean {
    const token = this.tokens[this.at];
    if (token?.kind !== "word" || token.upper !== word) return false;
    this.at += 1;
    return true;
  }

  /** Consumes the next token when it is the punctuation `char`. */
  punct(char: string): boolean {
    const token = this.tokens[this.at];
    if (token?.kind !== "punct" || token.char !== char) return false;
    this.at += 1;
    return true;
  }

  /** Consumes `IF EXISTS` / `IF NOT EXISTS` when present. */
  ifExists(): void {
    const start = this.at;
    if (!this.word("IF")) return;
    this.word("NOT");
    if (!this.word("EXISTS")) this.at = start;
  }

  /**
   * Consumes one unqualified name, lower-cased. Undefined for a qualified one:
   * which table `scratch.t` reaches is not what `t` reaches, so a rebuild
   * block spelled with one is not recognised, and a statement naming one
   * stops the tables' columns being followed.
   */
  name(): string | undefined {
    const name = this.part();
    return name === undefined || this.punct(".") ? undefined : name;
  }

  /** Consumes `( a, b, ... )`: the names, or undefined when it is not one. */
  nameList(): string[] | undefined {
    if (!this.punct("(")) return undefined;
    const names: string[] = [];
    do {
      const name = this.name();
      if (name === undefined) return undefined;
      names.push(name);
    } while (this.punct(","));
    return this.punct(")") ? names : undefined;
  }

  /** Consumes `a, b, ...` with no parentheses. */
  bareNameList(): string[] | undefined {
    const names: string[] = [];
    do {
      const name = this.name();
      if (name === undefined) return undefined;
      names.push(name);
    } while (this.punct(","));
    return names;
  }

  /**
   * Consumes a parenthesised CREATE TABLE body: the names of its columns,
   * skipping table constraints, or undefined when it is not one.
   */
  columnDefinitions(): string[] | undefined {
    if (!this.punct("(")) return undefined;
    const columns: string[] = [];
    for (;;) {
      if (!this.peekWord(TABLE_CONSTRAINT_WORDS)) {
        const column = this.part();
        if (column === undefined) return undefined;
        columns.push(column);
      }
      const ending = this.itemEnd();
      if (ending !== ",") return ending === ")" ? columns : undefined;
    }
  }

  /**
   * Consumes the rest of one item of a parenthesised list, and the comma or
   * closing parenthesis outside any nested parentheses that ends it: which
   * of the two, or undefined when the tokens run out first.
   */
  private itemEnd(): "," | ")" | undefined {
    let depth = 0;
    for (;;) {
      const token = this.tokens[this.at];
      if (token === undefined) return undefined;
      this.at += 1;
      if (token.kind !== "punct") continue;
      const ending = depth === 0 ? itemEnding(token.char) : undefined;
      if (ending !== undefined) return ending;
      depth += NESTING.get(token.char) ?? 0;
    }
  }

  get done(): boolean {
    return this.at === this.tokens.length;
  }

  /** Whether the next token is one of `words`, without consuming it. */
  peekWord(words: ReadonlySet<string>): boolean {
    const token = this.tokens[this.at];
    return token?.kind === "word" && words.has(token.upper);
  }

  /** Whether a comma outside parentheses follows: a second clause. */
  hasTopLevelComma(): boolean {
    let depth = 0;
    for (let k = this.at; k < this.tokens.length; k += 1) {
      const token = this.tokens[k];
      if (token.kind !== "punct") continue;
      if (token.char === "(") depth += 1;
      else if (token.char === ")") depth -= 1;
      else if (token.char === "," && depth === 0) return true;
    }
    return false;
  }

  private part(): string | undefined {
    const name = writtenName(this.tokens[this.at]);
    if (name === undefined) return undefined;
    this.at += 1;
    return name.toLowerCase();
  }
}

/** The punctuation that ends an item of a parenthesised list, if `char` is. */
function itemEnding(char: string): "," | ")" | undefined {
  return char === "," || char === ")" ? char : undefined;
}

/** How a parenthesis changes the nesting depth of a list item. */
const NESTING: ReadonlyMap<string, number> = new Map([
  ["(", 1],
  [")", -1],
]);
