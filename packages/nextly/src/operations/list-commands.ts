/**
 * Which commands list: their result is a page of `items`, they take `--limit`,
 * `--after` and `--all`, and a run of one says where its page ended.
 *
 * One answer for the command line, which offers the flags, and for the run
 * path, which reads the page, so a list can't have one without the other.
 *
 * @module operations/list-commands
 */

/** The last words of the commands that list: `posts list`, and what waits for you, `workflows waiting`. */
const LISTING_VERBS: ReadonlySet<string> = new Set(["list", "waiting"]);

/** Whether the command `words` spell lists, by its last word. */
export function commandLists(words: readonly string[]): boolean {
  const verb = words.at(-1);
  return verb !== undefined && LISTING_VERBS.has(verb);
}
