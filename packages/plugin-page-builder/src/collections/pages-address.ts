/**
 * Where the site serves its pages, as their public address: the host's
 * `pagePreviewPath`, or each page's slug at the site root where it names
 * none. The same address a page's claims hold (`pageClaims`) and the content
 * route serves, so the address every reader names (a canonical link, the
 * sitemap) is the one a visitor is answered at.
 *
 * The page builder serves pages at any `pagePreviewPath`, but a public
 * address is judged by a stricter rule (each placeholder a whole segment,
 * among others). A path that rule refuses is left undeclared rather than
 * failing the site's start: the pages are served as before, and no sitemap
 * or canonical link names them.
 *
 * @module collections/pages-address
 */
import { publicAddressProblem } from "@nextlyhq/plugin-sdk";

import { pagesCollection } from "./pages";

/** The pages' public address, or why the host's path can't be one. */
export type PagesAddress =
  | { readonly address: string }
  | { readonly refused: string; readonly template: string };

/** The pages' public address for a host whose `pagePreviewPath` is `path`. */
export function pagesAddress(path: string | undefined): PagesAddress {
  const template = path ?? "/{slug}";
  const problem = publicAddressProblem(
    template,
    "collection",
    pagesCollection().fields
  );
  return problem === null
    ? { address: template }
    : { refused: problem, template };
}

/**
 * What the start says once where the host's path can't be the pages'
 * public address, or null where it can.
 */
export function pagesAddressWarning(path: string | undefined): string | null {
  const answer = pagesAddress(path);
  if ("address" in answer) return null;
  return `Page Builder pages aren't in the sitemap and have no canonical link: their pagePreviewPath "${answer.template}" can't be a public address. ${answer.refused} Use a template like "/{slug}" to list them.`;
}
