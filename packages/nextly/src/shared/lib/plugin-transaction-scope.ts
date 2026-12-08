/**
 * Whether the current async call chain runs inside a plugin's
 * `ctx.db.transaction`.
 *
 * On SQLite a plugin's transaction holds the database's only connection, so a
 * service called inside it joins it as a savepoint, and the plugin can still
 * roll it back after the service has finished. A service whose side effects
 * outside the database cannot be undone by that rollback (deleting stored
 * media files) asks this to tell a plugin's transaction from core's own
 * enclosing transactions, whose work it already accounts for.
 *
 * `AsyncLocalStorage` rather than a module flag: requests are served
 * concurrently, and only the plugin work's own call chain is inside the
 * transaction.
 *
 * @module shared/lib/plugin-transaction-scope
 */
import { AsyncLocalStorage } from "node:async_hooks";

const pluginTransaction = new AsyncLocalStorage<true>();

/** Run `work` marked as running inside a plugin's `ctx.db.transaction`. */
export function runInPluginTransaction<T>(work: () => Promise<T>): Promise<T> {
  return pluginTransaction.run(true, work);
}

/** True while the caller runs inside a plugin's `ctx.db.transaction`. */
export function inPluginTransaction(): boolean {
  return pluginTransaction.getStore() === true;
}

/**
 * The same question asked on every dialect, where the marker above is set on
 * SQLite alone (it answers for side effects only SQLite's single connection
 * makes a plugin's rollback reach). A write a core service would make in a
 * transaction of its own joins the plugin's as a savepoint on PostgreSQL and
 * MySQL too, so a service whose write must not ride on the plugin's
 * transaction asks this one.
 */
const pluginOwnTransaction = new AsyncLocalStorage<true>();

/** Run `work` marked as a plugin's `ctx.db.transaction`, on any dialect. */
export function runInPluginOwnTransaction<T>(
  work: () => Promise<T>
): Promise<T> {
  return pluginOwnTransaction.run(true, work);
}

/**
 * Run `work` no longer marked as inside a plugin's `ctx.db.transaction`: for
 * work held until that transaction commits, such as an event's delivery,
 * which runs once it is over but would otherwise inherit the marker with the
 * async context it was registered in. The async work it starts is unmarked
 * too.
 */
export function outsidePluginOwnTransaction<T>(work: () => T): T {
  return pluginOwnTransaction.exit(work);
}

/** True while the caller runs inside a plugin's `ctx.db.transaction`, on any dialect. */
export function inPluginOwnTransaction(): boolean {
  return pluginOwnTransaction.getStore() === true;
}
