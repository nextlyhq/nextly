/**
 * Which of a site's values are widths, and how the Design panel lists them:
 * Content width first, as the width every page's content takes unless a block
 * says otherwise, then the widths the site adds beside it.
 *
 * One rule for the panel's groups and the inspector's lists, so neither calls
 * a value a width the other doesn't. Apart from `tokens-studio` so that file
 * stays within the size its folder allows.
 *
 * @module widths
 */
import type { SiteToken } from "@nextlyhq/blocks-engine";

/**
 * The identity of the built-in Content width, the site's default width. It is
 * its code name too until it is renamed, which leaves the identity alone.
 */
const CONTENT_WIDTH = "content.width";

/** What the code name of every width starts with. */
const WIDTH_PREFIX = "content.";

/** What a value is told a width, a spacing value or another length by. */
export type NamedValue = Pick<SiteToken, "name" | "kind" | "purpose">;

/**
 * Whether a value is Content width, the one every page's content takes: by
 * its identity, which is what the page's styles read. A renamed Content width
 * is still the default, and another value given its code name is not.
 */
export function isSiteDefaultWidth(value: {
  readonly identity: string;
}): boolean {
  return value.identity === CONTENT_WIDTH;
}

/**
 * Whether a value is one of the site's widths: a length that says it is for
 * width, or one that says nothing and is named as one, as Content width and
 * a site's own "content.wide" are. What a value says wins over its name.
 *
 * `suppliesWidths` in plugin-page-builder judges a new site's starting widths
 * the same way: `site-widths-parity.test.ts` there holds the two together.
 */
export function isWidth(value: NamedValue): boolean {
  if (value.kind !== "dimension") return false;
  return value.purpose === undefined
    ? value.name.startsWith(WIDTH_PREFIX)
    : value.purpose === "width";
}

/**
 * A list with Content width first, whatever order the site stores, and the
 * rest as they were. A list without it is unchanged.
 */
export function siteDefaultFirst<
  Entry extends { readonly row: { readonly identity: string } },
>(entries: readonly Entry[]): Entry[] {
  const first = (entry: Entry): boolean => isSiteDefaultWidth(entry.row);
  return [...entries.filter(first), ...entries.filter(e => !first(e))];
}
