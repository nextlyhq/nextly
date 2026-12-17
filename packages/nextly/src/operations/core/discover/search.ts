/**
 * Finding commands by words: `nextly commands --search <words>`. A command matches when every
 * word searched for starts a word of its command (a word its group also answers to included), its
 * summary or its description; the best come
 * first, a word of the command itself counting most, then the summary, then the description, and
 * in each the word itself above a longer word it only starts ("publish" above "published").
 *
 * @module operations/core/discover/search
 * @experimental
 */
import type { GroupAlias } from "../../../cli/render/program-commands";

import type { CommandEntry } from "./document";

/**
 * The words a group of `entry`'s also answers to (`site` for `sites add`), as the program
 * declares them.
 */
function groupAliasWords(
  entry: CommandEntry,
  groupAliases: readonly GroupAlias[]
): string[] {
  return groupAliases
    .filter(
      ({ group }) =>
        group.length < entry.command.length &&
        group.every((word, index) => entry.command[index] === word)
    )
    .map(({ alias }) => alias);
}

/** What a match counts, by where it was found. */
const WEIGHTS = Object.freeze({
  commandWord: 8,
  commandStart: 5,
  summaryWord: 4,
  summaryStart: 3,
  descriptionWord: 2,
  descriptionStart: 1,
});

/** How `term` matches `words`: as one of them, as the start of one, or not at all. */
function matchIn(
  words: readonly string[],
  term: string
): "word" | "start" | undefined {
  if (words.includes(term)) return "word";
  return words.some(word => word.startsWith(term)) ? "start" : undefined;
}

/** The words of `text`, lower-cased: letters and digits, split at anything else. */
function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(word => word.length > 0);
}

/** How well `term` matches `entry`, or 0 where it does not. */
function termScore(
  entry: CommandEntry,
  term: string,
  groupAliases: readonly GroupAlias[]
): number {
  const commandWords = [
    ...entry.command,
    ...groupAliasWords(entry, groupAliases),
    ...(entry.kind === "operation"
      ? entry.aliases.flatMap(alias => alias.command)
      : entry.aliases.flat()),
  ].flatMap(wordsOf);
  if (commandWords.includes(term)) return WEIGHTS.commandWord;
  if (commandWords.some(word => word.startsWith(term))) {
    return WEIGHTS.commandStart;
  }
  const inSummary = matchIn(wordsOf(entry.summary), term);
  if (inSummary !== undefined) {
    return inSummary === "word" ? WEIGHTS.summaryWord : WEIGHTS.summaryStart;
  }
  const description = entry.kind === "operation" ? entry.description : "";
  const inDescription = matchIn(wordsOf(description), term);
  if (inDescription === undefined) return 0;
  return inDescription === "word"
    ? WEIGHTS.descriptionWord
    : WEIGHTS.descriptionStart;
}

/**
 * The entries of `entries` that match every word of `query`, best first; entries that match as
 * well keep their order. A query with no words matches none.
 *
 * @experimental
 */
export function searchCommands(
  entries: readonly CommandEntry[],
  query: string,
  groupAliases: readonly GroupAlias[] = []
): CommandEntry[] {
  const terms = wordsOf(query);
  if (terms.length === 0) return [];
  return entries
    .map((entry, index) => {
      const scores = terms.map(term => termScore(entry, term, groupAliases));
      return {
        entry,
        index,
        score: scores.every(score => score > 0)
          ? scores.reduce((sum, score) => sum + score, 0)
          : 0,
      };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ entry }) => entry);
}
