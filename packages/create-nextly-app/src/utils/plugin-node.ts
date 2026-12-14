// The range test is the CLI's one semver reading, shared with the Next.js
// and React check an existing app goes through.
import { satisfiesRange } from "./version-range";

/**
 * The Node versions a scaffolded plugin supports, and the check that refuses
 * to scaffold one on a Node it cannot build on.
 *
 * A plugin builds with tsdown, tests with Vitest and installs the Nextly
 * packages, and each declares the Node it runs on; the plugin's floor is where
 * all three agree. The packages' floor is the highest of them, so it decides
 * the range, and a plugin never promises a Node its own `nextly` install warns
 * about. `scaffold-plugin.test.ts` derives this range from the installed
 * tools' `engines` and the packages' own, so a bump that moves any of them
 * fails there.
 */
export const PLUGIN_NODE_ENGINES = "^22.22.2 || ^24.15.0 || >=26.0.0";

/**
 * Why the plugin template cannot be scaffolded on `nodeVersion`, or
 * `undefined` when it can. Checked before anything is written, since a plugin
 * scaffolded on an older Node would install and then fail its first build.
 */
export function pluginNodeRefusal(nodeVersion: string): string | undefined {
  if (satisfiesRange(nodeVersion, PLUGIN_NODE_ENGINES)) return undefined;
  return (
    `The plugin template builds with tools and installs Nextly packages that need Node ${PLUGIN_NODE_ENGINES}, ` +
    `and this is Node ${nodeVersion}. Install a supported Node (for example ` +
    "`nvm install 24`) and run create-nextly-app again."
  );
}
