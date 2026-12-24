/**
 * The documents a field rule judges a write by, built one way for every door that asks.
 *
 * @module shared/lib/rule-documents
 */

import { detachData } from "./detach";

/** What {@link ruleDocuments} hands a write's field rules. */
export interface RuleDocuments {
  /**
   * The entry in the language asked, as it will stand once the write is made: what a rule reads
   * as `data`, its every sibling included.
   */
  after: Record<string, unknown>;
  /**
   * The same document without the values being judged: what they are compared with, so only a
   * field they set reads as changed.
   */
  unchanged: Record<string, unknown>;
}

/**
 * A rule reads `data` as the entry in the language it is asked in, as it will stand once the write
 * is made: `stored`, with what the same write sets that is judged elsewhere (`settled`) and then
 * the values judged here (`change`) laid over it, field by field. A rule that reads a field the
 * write leaves alone reads that language's own value of it, not nothing.
 *
 * The write is told from what it leaves alone by comparing `after` with `unchanged`, the same
 * document without `change`. Every field `change` does not set is the same object in both, so
 * only a field it sets can read as changed, whatever representation the stored document was read
 * in.
 */
export function ruleDocuments(args: {
  /** The entry in the language asked, as stored. */
  stored: Record<string, unknown>;
  /** What the same write sets in that language that is judged elsewhere: read, never judged here. */
  settled?: Record<string, unknown>;
  /** The values judged here, in the representation `stored` is in. */
  change: Record<string, unknown>;
}): RuleDocuments {
  const unchanged = { ...args.stored, ...args.settled };
  return { unchanged, after: { ...unchanged, ...args.change } };
}

/**
 * The entry a field rule reads as `data` on a write, every door's one answer: the entry in the
 * language the write writes, as it will stand once the write is made. `stored` is that entry as
 * it is stored, with `change`, what the write sets, laid over it field by field
 * ({@link ruleDocuments}'s `after`), so a rule reading a field the write leaves alone reads that
 * field's stored value rather than nothing. A write with no stored entry, such as a create, is
 * judged on `change` alone.
 *
 * A detached copy, so a rule changing what it is handed changes neither the entry nor what the
 * write sets.
 */
export function ruleEntryAfterWrite(args: {
  /** The entry in the language the write writes, as stored; absent where there is none. */
  stored?: Record<string, unknown>;
  /** What the write sets, in the representation `stored` is in. */
  change: Record<string, unknown>;
}): Record<string, unknown> {
  const after =
    args.stored === undefined
      ? args.change
      : ruleDocuments({ stored: args.stored, change: args.change }).after;
  return detachData(after);
}
