/**
 * The stored containers an issue about a dropped field was found in.
 *
 * A dropped field's issue is told at the place it was stored (a removed row
 * at its old index), so redacting it against the document the write sends
 * would judge it by whichever row now holds that index, or by none. Its read
 * rules are asked of the stored containers instead: the issue is remembered
 * here with them, and the redaction (`issuesTheReaderMaySee`) lays them over
 * the document before it judges the issue.
 *
 * @module shared/lib/dropped-issue-context
 */

/** Where an issue about a dropped field was found. */
export interface DroppedContext {
  /** The stored containers, by top-level name. */
  readonly stored: Readonly<Record<string, unknown>>;
  /**
   * The language they were read in, where it is not the write's own: the
   * issue is judged by that language's read rules.
   */
  readonly language?: string;
  /**
   * Whether the document these issues would be judged against mixes the
   * write's values with `stored`: the stored containers are the only stored
   * values in it, and a rule reading a sibling would decide on a value the
   * writer sent. Mixed, the redaction asks the same judgment of the stored
   * containers alone, and where that withholds — a never-shown stored value
   * deciding the outcome — the issues name nothing.
   */
  readonly mixed?: boolean;
}

const CONTEXTS = new WeakMap<object, DroppedContext>();

/** Remember where `issue` was found. */
export function rememberDroppedContext(
  issue: object,
  context: DroppedContext
): void {
  CONTEXTS.set(issue, context);
}

/** Where `issue` was found, where it is about a dropped field. */
export function droppedContextOf(issue: object): DroppedContext | undefined {
  return CONTEXTS.get(issue);
}
