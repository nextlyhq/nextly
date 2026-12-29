/**
 * Changes a stored rich text through its Markdown: the whole of it, or parts
 * found by their exact words.
 *
 * What the change does not touch stays as it is stored, also where Markdown
 * says less than the store does (`carry-over.ts`). A change that would do
 * more than it says is refused and nothing of it is made: a block that would
 * go without being named, a text found twice, an open code fence that would
 * take in what stands below it.
 *
 * @module domains/rich-text/change-rich-text
 */

import type { RichTextNode, RichTextValue } from "@nextlyhq/blocks-engine";

import {
  type MarkdownReading,
  readRichTextMarkdown,
} from "../../shared/lib/rich-text-from-markdown";
import {
  createMarkdownBudget,
  type MarkdownBudget,
  type MarkdownProblemCode,
  spendCharacters,
  tooLong,
} from "../../shared/lib/rich-text-from-markdown-parse";
import {
  type RichTextMarkdown,
  writeRichTextMarkdown,
} from "../../shared/lib/rich-text-markdown";
import type { StoredPlaceholder } from "../../shared/lib/rich-text-markdown-inline";

import { carryOver } from "./carry-over";
import { type FormattingLoss, LossCount } from "./looks";
import { lossesOf } from "./standing-words";

/** One part of a text to change. */
export interface RichTextEdit {
  /** Markdown that stands in the text exactly once. */
  readonly find: string;
  readonly replace: string;
}

export interface ChangeOptions {
  /** The numbers of placeholders whose blocks the change removes. */
  readonly removeBlocks?: readonly number[];
  /** Shared by the texts of one call, which have a bound together. */
  readonly budget?: MarkdownBudget;
}

/** Why a change is refused. */
export interface ChangeProblem {
  /**
   * The line in the new text, or for an edit whose words aren't there the
   * line of the text that comes closest. Left out where no line is at fault.
   */
  readonly line?: number;
  readonly code: MarkdownProblemCode | "find" | "reach" | "empty";
  readonly message: string;
  /** Which edit it is about, counted from 1. */
  readonly edit?: number;
}

export type RichTextChange =
  | {
      readonly ok: true;
      readonly value: RichTextValue;
      /** The Markdown of the new document. */
      readonly markdown: string;
      /** Whether the new document differs from the stored one at all. */
      readonly isChanged: boolean;
      /** The blocks that were removed because `removeBlocks` names them. */
      readonly removed: readonly Pick<
        StoredPlaceholder,
        "number" | "kind" | "words"
      >[];
      /**
       * Looks the stored text had and the new one has not: named with their
       * words for as long as those are in the text, counted where a rewritten
       * part has nothing to give them to.
       */
      readonly lost: readonly FormattingLoss[];
    }
  | { readonly ok: false; readonly problems: readonly ChangeProblem[] };

const refused = (...problems: ChangeProblem[]): RichTextChange => ({
  ok: false,
  problems,
});

type Read = Extract<MarkdownReading, { ok: true }>;

const EMPTY: RichTextValue = {
  root: {
    type: "root",
    version: 1,
    direction: null,
    format: "",
    indent: 0,
    children: [],
  },
};

// ============================================================
// The whole text
// ============================================================

/**
 * A stored text with new Markdown in its place.
 *
 * @param stored - the stored document, or nothing where there is no text yet
 * @param markdown - the whole new text
 */
export async function replaceRichText(
  stored: RichTextValue | null | undefined,
  markdown: string,
  options: ChangeOptions = {}
): Promise<RichTextChange> {
  const before = stored ?? EMPTY;
  const written = writeRichTextMarkdown(before);
  if (!written) return refused(notRichText);
  const reading = await readRichTextMarkdown(markdown, {
    placeholders: written.placeholders,
    budget: options.budget,
  });
  if (!reading.ok) return refused(...reading.problems);
  const known = {
    kept: keptIn(written),
    unchanged: unchangedIn(before, written, markdown, reading),
  };
  return finish(before, written, reading, options, losses =>
    carryOver(before.root.children, reading.value.root.children, known, losses)
  );
}

const keptIn = ({ placeholders }: RichTextMarkdown): ReadonlySet<unknown> =>
  new Set(placeholders.map(({ node }) => node));

/**
 * For each new block whose Markdown is that of a stored one, sign for sign, a
 * stored block with that Markdown. Any of several alike will do: it lends the
 * new one what the two are compared by, and which stored block goes where is
 * decided afterwards, in their order and each used once (`carry-over.ts`).
 */
function unchangedIn(
  stored: RichTextValue,
  written: RichTextMarkdown,
  markdown: string,
  { places, value }: Read
): ReadonlyMap<RichTextNode, RichTextNode> {
  const byText = new Map<string, RichTextNode>();
  for (const { start, end, from } of written.blocks) {
    const node = stored.root.children[from];
    if (node) byText.set(written.markdown.slice(start, end), node);
  }
  const unchanged = new Map<RichTextNode, RichTextNode>();
  value.root.children.forEach((node, i) => {
    const place = places[i];
    const alike = place && byText.get(markdown.slice(place.start, place.end));
    if (alike) unchanged.set(node, alike);
  });
  return unchanged;
}

