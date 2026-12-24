import type { FolderRegister } from "../plugin-builder";

import { registerSettingsOperations } from "./settings/register";

/**
 * The package's operations, for the CLI and the agent door. Each area adds
 * its own from inside its folder, so adding one never changes the entry.
 */
export const registerOperations: FolderRegister = (builder, runtime) => {
  registerSettingsOperations(builder, runtime);
};
