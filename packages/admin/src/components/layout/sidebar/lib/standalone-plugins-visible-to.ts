/**
 * The standalone plugins the reader may see in the rail.
 *
 * A plugin's own entry is shown exactly when it opens something for the
 * reader (`standalonePluginDestination`): its main page where the page's own
 * permission lets them in, a collection its panel lists that the server's
 * answer lets them read, or an item of its own panel whose link opens for
 * them. That is the same answer the entry's address and its panel are drawn
 * from, so the rail never offers an entry that opens an empty panel, and
 * never hides one that would open a page the reader may use. The place grants
 * nothing: each page still refuses whoever its own permission refuses.
 *
 * @module components/layout/sidebar/lib/standalone-plugins-visible-to
 */
import type { PluginMetadata } from "@admin/types/branding";

import {
  type StandaloneLandingReader,
  standalonePluginDestination,
} from "./standalone-plugin-landing";

export function standalonePluginsVisibleTo<P extends PluginMetadata>(
  plugins: readonly P[],
  reader: StandaloneLandingReader
): P[] {
  return plugins.filter(
    plugin => standalonePluginDestination(plugin, reader) !== undefined
  );
}
