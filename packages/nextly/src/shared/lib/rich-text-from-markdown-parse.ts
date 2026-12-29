/**
 * Reads Markdown into a syntax tree, within bounds no text can break.
 *
 * The parser takes time that grows with the square of some things a text can
 * repeat: signs that open and close, the items of a list, the cells of a
 * table. Each of those has a bound, so the longest text allowed is read in
 * about a second whatever it holds. The size and the lines are checked before
 * the parser starts. Lists and quotes inside one another, signs in a paragraph
 * and cells in tables are counted by the parser as it meets them, and stop it
 * before the slow step: only the parser knows that a `>` or a `*` in a code
 * block is not one.
 *
 * The parser is loaded on the first call and never before, so a process that
 * reads no Markdown does not carry it.
 *
 * @module lib/rich-text-from-markdown-parse
 */

import type { Root } from "mdast";
import type { Options } from "mdast-util-from-markdown";
import type {
  Construct,
  Extension,
  Resolver,
  State,
  TokenizeContext,
} from "micromark-util-types";

import { NextlyError } from "../../errors/nextly-error";

import { MAX_DEPTH } from "./rich-text-markdown-inline";

/** Why a text, or a part of it, is refused. */
export type MarkdownProblemCode =
  /** The text is too long, or repeats something too often. */
  | "limit"
  /** Markdown the stored format has no place for. */
  | "unsupported"
  /** HTML other than the tags the converter writes. */
  | "tag"
  /** An address a link or an image may not have. */
  | "address"
  /** A placeholder that is unknown, changed, repeated or missing. */
  | "placeholder"
  /** A list item that cannot be stored as it is written. */
  | "item";

/** One thing that is wrong with a text, and where. */
export interface MarkdownProblem {
  /** Counted from 1. */
  readonly line: number;
  readonly code: MarkdownProblemCode;
  readonly message: string;
}

export const MARKDOWN_LIMITS = {
  /** Characters in one text. */
  characters: 200_000,
  /** Characters in all the texts of one call, an address each time it is used by name. */
  callCharacters: 400_000,
  /** Lines with something on them. */
  lines: 10_000,
  /** Lists and quotes inside one another: as deep as the converter writes. */
  depth: MAX_DEPTH,
  /** `*`, `_` and `~` signs in one paragraph, a run of them counted once. */
  emphasis: 200,
  /** `[`, `]` and `<` in one paragraph. */
  brackets: 400,
  /** Cells in all the tables of one call, those a short row is filled up with included. */
  cells: 5_000,
} as const;

/** A number as a message writes it. */
export const count = (value: number): string => value.toLocaleString("en-US");

/** What is left of one call's characters and cells, shared by every text it reads. */
export interface MarkdownBudget {
  characters: number;
  cells: number;
}

export function createMarkdownBudget(): MarkdownBudget {
  return {
    characters: MARKDOWN_LIMITS.callCharacters,
    cells: MARKDOWN_LIMITS.cells,
  };
}

export const TOO_MANY_CELLS = `The text's tables have more than ${count(MARKDOWN_LIMITS.cells)} cells.`;

/** Takes characters off a call's budget, or answers why there are too many. */
export function spendCharacters(
  budget: MarkdownBudget,
  characters: number
): string | undefined {
  budget.characters -= characters;
  return budget.characters < 0
    ? `The texts sent together have more than ${count(MARKDOWN_LIMITS.callCharacters)} characters. Send some of them in another call.`
    : undefined;
}

/** Why a text of this many characters is too long to be read, or nothing. */
export function tooLong(characters: number): string | undefined {
  return characters > MARKDOWN_LIMITS.characters
    ? `The text has ${count(characters)} characters. At most ${count(MARKDOWN_LIMITS.characters)} can be read at once.`
    : undefined;
}

// ============================================================
// Before the parser
// ============================================================

/**
 * The first bound a text breaks that shows without parsing it. Takes the
 * text's characters off the budget.
 */
function overLimit(
  markdown: string,
  budget: MarkdownBudget
): MarkdownProblem | undefined {
  const refuse = (line: number, message: string): MarkdownProblem => ({
    line,
    code: "limit",
    message,
  });
  const long =
    tooLong(markdown.length) ?? spendCharacters(budget, markdown.length);
  if (long) return refuse(1, long);
  let filled = 0;
  const lines = markdown.split(/\r\n?|\n/);
  for (const [index, line] of lines.entries()) {
    if (line.trim() === "") continue;
    filled += 1;
    if (filled > MARKDOWN_LIMITS.lines) {
      return refuse(
        index + 1,
        `The text has more than ${count(MARKDOWN_LIMITS.lines)} lines.`
      );
    }
  }
  return undefined;
}

