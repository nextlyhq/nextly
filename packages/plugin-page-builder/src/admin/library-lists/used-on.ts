/**
 * The libraries' "Used on" column: its words, and the batched read its cells
 * share.
 *
 * Each row's cell is drawn on its own and knows only its row, so each asks
 * for its own count; the reads asked in one turn (every cell of a list page)
 * are sent as ONE request naming them all, rather than one request per row.
 *
 * @module admin/library-lists/used-on
 */
import type { ComponentUsedOn } from "../../library-lists-contract";

/** The column's name on each list. */
export const USED_ON_LABEL = "Used on";

/** What a count of none says, as the builder's panels say it. */
const NOT_USED = "Not used";

/**
 * What a count of none says when it could not check every page: none was
 * found, which is not the same as unused, since the pages it could not check
 * may use the component.
 */
const NONE_FOUND = "None found";

/** Why a count found none without being able to say the component is unused. */
const PARTIAL_COUNT_NOTE = "Some pages couldn't be checked";

/**
 * How many pages use a component: "1 page", "3 pages", "Not used", and "At
 * least 500 pages" for a count that stopped at a bound, which as a bare
 * number would read as barely used. A bounded count that found none says
 * "None found" rather than "At least 0 pages", which says nothing.
 */
export function pagesUsedOnWords(count: ComponentUsedOn): string {
  const noun = count.pages === 1 ? "page" : "pages";
  if (count.floor && count.pages === 0) return NONE_FOUND;
  if (count.floor) return `At least ${String(count.pages)} ${noun}`;
  if (count.pages === 0) return NOT_USED;
  return `${String(count.pages)} ${noun}`;
}

/**
 * The note beside "None found": why the count could not say the component is
 * unused. None for any other count, whose words say what is known.
 */
export function pagesUsedOnNote(count: ComponentUsedOn): string | undefined {
  return count.floor && count.pages === 0 ? PARTIAL_COUNT_NOTE : undefined;
}

/** How many entries a template draws: "1 entry", "51 entries", "Not used". */
export function entriesUsedOnWords(entries: number): string {
  if (entries === 0) return NOT_USED;
  return `${String(entries)} ${entries === 1 ? "entry" : "entries"}`;
}

/** One cell waiting for its answer. */
interface Waiting<T> {
  readonly id: string;
  readonly resolve: (answer: T | null) => void;
  readonly reject: (cause: unknown) => void;
}

/**
 * A reader of one answer per id that asks `read` once for every id asked in
 * the same turn, at most `most` ids a request. An id the answer leaves out
 * reads as `null`; a request that fails fails every id it carried.
 */
export function batchedReader<T>(
  read: (ids: readonly string[]) => Promise<Readonly<Record<string, T>>>,
  most: number
): (id: string) => Promise<T | null> {
  let waiting: Waiting<T>[] = [];
  const send = (batch: readonly Waiting<T>[]): void => {
    const ids = [...new Set(batch.map(entry => entry.id))];
    for (let start = 0; start < ids.length; start += most) {
      const chunk = ids.slice(start, start + most);
      const carried = batch.filter(entry => chunk.includes(entry.id));
      read(chunk).then(
        answer => {
          for (const entry of carried) {
            entry.resolve(
              Object.hasOwn(answer, entry.id)
                ? (answer[entry.id] ?? null)
                : null
            );
          }
        },
        (cause: unknown) => {
          for (const entry of carried) entry.reject(cause);
        }
      );
    }
  };
  return id =>
    new Promise<T | null>((resolve, reject) => {
      if (waiting.length === 0) {
        // After this turn's cells have all asked: one request for them all.
        setTimeout(() => {
          const batch = waiting;
          waiting = [];
          send(batch);
        }, 0);
      }
      waiting.push({ id, resolve, reject });
    });
}
