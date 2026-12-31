/**
 * Where a page and the site store their choice for each part, the header and
 * the footer, named once for every reader and writer.
 *
 * Kept apart from the collection and Single definitions, which import the
 * config surface, so a reader that only needs the names (the render helper,
 * the counts) does not load it.
 *
 * @module default-layout/part-fields
 */
import type { PagePart } from "@nextlyhq/blocks-engine";

/**
 * Where a page stores None for each part. The component a part names is
 * stored under the part's own name (`header`, `footer`).
 */
export const PAGE_PART_NONE_FIELDS: {
  readonly header: "noHeader";
  readonly footer: "noFooter";
} = {
  header: "noHeader",
  footer: "noFooter",
} as const satisfies Readonly<Record<PagePart, string>>;

/**
 * Where the settings Single stores the site's default for each part: the
 * component, and whether the site chose None.
 */
// Spelled out as well as checked against every part: the published types are
// generated file by file, so an exported value carries its own type.
export const SITE_PART_FIELDS: {
  readonly header: {
    readonly component: "defaultHeader";
    readonly none: "noDefaultHeader";
  };
  readonly footer: {
    readonly component: "defaultFooter";
    readonly none: "noDefaultFooter";
  };
} = {
  header: { component: "defaultHeader", none: "noDefaultHeader" },
  footer: { component: "defaultFooter", none: "noDefaultFooter" },
} as const satisfies Readonly<
  Record<PagePart, { readonly component: string; readonly none: string }>
>;
