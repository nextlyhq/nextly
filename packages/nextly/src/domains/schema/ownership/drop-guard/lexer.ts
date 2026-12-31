/**
 * The dialect-aware lexer the guard reads SQL with: tokens, comments and strings placed as
 * each database places them, and what kind of token each is.
 */

import type { SupportedDialect } from "../../../../database/schema-registry";
import { NextlyError } from "../../../../errors/nextly-error";
import { scanSql, type SqlSegment } from "../../migrate/sql-scan";

/**
 * SQLite rebuilds a table through a `__new_<table>` twin.
 *
 * A statement naming `__new_dc_posts` is really about `dc_posts`, so the
 * prefix is stripped before the owner is looked up. Without this a rebuild's
 * intermediate drop would be attributed to a table nobody owns and waved
 * through, which is the one case where waving through is wrong.
 */
export function canonicalTableName(name: string): string {
  return name.startsWith("__new_") ? name.slice("__new_".length) : name;
}

/**
 * Where a statement could not be read for the tables it drops, and why —
 * refused rather than guessed at.
 *
 * A `NextlyError` carrying the foreign-drop refusal's code, so the CLI prints
 * it the way it prints that refusal — the public message and the log context
 * naming the statement and the reason — rather than as an unexpected crash
 * with a stack. Kept as a named class because tests identify it by type.
 */
export class UnparsableDropTarget extends NextlyError {
  constructor(
    readonly statement: string,
    readonly reason: string,
    /** The migration file or module, when the caller knows it. */
    source?: string
  ) {
    super({
      // The foreign-drop refusal's code: a drop whose target cannot be read
      // is refused for the same reason, that it may take another owner's
      // table. The `reason` in its log context, which the foreign-drop
      // refusal does not carry, is what tells the two apart.
      code: "DROP_OF_FOREIGN_TABLE",
      publicMessage:
        "A migration contains SQL whose drops cannot be read, so which owner's tables it drops cannot be checked. It has been refused.",
      logContext: { reason, statement, source },
    });
    this.name = "UnparsableDropTarget";
  }
}

/**
 * One lexical token of a statement.
 *
 * Comments and whitespace produce nothing. `end` marks where one statement
 * ends and the next begins: a `;`, or either edge of a PostgreSQL
 * dollar-quoted body, whose contents are a statement list of their own;
 * `body` says which edge, so a walk knows when it is inside one.
 */
export type Token =
  /** A bare word: a keyword or an unquoted name. */
  | { kind: "word"; upper: string; text: string }
  /** A quoted name, with its quoting removed. */
  | { kind: "name"; name: string }
  /**
   * A string literal. `asName` is set where the dialect also accepts the
   * same text as a name: MySQL's `"..."` under ANSI_QUOTES, and SQLite's
   * `'...'`, which it takes as a name wherever one is expected.
   */
  | { kind: "string"; asName?: string }
  /** PostgreSQL's `U&"..."`: a name spelled with escapes this does not decode. */
  | { kind: "escaped-name" }
  | { kind: "punct"; char: string }
  | { kind: "end"; body?: "open" | "close" };

/**
 * Characters of a bare word. Every byte at or above 0x80 continues an
 * identifier in PostgreSQL, and MySQL permits U+0080..U+FFFF, so the
 * non-ASCII range is included whole: stopping at `é` in `fx__notesé,
 * app_notes` would end a name early while the database kept reading.
 */
const WORD = /(?:[\w$]|[^\p{ASCII}])+/uy;

/**
 * Lexes one statement's text into tokens, from the segments the shared
 * scanner (`sql-scan.ts`) finds — the scanner the splitter uses, so the text
 * this reads as a string, a comment or a body is the text the executor was
 * handed as one. Every refusal names the whole statement.
 */
export class Lexer {
  constructor(
    private readonly dialect: SupportedDialect,
    private readonly statement: string
  ) {}

  private refuse(reason: string): never {
    throw new UnparsableDropTarget(this.statement, reason);
  }

  tokens(text: string, out: Token[] = []): Token[] {
    for (const segment of scanSql(text, this.dialect)) {
      this.segmentTokens(text, segment, out);
    }
    return out;
  }

