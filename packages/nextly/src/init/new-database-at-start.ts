/**
 * Whether the start under way found its database empty and is setting it up
 * itself: the one fact every check of a first start needs, decided once.
 *
 * A database with no Nextly table is set up by the start that meets it (in
 * development, and in production with migrations at start), and several
 * checks a start makes mean nothing there: no schema version is stored yet, no
 * plugin can have applied a module, and every table the start's own migrate
 * step meets was made by this start moments before. Each check used to find
 * that out for itself by failing, and said so as a warning on the first start
 * of every new project. The start decides it once instead, before it reads or
 * writes anything (`registerServicesOnce`), and hands it to the checks that
 * need it; this record carries it to the development start's schema apply
 * (`runBootTimeApplyIfDev`), which runs after registration returns, and there
 * to the companion check of its migrate step (`checkCompanionFiles`), which
 * is handed the adapter the start recorded.
 *
 * A start whose migrations at start set the database up records it as not
 * new: those leave a migration history, which every check then reads as on
 * any database.
 *
 * Kept per adapter, on `globalThis` so every copy of the module a dev server
 * loads reads the same record, and kept only for the start: its schema apply
 * forgets it once it has run, whatever it did, so nothing after the start
 * takes the database for a new one. Only a start records it (`getNextly`'s
 * and the request path's, each of which runs that apply next); a command's
 * registration runs none, so nothing would forget it.
 *
 * @module init/new-database-at-start
 */

const holder = globalThis as unknown as {
  __nextly_newDatabaseAtStart?: WeakSet<object>;
};

function newDatabases(): WeakSet<object> {
  holder.__nextly_newDatabaseAtStart ??= new WeakSet();
  return holder.__nextly_newDatabaseAtStart;
}

/** Record what the start on `adapter` found: a database it sets up itself, or not. */
export function recordNewDatabaseAtStart(
  adapter: object,
  isNew: boolean
): void {
  if (isNew) newDatabases().add(adapter);
  else newDatabases().delete(adapter);
}

/** Whether the start under way on `adapter` found its database empty and sets it up itself. */
export function newDatabaseAtStart(adapter: object): boolean {
  return newDatabases().has(adapter);
}

/** Forget what the start on `adapter` found, once its schema apply has run. */
export function forgetNewDatabaseAtStart(adapter: object): void {
  newDatabases().delete(adapter);
}
