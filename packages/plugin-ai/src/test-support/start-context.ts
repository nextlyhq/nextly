import type { PluginContext } from "@nextlyhq/plugin-sdk";

import type { FetchFunction } from "../providers/catalog";

/**
 * A database holding none of the package's rows: every read answers nothing
 * and every write fails, so a case that should write nothing proves it.
 */
function emptyDatabase(): PluginContext["db"] {
  const noRows = {
    where: () => noRows,
    all: () => Promise.resolve([]),
    first: () => Promise.resolve(null),
  };
  const refuse = () =>
    Promise.reject(new Error("this case writes nothing to the database"));
  const db = {
    table: () => ({}),
    select: () => noRows,
    insert: refuse,
    update: () => ({ where: refuse }),
    delete: () => ({ where: refuse }),
  };
  return db as unknown as PluginContext["db"];
}

/**
 * The context the plugin's start is handed, standing in for core's: the
 * transport, a database with no saved roles or keys, a silent logger and no
 * sealing. Built by hand, so only what the start reads is here.
 */
export function startContext(fetch: FetchFunction | undefined): PluginContext {
  const silent = () => undefined;
  return {
    fetch,
    db: emptyDatabase(),
    logger: { debug: silent, info: silent, warn: silent, error: silent },
    security: {},
  } as unknown as PluginContext;
}
