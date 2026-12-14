/**
 * The admin's side of the site's default header and footer: the read
 * Settings' General tab draws its two pickers from, and their save.
 *
 * @module admin/settings/site-parts-client
 */
import { usePluginRoute, writePluginRoute } from "@nextlyhq/plugin-sdk/admin";

import {
  PAGE_BUILDER_PLUGIN_NAME,
  SITE_PARTS_ROUTE_PATH,
  type SitePartChoice,
  type SitePartsRead,
  type SitePartsRequest,
} from "../../library-contract";

/** The read General draws its pickers from. */
export type SitePartsQuery = ReturnType<typeof usePluginRoute<SitePartsRead>>;

/** The site's header and footer, read afresh as General mounts. */
export function useSiteParts(enabled = true): SitePartsQuery {
  return usePluginRoute<SitePartsRead>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: SITE_PARTS_ROUTE_PATH,
    staleTime: 0,
    enabled,
  });
}

/**
 * Save the site's header, footer or both. Rejects with the route's own
 * sentence where it refuses, so General can say why.
 */
export async function saveSiteParts(
  request: SitePartsRequest
): Promise<SitePartsRead> {
  const answer = await writePluginRoute<{
    readonly message: string;
    readonly item: SitePartsRead;
  }>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: SITE_PARTS_ROUTE_PATH,
    method: "PUT",
    body: request,
  });
  if (answer === undefined) {
    throw new Error("The site did not answer. Try again.");
  }
  return answer.item;
}

/** A part's choice as a select's value: `none`, or the component's id. */
export function choiceValue(choice: SitePartChoice | null): string | undefined {
  if (choice === null) return undefined;
  return choice.kind === "none"
    ? NONE_VALUE
    : `${COMPONENT_PREFIX}${choice.id}`;
}

/** A select's value read back as a part's choice. */
export function choiceOf(value: string): SitePartChoice {
  return value === NONE_VALUE
    ? { kind: "none" }
    : { kind: "component", id: value.slice(COMPONENT_PREFIX.length) };
}

/** Whether two choices say the same thing. */
export function sameChoice(
  a: SitePartChoice | null,
  b: SitePartChoice | null
): boolean {
  return choiceValue(a) === choiceValue(b);
}

/** The select's value for None, which no component id can take. */
const NONE_VALUE = "none";
/** Every component's value starts with this, so none reads as None. */
const COMPONENT_PREFIX = "component:";
