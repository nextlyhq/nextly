/**
 * Which components are the site's default header and footer, read under the
 * read of components so every reader of the Components list sees its "Site
 * default" mark, whether or not they may open Settings.
 *
 * @module admin/components-list/site-defaults-client
 */
import { usePluginRoute } from "@nextlyhq/plugin-sdk/admin";

import { PAGE_BUILDER_PLUGIN_NAME } from "../../library-contract";
import {
  SITE_DEFAULTS_ROUTE_PATH,
  type SiteDefaultsRead,
} from "../../library-lists-contract";

/** The site's default header and footer ids, read afresh as the list opens. */
export function useSiteDefaults(): ReturnType<
  typeof usePluginRoute<SiteDefaultsRead>
> {
  return usePluginRoute<SiteDefaultsRead>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: SITE_DEFAULTS_ROUTE_PATH,
    staleTime: 0,
  });
}
