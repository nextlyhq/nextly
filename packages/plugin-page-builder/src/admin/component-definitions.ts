/**
 * The site's component definitions outside React: for the page's publish
 * question, which needs those a page places whether or not a field drawing
 * the page is on screen to have read them (`component-library-client` reads
 * them for one that is).
 *
 * @module admin/component-definitions
 */
import {
  componentUsageIn,
  type BlockDocument,
  type ComponentLookup,
} from "@nextlyhq/blocks-engine";
import { readPluginRoute } from "@nextlyhq/plugin-sdk/admin";

import {
  componentLibraryPath,
  PAGE_BUILDER_PLUGIN_NAME,
  type ComponentLibraryResponse,
  type LibraryComponent,
} from "../library-contract";

/**
 * The definitions in a list's answer, by id. A row saved without content
 * resolves nothing: the renderer draws its placeholder for an id not held.
 */
export function definitionsById(
  items: readonly LibraryComponent[]
): ReadonlyMap<string, BlockDocument> {
  const definitions = new Map<string, BlockDocument>();
  for (const item of items) {
    if (item.document !== null) definitions.set(item.id, item.document);
  }
  return definitions;
}

/**
 * The definitions `documents` are drawn with: `known` where it holds every
 * component they place, as an editor on screen has read them, else read now,
 * in the language `locale` names. A document past `maxNodes` counts as
 * placing one not known, since the rest of it was not read. Rejects where
 * the read does.
 */
export async function definitionsFor(
  documents: readonly BlockDocument[],
  known: ComponentLookup,
  { maxNodes, locale }: { maxNodes: number; locale: string | undefined }
): Promise<ComponentLookup> {
  const placed = documents.map(({ nodes }) =>
    componentUsageIn(nodes, maxNodes)
  );
  if (
    placed.every(
      ({ complete, ids }) =>
        complete && ids.every(id => known.get(id) !== undefined)
    )
  ) {
    return known;
  }
  const answer = await readPluginRoute<ComponentLibraryResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: componentLibraryPath(locale),
  });
  return definitionsById(answer?.items ?? []);
}
