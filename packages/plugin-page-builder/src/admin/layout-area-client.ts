/**
 * The published components marked for an area, with their pictures once a
 * page's Header or Footer row opens its menu, through the plugin's route.
 *
 * @module @nextlyhq/plugin-page-builder/admin/layout-area-client
 */
import type { RegionArea } from "@nextlyhq/blocks-engine";
import { useDocumentLocale, usePluginRoute } from "@nextlyhq/plugin-sdk/admin";

import {
  areaComponentsPath,
  type AreaComponentsResponse,
} from "../layout-area-contract";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";

/** One read of the components marked for an area, as the hook answers it. */
export interface AreaComponentsRead {
  readonly data: AreaComponentsResponse | undefined;
  readonly error: unknown;
  readonly refetch: () => void;
}

/**
 * The published components marked for `area`, in the language being edited,
 * with their pictures' definitions when `pictures` is asked. Asked again on
 * every mount: a component published in another tab is a choice the author
 * should see.
 */
export function useAreaComponents(
  area: RegionArea,
  ask: { readonly enabled?: boolean; readonly pictures?: boolean } = {}
): AreaComponentsRead {
  const locale = useDocumentLocale()?.code ?? null;
  const read = usePluginRoute<AreaComponentsResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: areaComponentsPath(area, {
      locale,
      ...(ask.pictures === true ? { pictures: true } : {}),
    }),
    enabled: ask.enabled ?? true,
    staleTime: 0,
  });
  return { data: read.data, error: read.error, refetch: read.refetch };
}
