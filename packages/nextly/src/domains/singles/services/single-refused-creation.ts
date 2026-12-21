/**
 * The Singles whose default document this process's database login refused
 * to store, so their reads answer the defaults without asking again.
 *
 * A read of a Single with no stored document creates it from its defaults,
 * unless the caller asked it not to (`createIfMissing: false`). A site served
 * on a login that may only read refuses that creation: its locking read and
 * its insert are both writes to the database. The read then answers the
 * defaults, built and not stored, as a read asked not to create answers them
 * (`whenAbsent: "default"`), and says once that it could not store them.
 *
 * Remembered per database connection (the adapter) and per Single's table,
 * for the life of the process: the next read of the same Single goes straight
 * to the defaults, rather than opening a transaction and taking a refused
 * lock on every request. A login that is given the right to write is seen at
 * the process's next start, or by the first save, which stores the document.
 *
 * @module domains/singles/services/single-refused-creation
 */

/** Each adapter's Singles, by table, whose creation its login refused. */
const refused = new WeakMap<object, Set<string>>();

/** Whether the login behind `adapter` refused to store `table`'s document. */
export function creationRefused(adapter: object, table: string): boolean {
  return refused.get(adapter)?.has(table) === true;
}

/**
 * Remember that the login behind `adapter` refused to store `table`'s
 * document; `true` the first time, so the caller says so once.
 */
export function rememberRefusedCreation(
  adapter: object,
  table: string
): boolean {
  let tables = refused.get(adapter);
  if (tables === undefined) {
    tables = new Set();
    refused.set(adapter, tables);
  }
  if (tables.has(table)) return false;
  tables.add(table);
  return true;
}
