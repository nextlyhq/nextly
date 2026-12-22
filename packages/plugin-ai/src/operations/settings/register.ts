import type { FolderRegister } from "../../plugin-builder";

import { settingsOperations } from "./operations";
import { startSettings } from "./started";

/**
 * The AI settings' operations, under core's `ai` noun, for this machine's
 * door (which `nextly ai setup` runs them on) and a live site's command
 * door; at start, keeps the stores they reach.
 */
export const registerSettingsOperations: FolderRegister = (
  builder,
  runtime
) => {
  builder.contribute({ operations: settingsOperations(runtime) });
  builder.onInit(ctx => {
    startSettings(runtime, ctx);
  });
};
