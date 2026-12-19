/**
 * Whether a newer version of the document may be named by the next save: only
 * where nothing the save sends is older than it.
 *
 * A save names the version it was made from, and the server refuses it when
 * the document changed since. Named too new, the save puts an older value over
 * somebody's change and nothing is asked. So every field a save will send is
 * judged against the **base**: the form's values as they stood at the version
 * being named now. The base moves only with that version, never with a read
 * that was not named: measured from anything later, the second read after a
 * change compares the change with itself and finds nothing new.
 *
 * Two ways a field can be older than what was read:
 *
 * - the form keeps an unsaved edit in it, made over a value that has changed;
 * - an open document view holds its own copy of it, read once as the view
 *   opened (the page builder does), and hands that over before every save.
 *
 * A value that is not there to read, withheld from this person or missing, is
 * never the same as anything: a doubt is a save refused, not one accepted.
 *
 * @module components/features/entries/EntryForm/version-base
 */

type Values = Record<string, unknown>;

/** The form's values at the version being named. */
export interface Base {
  values: Values;
  /** The same as the server answered them, where a save of them set the base. */
  answered?: Values;
}

/** A read of the document, as the form takes it in. */
export interface Read {
  version: string | undefined;
  /** The document's values as the form holds them; absent, nothing is known. */
  values?: Values;
  /** The fields whose values stay the form's own; absent, it takes them all. */
  keeps?: readonly string[];
  /**
   * The read is at the very version the author's own change made, judged by
   * the server from this copy's version: what differs in the fields the form
   * keeps is the author's own doing.
   */
  ownChange?: boolean;
  /**
   * The read is of another document, or of this one in another language: the
   * form starts again from it, and there is nothing of it to be older than.
   */
  another?: boolean;
}

/** What an open view holds a copy of, read out of a document's values. */
export interface ViewContent {
  /** Undefined where it is not there to read. */
  of: (values: Values) => unknown;
  /** Whether this editor has held the document ever since the view opened. */
  heldThroughout: () => boolean;
}

/** The base a save that was accepted leaves: what it sent, and its answer. */
export function storedAs(sent: Values, item: unknown): Base {
  return typeof item === "object" && item !== null
    ? { values: sent, answered: item as Values }
    : { values: sent };
}

/**
 * Whether two stored values are the same: object keys in any order, and a key
 * that is absent the same as one holding undefined, which JSON cannot store.
 * An undefined value is not there to compare, so it equals nothing.
 */
function sameStored(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return false;
  return a === b || textOf(a) === textOf(b);
}

function textOf(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner).sort(([left], [right]) =>
            left < right ? -1 : 1
          )
        )
      : inner
  );
}

/** Whether `read` left what `of` picks as it stood at the base. */
function unchanged(
  of: (values: Values) => unknown,
  read: Values,
  base: Base
): boolean {
  const now = of(read);
  return (
    sameStored(now, of(base.values)) ||
    (base.answered !== undefined && sameStored(now, of(base.answered)))
  );
}

/**
 * Whether the next save, made from the form as it will stand once it takes
 * `read` in, sends nothing older than `read`.
 *
 * Each field the form keeps must be unchanged since the base, or already hold
 * what was read; what an open view holds must be unchanged, and the document
 * held by this editor since the view opened, since after a takeover or a
 * claim that lapsed anybody may have written.
 */
export function nothingOlder(
  read: Read,
  base: Base | null,
  form: Values,
  view: ViewContent | null
): boolean {
  const { values, keeps = [], ownChange = false } = read;
  // Nothing is known of what was read: fine for a form it replaces whole,
  // with no view over it, and for nothing else.
  if (values === undefined) return view === null && keeps.length === 0;
  const viewIsCurrent =
    view === null ||
    (base !== null &&
      view.heldThroughout() &&
      unchanged(view.of, values, base));
  if (!viewIsCurrent) return false;
  if (ownChange) return true;
  return keeps.every(name => {
    // Not sent: a save leaves out a field the form holds nothing for.
    if (form[name] === undefined) return true;
    return (
      sameStored(form[name], values[name]) ||
      (base !== null && unchanged(from => from[name], values, base))
    );
  });
}
