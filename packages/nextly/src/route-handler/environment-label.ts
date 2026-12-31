/**
 * The site's own name for its environment (`admin.environment.label`), read
 * from the route handler's config store: the one reading the environment
 * mark, Settings › Environments and System health all take. It names the
 * environment beside its own name and never colours it; the config's `tone`
 * is not read.
 *
 * Imported on its own, so a reader does not load the route handler.
 *
 * @module route-handler/environment-label
 * @experimental
 */
import { getHandlerConfig } from "./handler-config";

/**
 * The label the site's config gives its environment, or null where it gives
 * none, gives only blank text, or no config is stored yet.
 *
 * @experimental
 */
export function siteEnvironmentLabel(): string | null {
  try {
    const label = getHandlerConfig()?.admin?.environment?.label;
    return typeof label === "string" && label.trim() !== "" ? label : null;
  } catch {
    // A config store that can't be read names no label, rather than failing
    // the answer the label is one line of.
    return null;
  }
}
