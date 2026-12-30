/**
 * How the queue says a filter's count: the number where the server counted to
 * the end, and the number as a floor ("500+", said "at least 500") where it
 * stopped short.
 *
 * A count that is a floor is never shown as a total: the server stops at a cap
 * on the documents it reads, or past a source it could not read, and a floor
 * of none can stand while work exists further back.
 *
 * @module components/features/translations/queue/queue-counts
 */

/** A count as it is shown, and as it is said to a screen reader. */
export interface CountShown {
  text: string;
  spoken: string;
}

/** `count` as the bar shows it, exact or a floor. */
export function countShown(count: number, exact: boolean): CountShown {
  return exact
    ? { text: String(count), spoken: String(count) }
    : { text: `${count}+`, spoken: `at least ${count}` };
}
