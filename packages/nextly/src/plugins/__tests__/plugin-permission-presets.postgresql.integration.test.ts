/**
 * The preset roles a plugin's permission names, on postgresql. The suite is
 * `plugin-permission-presets-suite.ts`: its header says what is pinned.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { describePluginPermissionPresets } from "./plugin-permission-presets-suite";

describePluginPermissionPresets("postgresql");
