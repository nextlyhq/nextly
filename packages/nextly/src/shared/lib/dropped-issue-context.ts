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

const CONTEXTS = new WeakMap<object, Readonly<Record<string, unknown>>>();

/** Remember that `issue` was found in the stored containers `stored`. */
export function rememberDroppedContext(
  issue: object,
  stored: Readonly<Record<string, unknown>>
): void {
  CONTEXTS.set(issue, stored);
}

/** The stored containers `issue` was found in, where it is about a dropped field. */
export function droppedContextOf(
  issue: object
): Readonly<Record<string, unknown>> | undefined {
  return CONTEXTS.get(issue);
}
