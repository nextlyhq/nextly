/**
 * The one trail model, as a Content place draws it with the reader's menu:
 * `useContentTrail`. The model itself, its places and its steps are in
 * `content-trail-model`; the places are re-exported here for the pages that
 * ask for a trail.
 *
 * @module lib/navigation/content-trail
 */

import { useContentMenuGroups } from "@admin/hooks/queries/useContentMenu";
import { useCollectionTrailRoot } from "@admin/hooks/useCollectionTrailRoot";

import {
  contentTrail,
  type Trail,
  type TrailPlace,
} from "./content-trail-model";

export type { TrailPlace } from "./content-trail-model";

/**
 * The trail for `place` as the reader's menu has it: the Content menu's
 * arranged headings (the read the panel draws) and, for a collection, the
 * plugin entry that lists it. Until the headings arrive, a type is drawn with
 * no group, which is how a type the menu does not group is drawn too.
 */
export function useContentTrail(place: TrailPlace): Trail {
  const headings = useContentMenuGroups().data;
  const pluginRoot = useCollectionTrailRoot(
    place.kind === "list" || place.kind === "entry"
      ? place.collection
      : undefined
  );
  return contentTrail(place, headings, pluginRoot);
}