// ============================================================
// Inside the parser
// ============================================================

/** Ends the parse with a problem. */
type Stop = (line: number, code: MarkdownProblemCode, message: string) => never;

const CODES = { exclamation: 33, question: 63 } as const;

/** The signs a quote or a list item can start with. */
const CONTAINER_SIGNS = ">*+-0123456789";

/**
 * Stops at the list or quote that stands too deep.
 *
 * On each line the parser first goes on in the lists and quotes that are
 * open, then opens new ones, and it does neither inside a code block. So the
 * depth of a line is counted by handing it the parser's own constructs, each
 * saying when it goes on or opens.
 */
function boundedNesting(stop: Stop): Extension {
  let line = 0;
  let depth = 0;
  let opened = -1;
  const deeper = (context: TokenizeContext): void => {
    const now = context.now();
    if (now.line !== line) {
      line = now.line;
      depth = 0;
    }
    depth += 1;
    if (depth > MARKDOWN_LIMITS.depth) {
      stop(
        line,
        "limit",
        `Lists and quotes are more than ${MARKDOWN_LIMITS.depth} levels deep here.`
      );
    }
  };
  const counted = (container: Construct): Construct => {
    const { continuation, tokenize } = container;
    return {
      ...container,
      tokenize(effects, ok, nok) {
        const { offset } = this.now();
        const opens: State = code => {
          // The parser looks whether one opens here, and then opens it.
          if (offset !== opened) deeper(this);
          opened = offset;
          return ok(code);
        };
        return tokenize.call(this, effects, opens, nok);
      },
      ...(continuation && {
        continuation: {
          ...continuation,
          tokenize(effects, ok, nok) {
            const goesOn: State = code => {
              deeper(this);
              return ok(code);
            };
            return continuation.tokenize.call(this, effects, goesOn, nok);
          },
        },
      }),
    };
  };
  const document: Record<number, Construct> = {};
  for (const sign of CONTAINER_SIGNS) {
    const code = sign.charCodeAt(0);
    let containers: Construct[] | undefined;
    const bounded: Construct = {
      name: "bounded-nesting",
      tokenize(effects, ok, nok) {
        // Beside this one stand the parser's own for the sign.
        containers ??= [this.parser.constructs.document?.[code] ?? []]
          .flat()
          .filter(each => each !== bounded)
          .map(counted);
        return effects.attempt(containers, ok, nok);
      },
    };
    document[code] = bounded;
  }
  return { document };
}

/** Counts the signs of each paragraph as the parser meets them. */
function boundedSigns(stop: Stop): Extension {
  const counters = new WeakMap<TokenizeContext, Record<string, number>>();
  const add = (
    context: TokenizeContext,
    kind: "emphasis" | "brackets",
    signs: string
  ): void => {
    const counter = counters.get(context) ?? {};
    counters.set(context, counter);
    counter[kind] = (counter[kind] ?? 0) + 1;
    if (counter[kind] > MARKDOWN_LIMITS[kind]) {
      stop(
        context.now().line,
        "limit",
        `One paragraph has more than ${MARKDOWN_LIMITS[kind]} of the signs ${signs}. Split it, or put a backslash before those that are plain text.`
      );
    }
  };
  // Each answers that it is not what stands here, so the parser goes on to
  // the construct that is.
  const counting = (
    kind: "emphasis" | "brackets",
    signs: string
  ): Construct => ({
    name: `bounded-${kind}`,
    tokenize(_effects, _ok, nok) {
      return code => {
        add(this, kind, signs);
        return nok(code);
      };
    },
  });
  const emphasis = counting("emphasis", "* _ ~");
  const brackets = counting("brackets", "[ ] <");
  const tag: Construct = {
    name: "bounded-tag",
    tokenize(effects, _ok, nok) {
      return code => {
        add(this, "brackets", "[ ] <");
        effects.enter("data");
        effects.consume(code);
        return next => {
          // The parser looks for the end of a comment to the end of the
          // paragraph, once for every start.
          if (next === CODES.exclamation || next === CODES.question) {
            stop(
              this.now().line,
              "tag",
              "HTML comments and declarations can't be stored. For a plain `<`, write `\\<`."
            );
          }
          effects.exit("data");
          return nok(next);
        };
      };
    },
  };
  const text: Extension["text"] = {};
  for (const sign of "*_~") text[sign.charCodeAt(0)] = emphasis;
  for (const sign of "[]") text[sign.charCodeAt(0)] = brackets;
  text["<".charCodeAt(0)] = tag;
  return { text };
}

