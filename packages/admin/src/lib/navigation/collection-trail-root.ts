/**
 * Where a collection's trail starts, on its list and on its documents.
 *
 * A collection that a plugin lists in its own main-menu entry sits under that
 * entry: the sidebar lights it there (`collectionContentSection`), so its
 * trail starts there too, named as the entry is and linking where the entry
 * opens. The plugin's own pages start their trail at the same step, so a
 * plugin's lists, documents and pages share one parent. Any other collection
 * keeps the page's usual first step.
 *
 * @module lib/navigation/collection-trail-root
 */
import { isPlacedInMainMenu } from "@admin/lib/plugins/plugin-place";

/** The trail's first step: what it says, and where it leads. */
export interface TrailRoot {
  readonly label: string;
  readonly href?: string;
}

/** What deciding the root reads of a plugin. */
export interface TrailRootPlugin {
  readonly name: string;
  readonly placement?: string;
  readonly collections?: readonly string[];
  readonly appearance?: { readonly label?: string };
}

/**
 * The step a collection's trail starts at: the plugin placed in the main
 * menu that lists the collection, under the label its entry shows (its
 * declared label, else its name), linking where `landingOf` says the entry
 * opens for the reader, or to nothing where nothing does; `undefined` where
 * no such plugin lists it.
 */
export function collectionTrailRoot<P extends TrailRootPlugin>(
  collection: string,
  plugins: readonly P[],
  landingOf: (plugin: P) => string | undefined
): TrailRoot | undefined {
  const owner = plugins.find(
    plugin =>
      isPlacedInMainMenu(plugin) &&
      (plugin.collections ?? []).includes(collection)
  );
  if (owner === undefined) return undefined;
  // `||`, as the sidebar's heading reads it: an empty label names nothing.
  const label = owner.appearance?.label || owner.name;
  const href = landingOf(owner);
  return href === undefined ? { label } : { label, href };
}

/**
 * The steps a collection's trail starts with, before the collection's own:
 * the plugin's step where a plugin's entry holds it, else `usual`, the page's
 * own first step. None where the plugin is named as the collection is (a
 * Forms plugin holding Forms), so a name is never said twice in a row; the
 * collection's own step is then the trail's first.
 */
export function trailStartSteps<Usual>(
  root: TrailRoot | undefined,
  collectionLabel: string,
  usual: Usual
): (TrailRoot | Usual)[] {
  if (root === undefined) return [usual];
  if (root.label === collectionLabel) return [];
  return [root];
}