  /**
   * The tokens one segment produces. Anything the scan could not place with
   * certainty is refused: an unterminated string, name, comment or body, a
   * backslash whose meaning depends on a server setting where it decides
   * where a string ends, and a MySQL executable comment, which MySQL and
   * MariaDB run while every other reader skips it.
   */
  private segmentTokens(text: string, segment: SqlSegment, out: Token[]): void {
    switch (segment.kind) {
      case "code":
        this.codeTokens(text.slice(segment.start, segment.end), out);
        return;
      case "line-comment":
        return;
      case "block-comment":
        this.assertSkippableComment(segment);
        return;
      case "string":
        out.push(this.stringToken(segment));
        return;
      case "quoted-name":
        out.push(this.quotedNameToken(segment));
        return;
      case "dollar-body":
        this.dollarBodyTokens(text, segment, out);
        return;
    }
  }

  /**
   * A block comment produces no token, and is refused when it is not one a
   * database skips: MySQL's executable comment, or one that never closes.
   */
  private assertSkippableComment(
    segment: Extract<SqlSegment, { kind: "block-comment" }>
  ): void {
    if (segment.executable) {
      this.refuse(
        "a MySQL executable comment (/*! ... */) runs text this guard reads as a comment"
      );
    }
    if (segment.unterminated) this.refuse("unterminated block comment");
  }

  /**
   * A string literal's token, refused when where it ends is not certain: it
   * never closes, or a backslash before a quote inside it ends it in a place
   * a server setting decides.
   */
  private stringToken(segment: Extract<SqlSegment, { kind: "string" }>): Token {
    if (segment.unterminated) {
      this.refuse(
        segment.quote === "'"
          ? "unterminated string"
          : "unterminated quoted name"
      );
    }
    if (segment.ambiguousBackslash) {
      this.refuse(
        "a backslash before a quote ends the string in a place that depends on server settings"
      );
    }
    return {
      kind: "string",
      asName: this.stringReadsAsName(segment.quote)
        ? segment.content
        : undefined,
    };
  }

  /**
   * Whether the dialect also takes a string in these quotes as a name:
   * SQLite takes a `'...'` string as a name wherever one is expected, and
   * MySQL's ANSI_QUOTES mode reads `"..."` as one.
   */
  private stringReadsAsName(quote: "'" | '"'): boolean {
    return (
      (this.dialect === "sqlite" && quote === "'") ||
      (this.dialect === "mysql" && quote === '"')
    );
  }

  /** A quoted name's token, refused when the name never closes. */
  private quotedNameToken(
    segment: Extract<SqlSegment, { kind: "quoted-name" }>
  ): Token {
    if (segment.unterminated) {
      this.refuse(
        segment.bracketed
          ? "unterminated bracketed name"
          : "unterminated quoted name"
      );
    }
    return segment.unicodeEscaped
      ? { kind: "escaped-name" }
      : { kind: "name", name: segment.content };
  }

  /**
   * A dollar-quoted body, read as code and bracketed by `end` tokens: its
   * contents are a statement list of their own, so a drop inside a `DO`
   * block or a function body is read like any other, and a drop's target
   * list cannot run past the body's edge.
   */
  private dollarBodyTokens(
    text: string,
    segment: Extract<SqlSegment, { kind: "dollar-body" }>,
    out: Token[]
  ): void {
    if (segment.unterminated) {
      this.refuse("unterminated dollar-quoted body");
    }
    out.push({ kind: "end", body: "open" });
    this.tokens(text.slice(segment.bodyStart, segment.bodyEnd), out);
    out.push({ kind: "end", body: "close" });
  }

  /** Words, punctuation and statement ends in a stretch of code. */
  private codeTokens(code: string, out: Token[]): void {
    let i = 0;
    while (i < code.length) {
      if (/\s/.test(code[i])) {
        i += 1;
        continue;
      }
      if (code[i] === ";") {
        out.push({ kind: "end" });
        i += 1;
        continue;
      }
      WORD.lastIndex = i;
      const word = WORD.exec(code)?.[0];
      if (word === undefined) {
        out.push({ kind: "punct", char: code[i] });
        i += 1;
        continue;
      }
      out.push({ kind: "word", upper: word.toUpperCase(), text: word });
      i += word.length;
    }
  }
}

/** Whether a token is the punctuation `char`. */
export function isPunct(token: Token | undefined, char: string): boolean {
  return token?.kind === "punct" && token.char === char;
}

/** Whether a token is the word `upper`, compared upper-cased. */
export function isWord(token: Token | undefined, upper: string): boolean {
  return token?.kind === "word" && token.upper === upper;
}
