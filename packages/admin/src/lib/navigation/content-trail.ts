/**
 * The one trail model: where a list, an entry, a Single, a view of Content
 * (the Singles list) or a settings page sits, as the steps the top bar draws
 * before the page's own name.
 *
 * - Content's places start at Content, then the group the Content menu lists
 *   the type under (as the server arranges it, so a saved arrangement moves
 *   the trail with the menu), then, on an entry, its list.
 * - A type a plugin lists in its own menu entry starts at that entry instead
 *   (`trailStartSteps`), with no Content and no group.
 * - A list of Content's own that is no type, as the Singles list, is under
 *   Content alone.
 * - A settings page starts at Settings.
 *
 * Only a step with a page of its own carries an address. Content and a group
 * have none: Content forwards to the reader's last list, and a group is a
 * heading. Content is the step that opens the menu (`opensMenu`), which a
 * narrow bar offers as the way back where no step has a page.
 *
 * @module lib/navigation/content-trail
 */

import { useContentMenuGroups } from "@admin/hooks/queries/useContentMenu";
import { useCollectionTrailRoot } from "@admin/hooks/useCollectionTrailRoot";

import { trailStartSteps, type TrailRoot } from "./collection-trail-root";

/** One step before the page's own name. */
export interface TrailStep {
  readonly label: string;
  /** Where it leads, only where it has a page of its own. */
  readonly href?: string;
  /** It opens the menu on its Content panel: the trail's Content step. */
  readonly opensMenu?: true;
}

/** A trail: its steps, outermost first, and the page's own name. */
export interface Trail {
  readonly steps: readonly TrailStep[];
  readonly current: string;
}

/** A Content menu heading, as the server answers it. */
export type MenuHeading = { readonly items: readonly MenuItem[] } & (
  | { readonly kind: "group"; readonly name: string }
  | { readonly kind: "collections" | "singles" | "plugin" }
);

/** A type a heading lists. */
export interface MenuItem {
  readonly kind: "collection" | "single";
  readonly slug: string;
}

/** Where a page sits. */
export type TrailPlace =
  | {
      readonly kind: "list";
      readonly collection: string;
      readonly plural: string;
    }
  | {
      readonly kind: "entry";
      readonly collection: string;
      readonly plural: string;
      /** Where its list is. */
      readonly listHref: string;
      readonly title: string;
    }
  | { readonly kind: "single"; readonly single: string; readonly label: string }
  /** A list of Content's own that is no type, as the Singles list. */
  | { readonly kind: "view"; readonly name: string }
  | {
      readonly kind: "settings";
      readonly settingsHref: string;
      /** The page's parent within Settings, where it has one. */
      readonly parent?: { readonly label: string; readonly href: string };
      /** The page's own name; absent on the settings root itself. */
      readonly current?: string;
    };

/** The Content step: no page of its own, it opens the menu. */
const CONTENT: TrailStep = { label: "Content", opensMenu: true };

/**
 * The name of the group the menu lists a type under, or nothing where it is
 * under a fallback heading (Collections, Singles) or a plugin's, or not
 * listed at all.
 */
export function contentGroupOf(
  headings: readonly MenuHeading[] | undefined,
  item: MenuItem
): string | undefined {
  const heading = headings?.find(each =>
    each.items.some(
      listed => listed.kind === item.kind && listed.slug === item.slug
    )
  );
  return heading?.kind === "group" ? heading.name : undefined;
}

/** Content, then the type's group where it has one. */
function contentSteps(
  headings: readonly MenuHeading[] | undefined,
  item: MenuItem
): TrailStep[] {
  const group = contentGroupOf(headings, item);
  return group === undefined ? [CONTENT] : [CONTENT, { label: group }];
}

/**
 * The trail for `place`. `headings` is the Content menu's arranged answer;
 * `pluginRoot` the plugin entry that lists a collection, where one does.
 */
export function contentTrail(
  place: TrailPlace,
  headings: readonly MenuHeading[] | undefined,
  pluginRoot?: TrailRoot
): Trail {
  switch (place.kind) {
    case "list":
    case "entry": {
      // A plugin's entry is a step as it is: its name, and its page where it
      // opens one. It is left out where it repeats the list's own name.
      const start: readonly TrailStep[] =
        pluginRoot === undefined
          ? contentSteps(headings, {
              kind: "collection",
              slug: place.collection,
            })
          : trailStartSteps(pluginRoot, place.plural, CONTENT);
      return place.kind === "list"
        ? { steps: start, current: place.plural }
        : {
            steps: [...start, { label: place.plural, href: place.listHref }],
            current: place.title,
          };
    }
    case "single":
      return {
        steps: contentSteps(headings, { kind: "single", slug: place.single }),
        current: place.label,
      };
    case "view":
      return { steps: [CONTENT], current: place.name };
    case "settings": {
      const steps: TrailStep[] = [
        { label: "Settings", href: place.settingsHref },
        ...(place.parent ? [{ ...place.parent }] : []),
      ];
      // The settings root is named Settings itself, with no step before it.
      return place.current === undefined
        ? { steps: [], current: "Settings" }
        : { steps, current: place.current };
    }
  }
}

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
