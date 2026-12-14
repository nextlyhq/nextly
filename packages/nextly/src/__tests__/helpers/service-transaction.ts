// Runs a test's work in a transaction the way a service opens one
// (`BaseService.withTransaction`), so code under test that is handed a `tx`
// gets what a service would hand it: on SQLite, the adapter's transaction
// with the shared Drizzle handle, whose own `transaction` refuses async work;
// on PostgreSQL and MySQL, the Drizzle handle's transaction and its `tx`.
// A bare Drizzle handle passed as `tx` is not in any transaction there, so
// work that opens a savepoint on it (an audit row's write) is refused.
import type { TestDialect, TestNextly } from "../../plugins/test-nextly";

export function inServiceTransaction<Tx, T>(
  t: TestNextly,
  dialect: TestDialect,
  work: (tx: Tx) => Promise<T>
): Promise<T> {
  const db = t.adapter.getDrizzle() as unknown as Tx & {
    transaction: (work: (tx: Tx) => Promise<T>) => Promise<T>;
  };
  if (dialect === "sqlite") {
    return t.adapter.transaction(() => work(db));
  }
  return db.transaction(work);
}
