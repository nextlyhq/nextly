/**
 * Which header and which footer a stored page is drawn with, read from the
 * site.
 *
 * The RULE is the engine's `resolvePageParts`, which every reader shares; this
 * only reads what the rule asks about: the page's own choice for each part,
 * the site's default for each part, the header & footer set the page or the
 * site still names (a part nobody has chosen on its own keeps drawing what
 * the set draws), and which of the components in question are published now.
 *
 * It reads and never writes, as `effectiveLayoutFor` does: a published route
 * may call it per visitor request.
 *
 * @module default-layout/effective-parts
 */
import {
  PAGE_PARTS,
  pagePartChoices,
  regionsOf,
  resolvePageParts,
  sitePartDefaults,
  type LayoutRegion,
  type PagePart,
  type PartChoice,
  type PartDefault,
  type PartResolution,
  type SetParts,
  type StoredPageParts,
  type StoredSiteParts,
} from "@nextlyhq/blocks-engine";

import { PAGE_PART_NONE_FIELDS } from "./part-fields";
import {
  readLayoutSettings,
  relationId,
  type DefaultLayoutDirectApi,
  type DefaultLayoutSlugs,
} from "./store";

/** The RESOLVED slugs these reads use; a host may rename any of them. */
export interface PartsSlugs extends DefaultLayoutSlugs {
  readonly components: string;
}

/** What the helper reads through. */
export interface EffectivePartsDeps {
  readonly nextly: Pick<DefaultLayoutDirectApi, "find" | "findSingle">;
  readonly slugs: PartsSlugs;
}

/**
 * A stored page as read: each part's component an id or a populated row, and
 * the set it may still name.
 */
export type StoredPage = Readonly<Record<string, unknown>>;

/** What a stored page says about each part, read off the row. */
export function storedPagePartsOf(page: StoredPage): StoredPageParts {
  return {
    header: relationId(page.header),
    noHeader: page[PAGE_PART_NONE_FIELDS.header] === true,
    footer: relationId(page.footer),
    noFooter: page[PAGE_PART_NONE_FIELDS.footer] === true,
  };
}

/** Whether the page chose `part` itself: None, or a component it names. */
function pageChose(parts: StoredPageParts, part: PagePart): boolean {
  return part === "header"
    ? parts.noHeader === true || parts.header != null
    : parts.noFooter === true || parts.footer != null;
}

/**
 * Whether `part` is None for this page whatever the site says: the page's
 * own None, or the old switch that leaves out both parts.
 */
function pageChoseNone(
  parts: StoredPageParts,
  part: PagePart,
  switchedOff: boolean
): boolean {
  return (
    switchedOff ||
    (part === "header" ? parts.noHeader === true : parts.noFooter === true)
  );
}

/** Whether the site chose its default for `part` itself. */
function siteChose(parts: StoredSiteParts, part: PagePart): boolean {
  return part === "header"
    ? parts.noDefaultHeader === true || parts.defaultHeader != null
    : parts.noDefaultFooter === true || parts.defaultFooter != null;
}

/**
 * The header and the footer `page` is drawn with, by the shared rule, each
 * with its reason.
 *
 * Reads, in order and only as far as the answer needs: the settings; the sets
 * still in use, in one read, only for a part nobody has chosen on its own
 * (the page's set while its switch is off, the site's default set); then
 * which of the components named are published now, in one read.
 *
 * @experimental May still change before headers and footers are marked
 * stable.
 */
export async function effectivePartsFor(
  page: StoredPage,
  deps: EffectivePartsDeps
): Promise<Record<PagePart, PartResolution>> {
  const { nextly, slugs } = deps;
  const stored = storedPagePartsOf(page);
  const settings = await readLayoutSettings(nextly, slugs);

  const pageSetId = relationId(page.layout);
  const switchedOff = page.noHeaderFooter === true;
  const wanted = new Set<string>();
  if (
    !switchedOff &&
    pageSetId !== null &&
    PAGE_PARTS.some(part => !pageChose(stored, part))
  ) {
    wanted.add(pageSetId);
  }
  // The site's default set only answers a part the page may leave to the
  // site and the site did not choose on its own.
  if (
    settings.defaultLayout !== null &&
    PAGE_PARTS.some(
      part =>
        !pageChoseNone(stored, part, switchedOff) &&
        !siteChose(settings.parts, part)
    )
  ) {
    wanted.add(settings.defaultLayout);
  }
  const sets = await publishedSetRegions(nextly, slugs.layouts, [...wanted]);

  // A page whose set is not published follows the site, as it did when the
  // rule answered per set.
  const set: SetParts | null = switchedOff
    ? { switchedOff: true }
    : pageSetId !== null && sets.has(pageSetId)
      ? { set: { id: pageSetId, regions: sets.get(pageSetId) ?? [] } }
      : null;
  const choices = pagePartChoices(stored, set);
  const defaults = sitePartDefaults(
    settings.parts,
    settings.defaultLayout !== null && sets.has(settings.defaultLayout)
      ? {
          id: settings.defaultLayout,
          regions: sets.get(settings.defaultLayout) ?? [],
        }
      : null
  );

  const published = await publishedComponentIds(
    nextly,
    slugs.components,
    componentIdsOf(choices, defaults)
  );
  return resolvePageParts(choices, {
    defaults,
    isPublished: id => published.has(id),
  });
}

/**
 * Every component id the rule may ask about: those a page or the site names
 * on its own. A part drawn from a published set is drawn as the set draws it,
 * so it is never asked about.
 */
export function componentIdsOf(
  choices: Readonly<Record<PagePart, PartChoice>>,
  defaults: Readonly<Record<PagePart, PartDefault>>
): string[] {
  const ids: string[] = [];
  for (const part of PAGE_PARTS) {
    for (const named of [choices[part], defaults[part]]) {
      if (named?.kind === "component" && named.set === undefined) {
        ids.push(named.id);
      }
    }
  }
  return [...new Set(ids)].sort();
}

/** The regions of each of `ids` that names a set published now. */
async function publishedSetRegions(
  nextly: Pick<DefaultLayoutDirectApi, "find">,
  collection: string,
  ids: readonly string[]
): Promise<ReadonlyMap<string, readonly LayoutRegion[]>> {
  const found = new Map<string, readonly LayoutRegion[]>();
  if (ids.length === 0) return found;
  const rows = await nextly.find({
    collection,
    where: { id: { in: [...ids].sort() } },
    status: "published",
    limit: ids.length,
    depth: 0,
    select: { id: true, areas: true },
    overrideAccess: true,
  });
  for (const row of rows.items) {
    const id = relationId(row);
    if (id !== null && ids.includes(id)) found.set(id, regionsOf(row));
  }
  return found;
}

/**
 * Which of `ids` name a component whose main row is published now: the
 * published row is what a visitor's page draws.
 */
export async function publishedComponentIds(
  nextly: Pick<DefaultLayoutDirectApi, "find">,
  collection: string,
  ids: readonly string[]
): Promise<ReadonlySet<string>> {
  const published = new Set<string>();
  if (ids.length === 0) return published;
  const rows = await nextly.find({
    collection,
    where: { id: { in: [...ids] } },
    status: "published",
    limit: ids.length,
    depth: 0,
    select: { id: true },
    overrideAccess: true,
  });
  for (const row of rows.items) {
    const id = relationId(row);
    if (id !== null) published.add(id);
  }
  return published;
}
