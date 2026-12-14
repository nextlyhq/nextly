import type { FolderRegister } from "../plugin-builder";

import { keysArchiveTable } from "./archive";
import { AI_AUDIT_KINDS } from "./audit";
import { keyRoutes } from "./routes";
import { sealedValuesOf } from "./sealing";
import { createKeyStore } from "./store";

/**
 * Provider keys: the server's environment first, else a key saved in the AI
 * settings, sealed under the site's secret.
 *
 * Adds the write-only key routes, the activity-log kinds the package writes,
 * and the archive declaration that keeps `ai__keys` out of every export,
 * backup and copy. At start, hands the runtime the key store, so each run's
 * provider is built with the key settled for it and the key reaches nothing
 * else: no task, no other plugin, no answer.
 */
export const registerKeys: FolderRegister = (builder, runtime) => {
  builder.contribute({
    routes: keyRoutes(runtime.options),
    audit: { kinds: AI_AUDIT_KINDS },
    archive: { tables: { keys: keysArchiveTable } },
  });
  builder.onInit(ctx => {
    const store = createKeyStore(runtime.options, {
      db: ctx.db,
      sealed: () => sealedValuesOf(ctx),
      audit: () => ctx.audit,
      logger: ctx.logger,
    });
    runtime.useStores({
      apiKey: provider => store.apiKey(provider),
      logger: ctx.logger,
    });
  });
};