/** The token between two cells, which the bound on cells counts. */
export const CELL_TOKEN = "tableCellDivider";

/**
 * The table extension, which counts the cells that are written before it
 * matches them. The tree holds no others; what a short row is filled up with
 * is counted where the table is built (`rich-text-from-markdown.ts`).
 *
 * It wraps the extension's own `resolveAll` and counts a token by its name,
 * neither of which the package promises to keep.
 * `rich-text-from-markdown-parser.test.ts` fails when a new version changes
 * one of them.
 */
function boundedCells(table: Extension, stop: Stop): Extension {
  const constructs = Object.values(table.flow ?? {}).flat() as Construct[];
  for (const construct of constructs) {
    const resolve = construct.resolveAll;
    if (!resolve) continue;
    const bounded: Resolver = (events, context) => {
      let cells = 0;
      for (const [event, token] of events) {
        if (event !== "enter" || token.type !== CELL_TOKEN) continue;
        cells += 1;
        if (cells > MARKDOWN_LIMITS.cells) {
          stop(token.start.line, "limit", TOO_MANY_CELLS);
        }
      }
      return resolve(events, context);
    };
    construct.resolveAll = bounded;
  }
  return table;
}

// ============================================================
// The parser
// ============================================================

type Parse = (markdown: string, stop: Stop) => Root;

/** The parser and GitHub's additions to it, from the file that holds them. */
async function loadParser(): Promise<Parse> {
  const {
    fromMarkdown,
    gfmAutolinkLiteral,
    gfmAutolinkLiteralFromMarkdown,
    gfmStrikethrough,
    gfmStrikethroughFromMarkdown,
    gfmTable,
    gfmTableFromMarkdown,
    gfmTaskListItem,
    gfmTaskListItemFromMarkdown,
  } = await import("./rich-text-from-markdown-parser");
  return (markdown, stop) => {
    const autolinks = gfmAutolinkLiteralFromMarkdown();
    const mdastExtensions: Options["mdastExtensions"] = [
      gfmTableFromMarkdown(),
      gfmStrikethroughFromMarkdown(),
      gfmTaskListItemFromMarkdown(),
      // Without its search of the finished tree, which also links an address
      // that was escaped to stay plain text.
      { enter: autolinks.enter, exit: autolinks.exit },
    ];
    return fromMarkdown(markdown, {
      extensions: [
        boundedCells(gfmTable(), stop),
        // One `~` is a sign for "about" more often than half a format.
        gfmStrikethrough({ singleTilde: false }),
        gfmTaskListItem(),
        gfmAutolinkLiteral(),
        boundedNesting(stop),
        boundedSigns(stop),
      ],
      mdastExtensions,
    });
  };
}

let parser: Promise<Parse> | undefined;

/**
 * The parser, loaded on the first call. A load that fails is forgotten, so the
 * next text tries again instead of failing for as long as the process runs.
 */
function theParser(): Promise<Parse> {
  parser ??= loadParser().catch((error: unknown) => {
    parser = undefined;
    throw error;
  });
  return parser;
}

/** The tree of a text, or the bound it breaks. */
export async function parseMarkdown(
  markdown: string,
  budget: MarkdownBudget
): Promise<{ tree: Root } | { problem: MarkdownProblem }> {
  const over = overLimit(markdown, budget);
  if (over) return { problem: over };
  const parse = await theParser();
  let problem: MarkdownProblem | undefined;
  const stop: Stop = (line, code, message) => {
    problem = { line, code, message };
    // Nothing else ends the parser early; caught below.
    throw NextlyError.validation({
      errors: [{ path: "", code: "MARKDOWN_LIMIT", message }],
    });
  };
  try {
    return { tree: parse(markdown, stop) };
  } catch (error) {
    if (problem) return { problem };
    throw error;
  }
}
