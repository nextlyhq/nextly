// The person's Nextly settings folder, published as
// `@nextlyhq/telemetry/settings-folder`. It is the folder the usage-data
// consent file already lives in: `conf` with the project name "nextly" keeps
// its file there. Code that needs the folder (to keep its own settings beside
// that file) imports this entry, so the product computes the folder in one
// place and never loads the usage-data client just to learn a path.
//
// The folder is worked out at each call, by the rule `env-paths` uses for a
// config folder. `env-paths` reads the home directory once, when it is first
// imported, so a process that moves HOME afterwards (a test keeping a run's
// settings in a folder of its own) would still have written the person's own
// folder on macOS, where nothing but the home directory decides it.
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { CONF_PROJECT_NAME, CONF_PROJECT_SUFFIX } from "./constants.js";

/**
 * The folder Nextly keeps a person's settings in on this machine: the folder
 * `conf` picks for the consent store, resolved to an absolute path as `conf`
 * resolves it, from the home directory and `env`'s variables as they are now.
 *
 * - macOS: `~/Library/Preferences/nextly-nodejs`
 * - Linux: `$XDG_CONFIG_HOME/nextly-nodejs` (default `~/.config/nextly-nodejs`)
 * - Windows: `%APPDATA%\\nextly-nodejs\\Config` (default
 *   `~/AppData/Roaming/nextly-nodejs/Config`)
 *
 * It only computes the path; it doesn't create the folder.
 *
 * @experimental
 */
export function nextlySettingsFolder(
  env: Readonly<Record<string, string | undefined>> = process.env
): string {
  const name = `${CONF_PROJECT_NAME}-${CONF_PROJECT_SUFFIX}`;
  const home = homedir();
  if (process.platform === "darwin") {
    return resolve(join(home, "Library", "Preferences", name));
  }
  if (process.platform === "win32") {
    const appData = env.APPDATA || join(home, "AppData", "Roaming");
    return resolve(join(appData, name, "Config"));
  }
  const configHome = env.XDG_CONFIG_HOME || join(home, ".config");
  return resolve(join(configHome, name));
}
