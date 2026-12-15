/**
 * What a page keeps for each part when it moves off a header & footer set, or
 * off the old "No header or footer" switch: the one rule both moves use.
 *
 * A page moves off its set in two ways. An author changes one of its Header or
 * Footer rows in the editor, and the other part keeps what it showed
 * (`admin/page-parts-view`); or the site's sets are carried over all at once
 * (`default-layout/carry-over`). Both must leave the page drawing exactly what
 * it drew, so both ask this:
 *
 * - a part the page chose on its own keeps that choice;
 * - the switch drew neither part, so a part not chosen becomes None;
 * - a part drawn from a published set that the site's default draws the same
 *   follows the site default, so the page keeps following the site
 *   afterwards; a part that differs names the set's component, or None where
 *   the set has no such part;
 * - a page naming a set that is not published, or no longer exists, already
 *   draws the site default for both parts, and keeps following it.
 *
 * Copying both of a set's parts onto every page would draw the same today and
 * then freeze each page's footer when the site's footer changes, which is the
 * problem choosing the parts separately removes.
 *
 * Pure: the caller reads the page, its set and the site.
 *
 * @module default-layout/carry-over-rule
 */
import {
  pagePartChoices,
  PAGE_PARTS,
  resolvePagePart,
  type PagePart,
  type PartChoice,
  type PartsSite,
  type SetParts,
  type StoredPageParts,
} from "@nextlyhq/blocks-engine";

/** What a page stores for its parts once it no longer names a set. */
export interface CarriedParts {
  readonly header: string | null;
  readonly noHeader: boolean;
  readonly footer: string | null;
  readonly noFooter: boolean;
}

/**
 * Whether a set's part and the site's default for that part draw the same.
 *
 * Only a site that chose None draws none on purpose: a default that is not
 * set, or not published, may draw one later, which the set's empty part would
 * not, so a set with no header does not count as following it.
 */
function sameAsDefault(
  part: PagePart,
  fromSet: PartChoice,
  site: PartsSite
): boolean {
  const def = resolvePagePart({ kind: "default" }, part, site);
  if (fromSet.kind === "none") {
    return def.kind === "none" && def.reason === "default-none";
  }
  return (
    fromSet.kind === "component" &&
    def.kind === "component" &&
    def.id === fromSet.id
  );
}

/**
 * What `part` of a page keeps once it moves off its set or its switch, by the
 * rule in the module docblock.
 *
 * `set` is what the page's set gives the parts it has not chosen, as the
 * engine reads it: `{ switchedOff: true }` for the switch, the set's regions
 * while it is published now, or `null` for no set (or one that is not
 * published, or gone). A component taken from a set is answered without the
 * set it came from: once moved, the page names the component itself.
 *
 * A set's component that was never published cannot be drawn (the page shows
 * that the component could not be loaded); the page names it all the same,
 * so it shows the site's default for that part until the component is
 * published, and then the component, as the author meant.
 */
export function keptPartChoice(
  part: PagePart,
  stored: StoredPageParts,
  set: SetParts | null,
  site: PartsSite
): PartChoice {
  const choice = pagePartChoices(stored, set)[part];
  if (choice.kind === "default") return choice;
  if (choice.kind === "none") {
    // The page's own None, or the switch: kept as None whatever the site's
    // default draws now or later.
    const own = part === "header" ? stored.noHeader : stored.noFooter;
    if (own === true || set?.switchedOff === true) return choice;
    return sameAsDefault(part, choice, site) ? { kind: "default" } : choice;
  }
  // A component the page names itself keeps its name; one taken from the
  // set follows the site default where the default draws the same.
  if (choice.set === undefined) return choice;
  if (sameAsDefault(part, choice, site)) return { kind: "default" };
  return { kind: "component", id: choice.id };
}

/**
 * What a page stores for both parts once it moves off its set or its switch,
 * by {@link keptPartChoice}.
 */
export function carriedPageParts(
  stored: StoredPageParts,
  set: SetParts | null,
  site: PartsSite
): CarriedParts {
  const kept = Object.fromEntries(
    PAGE_PARTS.map(part => [part, keptPartChoice(part, stored, set, site)])
  ) as Record<PagePart, PartChoice>;
  return {
    header: kept.header.kind === "component" ? kept.header.id : null,
    noHeader: kept.header.kind === "none",
    footer: kept.footer.kind === "component" ? kept.footer.id : null,
    noFooter: kept.footer.kind === "none",
  };
}