const notRichText: ChangeProblem = {
  code: "empty",
  message: "What is stored here isn't a rich text document.",
};

// ============================================================
// Parts of it
// ============================================================

/** A block of the stored text that no edit has touched, and where it is now. */
interface Untouched {
  start: number;
  end: number;
  /** The stored children it is, `to` not among them. */
  readonly from: number;
  readonly to: number;
}

/**
 * A stored text with some of its words replaced. The edits are made in their
 * order, each on the text the one before it left, so a later one finds words
 * that an earlier one wrote. Either all of them are made or none.
 */
export async function editRichText(
  stored: RichTextValue | null | undefined,
  edits: readonly RichTextEdit[],
  options: ChangeOptions = {}
): Promise<RichTextChange> {
  const written = writeRichTextMarkdown(stored ?? EMPTY);
  if (!written) return refused(notRichText);
  if (!stored || written.markdown === "") {
    return refused({
      code: "empty",
      message:
        "There is no text here yet to change a part of. Give the whole text.",
    });
  }
  // What the edits themselves hold is spent too, so that many of them can't
  // make more work than the texts of one call may.
  const budget = options.budget ?? createMarkdownBudget();
  const overspent = spendCharacters(
    budget,
    edits.reduce(
      (sum, { find, replace }) => sum + find.length + replace.length,
      0
    )
  );
  if (overspent) return refused({ code: "limit", message: overspent });
  const edited = applyEdits(written, edits);
  if ("problem" in edited) return refused(edited.problem);
  const { markdown, untouched } = edited;
  const reading = await readRichTextMarkdown(markdown, {
    placeholders: written.placeholders,
    budget,
  });
  if (!reading.ok) return refused(...reading.problems);
  const places = placesOf(untouched, reading);
  if ("start" in places) {
    return refused({
      line: lineAt(markdown, places.start),
      code: "reach",
      message: `The change would alter how the text from here on is read, though it doesn't touch it: "${excerpt(markdown.slice(places.start, places.end))}". Close what the change opens, and leave an empty line after it.`,
    });
  }
  const known = { kept: keptIn(written), unchanged: new Map() };
  return finish(stored, written, reading, options, losses =>
    between(stored, reading, untouched, places.indexes, (before, after) =>
      carryOver(before, after, known, losses)
    )
  );
}

/** How many edits one change may have. */
export const MAX_EDITS = 100;

function applyEdits(
  { markdown, blocks }: RichTextMarkdown,
  edits: readonly RichTextEdit[]
):
  | { markdown: string; untouched: readonly Untouched[] }
  | { problem: ChangeProblem } {
  if (edits.length > MAX_EDITS) {
    return {
      problem: {
        code: "limit",
        message: `At most ${MAX_EDITS} edits can be made at once. Give the whole text, or send some of them in another call.`,
      },
    };
  }
  let text = markdown;
  let untouched = blocks.map((block): Untouched => ({ ...block }));
  for (const [index, edit] of edits.entries()) {
    const find = edit.find.replace(/\r\n?/g, "\n");
    const replace = edit.replace.replace(/\r\n?/g, "\n");
    const start = text.indexOf(find);
    const wasThere = start === -1 && index > 0 && markdown.includes(find);
    const problem = findProblem(text, find, start, wasThere);
    if (problem) return { problem: { ...problem, edit: index + 1 } };
    const end = start + find.length;
    // Asked before the text is made, so that no edit makes one too long to
    // be read.
    const long = tooLong(text.length - find.length + replace.length);
    if (long) {
      return { problem: { code: "limit", message: long, edit: index + 1 } };
    }
    text = text.slice(0, start) + replace + text.slice(end);
    // A block the edit only borders on is touched too: the two may join.
    untouched = untouched.filter(
      block => block.end < start || block.start > end
    );
    for (const block of untouched) {
      if (block.start <= end) continue;
      block.start += replace.length - find.length;
      block.end += replace.length - find.length;
    }
  }
  return { markdown: text, untouched };
}

/**
 * Why the words of an edit can't be found, or are found more than once.
 * `wasThere` says that an edit before it took them away.
 */
function findProblem(
  text: string,
  find: string,
  start: number,
  wasThere: boolean
): ChangeProblem | undefined {
  if (find === "") {
    return { code: "find", message: "An edit needs the words to replace." };
  }
  if (start === -1 && wasThere) {
    return {
      code: "find",
      message: `An edit before this one changed "${excerpt(find)}". The edits are made in their order, each on the text the one before it left: look for the words as they stand then.`,
    };
  }
  if (start === -1) {
    const nearest = nearestLine(text, find);
    return {
      code: "find",
      message: `The text doesn't have "${excerpt(find)}".${
        nearest
          ? ` The closest line is: ${nearest.text}`
          : " Read it again and copy the words as they stand in its Markdown."
      }`,
      ...(nearest ? { line: nearest.line } : {}),
    };
  }
  const count = timesIn(text, find);
  if (count === 1) return undefined;
  return {
    line: lineAt(text, start),
    code: "find",
    message: `"${excerpt(find)}" stands in the text ${count} times. Take more of the words around the one you mean.`,
  };
}

