/**
 * The reads behind the libraries' "Used on" column: each component's pages,
 * asked by every row's cell and sent as one request per list page, and every
 * collection template's entries, in one read.
 *
 * @module admin/library-lists/used-on-client
 */
import { readPluginRoute, usePluginRoute } from "@nextlyhq/plugin-sdk/admin";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { PAGE_BUILDER_PLUGIN_NAME } from "../../library-contract";
import {
  COMPONENT_USED_ON_ROUTE_PATH,
  TEMPLATE_USES_ROUTE_PATH,
  USED_ON_IDS_PARAM,
  USED_ON_MAX_IDS,
  type ComponentUsedOn,
  type ComponentUsedOnResponse,
  type TemplateUsesResponse,
} from "../../library-lists-contract";

import { batchedReader } from "./used-on";

/** Each component's count, the cells of one list page asked together. */
const componentUsedOn = batchedReader<ComponentUsedOn>(
  async ids =>
    (await readPluginRoute<ComponentUsedOnResponse>({
      plugin: PAGE_BUILDER_PLUGIN_NAME,
      path: `${COMPONENT_USED_ON_ROUTE_PATH}?${new URLSearchParams({
        [USED_ON_IDS_PARAM]: ids.join(","),
      }).toString()}`,
    })) ?? {},
  USED_ON_MAX_IDS
);

/**
 * How many pages use one component: `undefined` while on its way or where
 * it could not be read, `null` where it was not counted for this reader.
 */
export function useComponentUsedOn(
  id: string
): ComponentUsedOn | null | undefined {
  const { data } = useQuery(usedOnQuery(id));
  return data;
}

/** One component's count, read afresh each time it is shown. */
function usedOnQuery(id: string) {
  return {
    queryKey: ["page-builder", "component-used-on", id],
    queryFn: () => componentUsedOn(id),
    // Read afresh each time the list is opened: a page placing the component
    // is saved elsewhere, which knows nothing of these counts.
    staleTime: 0,
    refetchOnMount: "always" as const,
    retry: false,
  };
}

/**
 * How many pages use each of these components, by id, the same read as the
 * list's cells: asked together, one request per hundred. A component not
 * read yet, or not counted for this reader, is absent.
 */
export function useComponentsUsedOn(
  ids: readonly string[]
): ReadonlyMap<string, ComponentUsedOn> {
  const answers = useQueries({ queries: ids.map(usedOnQuery) });
  const pairs = ids.flatMap((id, index) => {
    const data = answers[index]?.data;
    return data == null ? [] : [[id, data] as const];
  });
  // One map for as long as the answers stay the same, built from their
  // spelling, so what is built from it is not built again on every render.
  const key = JSON.stringify(pairs);
  return useMemo(
    () => new Map(JSON.parse(key) as [string, ComponentUsedOn][]),
    [key]
  );
}

/** How many entries each collection template draws, read as the list opens. */
export function useTemplateUses(): ReturnType<
  typeof usePluginRoute<TemplateUsesResponse>
> {
  return usePluginRoute<TemplateUsesResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: TEMPLATE_USES_ROUTE_PATH,
    staleTime: 0,
  });
}
