/**
 * A page's header and footer as the report judges them: the components the
 * per-part rule draws around the page, as a document placing each, so their
 * bindings to the entry are judged against the page's own entry, as the
 * published page draws them.
 *
 * @module bindings-report/layout-regions
 */
import { PAGE_PARTS } from "@nextlyhq/blocks-engine";

import { COMPONENTS_SLUG } from "../collections/components";
import { effectivePartsFor } from "../default-layout/effective-parts";
import type { DefaultLayoutSlugs } from "../default-layout/store";
import type { HostAddress } from "../host-rewrite/contract";
import { layoutAreasDocument } from "../layout-areas-document";
import { GONE, unlessGone } from "../unless-gone";

/** What reading a page's Layout needs. */
export interface LayoutRegionsDeps {
  /** The pages collection, as renamed: only its entries are drawn in a Layout. */
  readonly pages: string;
  readonly slugs: DefaultLayoutSlugs;
  /** The components collection, as renamed. */
  readonly components?: string;
}

/**
 * The header and footer a page is drawn with, as one document placing each,
 * or `undefined` for a document that is no page, or a page drawn with
 * neither. `id` names where they come from: the Layout, when every part
 * drawn comes from the same one, otherwise the first component drawn.
 */
export async function layoutRegionsOf(
  at: Pick<HostAddress, "kind" | "slug" | "id">,
  deps: LayoutRegionsDeps
): Promise<{ readonly id: string; readonly value: unknown } | undefined> {
  if (
    at.kind !== "collection" ||
    at.slug !== deps.pages ||
    at.id === undefined
  ) {
    return undefined;
  }
  const { getCachedNextly } = await import("@nextlyhq/plugin-sdk");
  const nextly = await getCachedNextly();
  // Held apart from `at`: the guard above narrows the id, the read's closure
  // would not see that.
  const { slug, id } = at;
  const page = await unlessGone(() =>
    nextly.findByID({
      collection: slug,
      id,
      depth: 0,
      status: "all",
      // The working draft where there is one: the blocks judged are the
      // draft's, so the Layout must be the one that draft chooses.
      draft: true,
      overrideAccess: true,
    })
  );
  // A page deleted since it was marked draws no Layout: it has nothing left
  // to judge. The read answered not found for it, and that failed every jobs
  // pass after the delete, so the report never settled.
  if (page === GONE) return undefined;
  const parts = await effectivePartsFor(page ?? {}, {
    nextly,
    slugs: {
      ...deps.slugs,
      components: deps.components ?? COMPONENTS_SLUG,
    },
  });
  const drawn = PAGE_PARTS.flatMap(part => {
    const answer = parts[part];
    return answer.kind === "component" ? [answer] : [];
  });
  if (drawn.length === 0) return undefined;
  const sets = new Set(drawn.map(answer => answer.set));
  const fromOneSet = sets.size === 1 ? [...sets][0] : undefined;
  // The parts as placements, by the one builder every header and footer
  // reader uses, so the report composes them as the render and the publish
  // check do.
  return {
    id: fromOneSet ?? drawn[0].id,
    value: layoutAreasDocument(drawn.map(answer => answer.id)),
  };
}
