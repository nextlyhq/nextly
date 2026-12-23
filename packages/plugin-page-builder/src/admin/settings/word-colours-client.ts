/**
 * The admin's side of colours on words that are not the site's: what the
 * editor asks before it offers "Custom color…", and the switch in Settings'
 * General tab, read and saved.
 *
 * Two questions with two answers. The editor asks what its author may do, in
 * the capability read it opens on; Settings asks what is saved, which only
 * those who may manage the site are told.
 *
 * @module admin/settings/word-colours-client
 */
import {
  usePluginRoute,
  writePluginRoute,
  type PluginRouteRead,
} from "@nextlyhq/plugin-sdk/admin";
import { useEffect, useRef } from "react";

import {
  CAPABILITY_ROUTE_PATH,
  PAGE_BUILDER_PLUGIN_NAME,
  WORD_COLOURS_ROUTE_PATH,
  type PatternCapabilityResponse,
  type SiteWordColours,
} from "../../library-contract";
import { useBuilderRoute } from "../builder-route-read";

/** The open editors to tell of a save, each by how it asks again. */
const askAgainOnSave = new Set<() => void>();

/**
 * Whether this author may give words a colour that is not the site's. No
 * until it is answered, and where that fails.
 *
 * The answer the editor opened with is kept until it asks again, so a save of
 * the switch in the builder's own Settings has it ask, and the canvas behind
 * them follows at once.
 */
export function useMayUseCustomWordColours(): boolean {
  const { data, error, refetch } = useBuilderRoute<PatternCapabilityResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: CAPABILITY_ROUTE_PATH,
    staleTime: 0,
  });
  const latest = useRef(refetch);
  useEffect(() => {
    latest.current = refetch;
  }, [refetch]);
  useEffect(() => {
    const ask = (): void => latest.current();
    askAgainOnSave.add(ask);
    return () => {
      askAgainOnSave.delete(ask);
    };
  }, []);
  // A failed read keeps its last answer, which can be a yes the switch has
  // since taken back: no until a read succeeds again.
  return error === null && data?.mayUseCustomWordColours === true;
}

/** What is saved, for Settings: no data for those who may not manage the site. */
export function useSavedWordColours(): PluginRouteRead<SiteWordColours> {
  return usePluginRoute<SiteWordColours>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: WORD_COLOURS_ROUTE_PATH,
    staleTime: 0,
  });
}

/**
 * Allow them on the site, or stop, and have every open editor ask again.
 * Rejects with the route's own sentence where it refuses, so General can say
 * why.
 */
export async function saveCustomWordColours(
  customWordColours: boolean
): Promise<SiteWordColours> {
  const body: SiteWordColours = { customWordColours };
  const answer = await writePluginRoute<{
    readonly message: string;
    readonly item: SiteWordColours;
  }>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: WORD_COLOURS_ROUTE_PATH,
    method: "PUT",
    body,
  });
  if (answer === undefined) {
    throw new Error("The site did not answer. Try again.");
  }
  for (const ask of askAgainOnSave) ask();
  return answer.item;
}
