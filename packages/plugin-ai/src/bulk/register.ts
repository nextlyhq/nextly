import type { FolderRegister } from "../plugin-builder";

import { bulkRunKind } from "./kind";
import { bulkRoutes } from "./routes";
import { startBulk } from "./started";

/**
 * AI jobs over many entries: one task run on each, a step at a time on the
 * site's jobs runner, each result kept as a suggestion. Adds the kind their
 * runs are of and their routes; at start, keeps the plugin's database, runs
 * and logger for the steps. A job keeps everything on its run, so there is no
 * table of its own to clean up.
 */
export const registerBulk: FolderRegister = (builder, runtime) => {
  builder.contribute({
    runKinds: [bulkRunKind(runtime)],
    routes: bulkRoutes(runtime),
  });
  builder.onInit(ctx => {
    startBulk(runtime, ctx);
  });
};
