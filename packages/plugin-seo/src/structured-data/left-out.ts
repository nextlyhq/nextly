/**
 * Says in the server's log that a content type's pages are served without the
 * structured data chosen for them, and why. Never an id, a name or an
 * address, so the log tells nothing about an entry a visitor may not read.
 *
 * @module structured-data/left-out
 */
import type { PageMetadataInput, PluginContext } from "@nextlyhq/plugin-sdk";

import { typeOf } from "../resolver/page-levels";

import { DETAIL_LABELS, STRUCTURED_DATA_TYPES } from "./catalog";
import type { PageStructuredData, StructuredDataProblem } from "./graph";

/** Why a detail is missing, by where it is fixed. */
const REASONS: Readonly<
  Record<StructuredDataProblem["fix"], (detail: string) => string>
> = {
  content: detail => `a page has no ${detail}`,
  mapping: detail => `no field holds the ${detail}`,
  route: detail => `the route reads only the id of the ${detail}`,
  field: detail => `visitors can't read the page's field holding the ${detail}`,
  access: detail =>
    `visitors can't read the entry the ${detail} links to (not published in the page's language, not public, or gone)`,
  retry: detail =>
    `the entry the ${detail} links to could not be read, which is tried again`,
  settings: detail => `the ${detail} is not set`,
  save: detail => `the ${detail} is set only once the page is saved`,
};

const labelOf = (detail: StructuredDataProblem["detail"]): string => {
  if (detail === "title") return "title";
  return detail === "siteAddress" ? "site's address" : DETAIL_LABELS[detail];
};

/** What this process has said, so each is said once rather than per page. */
const said = new Set<string>();

/** Warn of each detail that kept out a type the page or its type chose. */
export function warnOfLeftOut(
  ctx: Pick<PluginContext, "logger">,
  built: Pick<PageStructuredData, "chosen" | "problems">,
  input: PageMetadataInput
): void {
  if (built.chosen === "automatic") return;
  const { key } = typeOf(input);
  for (const { type, detail, fix } of built.problems) {
    // The problem check reads a page with what it links to, so it lists none
    // for a route that read only an id.
    const where = fix === "route" ? "" : " SEO › Problems lists the pages.";
    const message = `[seo] Pages of "${key}" are served without their ${STRUCTURED_DATA_TYPES[type].label} structured data: ${REASONS[fix](labelOf(detail))}.${where}`;
    if (said.has(message)) continue;
    said.add(message);
    ctx.logger.warn(message);
  }
}
