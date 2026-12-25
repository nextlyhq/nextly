/**
 * Which header and which footer a stored page is drawn with, read from the
 * site.
 *
 * The RULE is the engine's `resolvePageParts`, which every reader shares; this
 * only reads what the rule asks about: the page's own choice for each part,
 * the site's default for each part, and which of the components in question
 * are published now.
 *
 * It reads and never writes: a published route may call it per visitor
 * request.
 *
 * @module default-layout/effective-parts
 */
import {
  layoutRelationId,
  pagePartChoices,
  partComponentIds,
  resolvePageParts,
  sitePartDefaults,
  type PagePart,
  type PartResolution,
  type StoredPageParts,
} from "@nextlyhq/blocks-engine";

import { chunked, ID_BATCH_SIZE } from "../id-batches";

import { PAGE_PART_NONE_FIELDS } from "./part-fields";
import {
  readLayoutSettings,
  relationId,
  type DefaultLayoutDirectApi,
  type DefaultLayoutSlugs,
} from "./store";

/**
 * The RESOLVED slugs these reads use; a host may rename any of them.
 *
 * @experimental As {@link effectivePartsFor}.
 */
export interface PartsSlugs extends DefaultLayoutSlugs {
  readonly components: string;
  /**
   * The header & footer sets' collection, which is no longer read: the sets
   * were dropped. Still accepted, so a caller that passes it keeps compiling.
   *
   * @deprecated Ignored. Leave it out.
   */
  readonly layouts?: string;
}

/**
 * What the helper reads through.
 *
 * @experimental As {@link effectivePartsFor}.
 */
export interface EffectivePartsDeps {
  readonly nextly: Pick<DefaultLayoutDirectApi, "find" | "findSingle">;
  readonly slugs: PartsSlugs;
}

/**
 * A stored page as read: each part's component an id or a populated row.
 *
 * @experimental As {@link effectivePartsFor}.
 */
export type StoredPage = Readonly<Record<string, unknown>>;

/**
 * What a stored page says about each part, read off the row with the id
 * reader the page route uses, so a blank id means no choice to both.
 */
export function storedPagePartsOf(page: StoredPage): StoredPageParts {
  return {
    header: layoutRelationId(page.header),
    noHeader: page[PAGE_PART_NONE_FIELDS.header] === true,
    footer: layoutRelationId(page.footer),
    noFooter: page[PAGE_PART_NONE_FIELDS.footer] === true,
  };
}

/**
 * The header and the footer `page` is drawn with, by the shared rule, each
 * with its reason.
 *
 * Reads the settings, then which of the components named are published now,
 * in one read.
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

  const choices = pagePartChoices(stored, null);
  const defaults = sitePartDefaults(settings.parts, null);

  const published = await publishedComponentIds(
    nextly,
    slugs.components,
    partComponentIds(choices, defaults)
  );
  return resolvePageParts(choices, {
    defaults,
    isPublished: id => published.has(id),
  });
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
  // In batches: a collection query is clamped to its page size and returns a
  // subset silently, and a page-reach count can ask about more components
  // than one page holds; a published one left out would read as unpublished.
  for (const batch of chunked([...ids], ID_BATCH_SIZE)) {
    const rows = await nextly.find({
      collection,
      where: { id: { in: batch } },
      status: "published",
      limit: batch.length,
      depth: 0,
      select: { id: true },
      overrideAccess: true,
    });
    for (const row of rows.items) {
      const id = relationId(row);
      if (id !== null) published.add(id);
    }
  }
  return published;
}
