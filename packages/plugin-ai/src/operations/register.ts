import type { FolderRegister } from "../plugin-builder";

import { registerSettingsOperations } from "./settings/register";
import { registerSuggestionOperations } from "./suggestions/register";
import { registerTaskOperations } from "./tasks/register";

/**
 * The package's operations, for the CLI and the agent door. Each area adds
 * its own from inside its folder, so adding one never changes the entry.
 */
export const registerOperations: FolderRegister = (builder, runtime) => {
  registerSettingsOperations(builder, runtime);
  registerSuggestionOperations(builder, runtime);
  registerTaskOperations(builder, runtime);
};
