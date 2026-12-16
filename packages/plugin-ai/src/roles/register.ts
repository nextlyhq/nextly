import type { FolderRegister } from "../plugin-builder";

import { roleRoutes } from "./routes";
import { createRoleStore } from "./store";

/**
 * Model roles: every task asks for a role, never a model, and the owner maps
 * each role to one provider's model in the config or in the AI settings, the
 * config winning. Adds the AI settings' routes for roles, and at start hands
 * the runtime the mappings saved in the AI settings.
 */
export const registerRoles: FolderRegister = (builder, runtime) => {
  builder.contribute({ routes: roleRoutes(runtime.options) });
  builder.onInit(ctx => {
    const store = createRoleStore(runtime.options, {
      db: ctx.db,
      audit: () => ctx.audit,
    });
    runtime.useStores({ storedRoles: () => store.stored() });
  });
};
