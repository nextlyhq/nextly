/**
 * Which globals are singletons and which changed singletons fail a file, apart
 * from `shared-module-guards.ts`, which registers hooks when it loads, so that
 * the rules can be tested without registering them a second time.
 */

/** The names of nextly's string-named singletons: `__nextly<something>`. */
const SINGLETON_NAME = /^__nextly/;

/**
 * The keys of nextly's symbol-named singletons, read from the global symbol
 * registry: `Symbol.for("nextly/<something>")` or `Symbol.for("nextly.<something>")`.
 */
const SINGLETON_SYMBOL = /^nextly[./]/;

/**
 * The process-wide singletons nextly keeps on `target` (`globalThis`), so they
 * survive a module being loaded twice under Next.js. Two kinds of name, and each
 * prefix finds the ones added after this was written:
 *
 * - a string beginning `__nextly`: the hook, route and filter registries, the DI
 *   container, the event bus, flags, factories and the rest;
 * - a registered symbol whose key begins `nextly/` or `nextly.`, as
 *   `Symbol.for("nextly/cache-components-off-warned")`: what is said once per
 *   process, the lines waiting for an app's logger, and the rest of the state
 *   kept that way. A line a file left waiting there would reach the next
 *   file's logger.
 *
 * A symbol-named property that cannot be removed or replaced (defined
 * non-configurable, as the request-scope stores are) is left out: it was made
 * so to last the whole process, and could not be put back.
 */
export function singletonKeys(target: object): PropertyKey[] {
  return Reflect.ownKeys(target).filter(key => {
    if (typeof key === "string") return SINGLETON_NAME.test(key);
    const registered = Symbol.keyFor(key);
    return (
      registered !== undefined &&
      SINGLETON_SYMBOL.test(registered) &&
      Reflect.getOwnPropertyDescriptor(target, key)?.configurable === true
    );
  });
}

/** A singleton's name in a report: a string as it is, a symbol as code names it. */
export function singletonName(key: PropertyKey): string {
  return typeof key === "symbol"
    ? `Symbol.for(${JSON.stringify(Symbol.keyFor(key) ?? key.description ?? "")})`
    : String(key);
}

/**
 * Singletons a file changes by using them, which a later file cannot depend on,
 * so each is put back after the file like every other singleton, but is not a
 * failure:
 *
 * - The loaded dialects' tables, which only cache immutable modules a file
 *   asked for. A file that loads another dialect leaves nothing a later file
 *   would not get by loading it too; putting it back keeps a file from passing
 *   only because an earlier one loaded a dialect.
 * - The role version this process last read (`services/lib/rbac-epoch`), which
 *   every permission check reads and refreshes, so any file asking one changes
 *   when it was read. A file that depends on its starting value resets it
 *   (`resetEpochForTests`), as it did while the version was module state.
 * - What the migration files read say (`domains/schema/migrate/read-unchanged`),
 *   kept by each file's device, inode, size and modification time, so an entry
 *   answers only for the file exactly as it was. Any file reading a history fills it; a
 *   later file gets the same answer from it as from reading its own files.
 *
 * Named exactly, not by pattern: a change to any other `__nextly*` singleton,
 * one whose name merely begins with one of these, still fails the file.
 */
export const RESTORED_QUIETLY: ReadonlySet<string> = new Set([
  "__nextly_dialectTables",
  "__nextly_rbacEpoch",
  "__nextly_readUnchanged",
]);

/**
 * The report names of the changed singletons a file is failed for. Each change
 * names its singleton (`singletonName`) and its report name: the singleton's, or
 * `singleton.field` for one of its fields.
 */
export function failingSingletons(
  changed: ReadonlyArray<{ singleton: string; label: string }>
): string[] {
  return [
    ...new Set(
      changed
        .filter(kept => !RESTORED_QUIETLY.has(kept.singleton))
        .map(kept => kept.label)
    ),
  ];
}