/**
 * How often words stand in a text, those that overlap included. It goes over
 * the text once whatever it looks for: each place is one after the last.
 */
function timesIn(text: string, find: string): number {
  let count = 0;
  let at = text.indexOf(find);
  while (at !== -1 && at < text.length) {
    count += 1;
    at = text.indexOf(find, at + 1);
  }
  return count;
}

const lettersOf = (text: string): string[] =>
  text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** The line that shares the most words with what an edit looked for. */
function nearestLine(
  text: string,
  find: string
): { line: number; text: string } | undefined {
  const wanted = new Set(lettersOf(find));
  let best: { line: number; text: string } | undefined;
  let score = 0;
  for (const [index, line] of text.split("\n").entries()) {
    const words = new Set(lettersOf(line));
    let shared = 0;
    for (const word of words) if (wanted.has(word)) shared += 1;
    const found = (2 * shared) / (words.size + wanted.size || 1);
    if (found > score) {
      score = found;
      best = { line: index + 1, text: excerpt(line, 200) };
    }
  }
  // Fewer shared words than this are chance.
  return score >= 0.3 ? best : undefined;
}

const lineAt = (text: string, offset: number): number =>
  text.slice(0, offset).split("\n").length;

function excerpt(text: string, length = 80): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > length ? `${line.slice(0, length - 3)}...` : line;
}

/**
 * Which child of the new document each untouched block is, or the first of
 * them that is not read as a block of its own any more.
 */
function placesOf(
  untouched: readonly Untouched[],
  { places }: Read
): { indexes: readonly number[] } | Untouched {
  const starts = new Map(places.map(({ start }, index) => [start, index]));
  const indexes: number[] = [];
  for (const block of untouched) {
    const index = starts.get(block.start);
    if (index === undefined || places[index]?.end !== block.end) return block;
    indexes.push(index);
  }
  return { indexes };
}

/** The stored children, with what stands between the untouched ones new. */
function between(
  stored: RichTextValue,
  { value }: Read,
  untouched: readonly Untouched[],
  indexes: readonly number[],
  carry: (
    before: readonly RichTextNode[],
    after: readonly RichTextNode[]
  ) => RichTextNode[]
): RichTextNode[] {
  const before = stored.root.children;
  const after = value.root.children;
  const out: RichTextNode[] = [];
  let from = 0;
  let start = 0;
  const change = (to: number, end: number): void => {
    out.push(...carry(before.slice(from, to), after.slice(start, end)));
  };
  untouched.forEach((block, i) => {
    const index = indexes[i] ?? 0;
    change(block.from, index);
    out.push(...before.slice(block.from, block.to));
    from = block.to;
    start = index + 1;
  });
  change(before.length, after.length);
  return out;
}

// ============================================================
// Both
// ============================================================

/** Problems with the blocks a change leaves out or names for removal. */
function removalProblems(
  { placeholders }: RichTextMarkdown,
  { missing }: Read,
  removeBlocks: readonly number[]
): ChangeProblem[] {
  const named = new Set(removeBlocks);
  const gone = new Set(missing.map(({ number }) => number));
  const problems = missing
    .filter(({ number }) => !named.has(number))
    .map(
      ({ number, kind, words, tag }): ChangeProblem => ({
        code: "placeholder",
        message: `Block ${number} (${kind}${words ? `, "${excerpt(words)}"` : ""}) is missing. Put its line back, or name it for removal: ${tag}`,
      })
    );
  for (const number of named) {
    if (gone.has(number)) continue;
    problems.push({
      code: "placeholder",
      message:
        number >= 1 && number <= placeholders.length
          ? `Block ${number} is named for removal, and its line is still in the text. Take one of the two out.`
          : `Block ${number} is named for removal, and the stored text has no such block.`,
    });
  }
  return problems;
}

function finish(
  stored: RichTextValue,
  written: RichTextMarkdown,
  reading: Read,
  { removeBlocks = [] }: ChangeOptions,
  carry: (losses: LossCount) => RichTextNode[]
): RichTextChange {
  const problems = removalProblems(written, reading, removeBlocks);
  if (problems.length > 0) return refused(...problems);
  const losses = new LossCount();
  const children = carry(losses);
  const before = stored.root.children;
  const value: RichTextValue = {
    ...stored,
    root: { ...stored.root, children },
  };
  const now = writeRichTextMarkdown(value);
  return {
    ok: true,
    value,
    markdown: now?.markdown ?? "",
    isChanged:
      children.length !== before.length ||
      children.some((child, i) => child !== before[i]),
    removed: reading.missing.map(({ number, kind, words }) => ({
      number,
      kind,
      words,
    })),
    lost: lossesOf(before, children, now, keptIn(written), losses),
  };
}
