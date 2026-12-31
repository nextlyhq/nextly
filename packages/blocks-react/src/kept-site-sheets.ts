/**
 * The site sheets a page renderer has compiled, kept by what each was compiled from, so a page
 * drawn again from the same inputs is not compiled again.
 *
 * @module kept-site-sheets
 */
import {
  compileSiteSheet,
  type SiteSheetArtifact,
  type SiteSheetInput,
  type StyleCompileContext,
} from "@nextlyhq/blocks-engine";

import { UNIDENTIFIED_FETCH_POLICY } from "./styles";

/** What a site sheet was compiled from, beyond what every draw shares. */
export interface SiteSheetKey {
  /** The site's own input, as the host handed it. */
  readonly siteInput: SiteSheetInput | undefined;
  /** The route's compile context, as the host handed it. */
  readonly styleContext: StyleCompileContext | undefined;
  /**
   * The fetch policy the sheet is judged by. A predicate derived from the
   * host's patterns is a new function per draw, so it is kept by the label
   * that names those patterns; a caller's own predicate rides on one of the
   * two inputs above, kept by their identity.
   */
  readonly fetchPolicyId: string | undefined;
  /** The parts of the types drawn, as text, or none for the token tier. */
  readonly parts: string | undefined;
  /** Whether the font faces are linked, and so left out of the sheet. */
  readonly fontsLinked: boolean;
}

interface KeptSiteSheet extends SiteSheetKey {
  readonly sheet: SiteSheetArtifact;
}

/**
 * The site sheets compiled, kept by what each was compiled from, so a page
 * drawn again from the same inputs is not compiled again. The editor draws its
 * page, and the header and footer around it, again for a selection, a hover or
 * an insert, and none of those changes the site's styles; compiling the sheet
 * on each of them was the costliest part of a header's draw.
 *
 * Kept under the site's input (or the route's compile context, where the host
 * gives no site input) and weakly, so a sheet goes when what it was compiled
 * from does. The compile context is compared field by field: a surface
 * drawing a page and its regions rebuilds each part's scoped context with
 * the same values whenever its other inputs are handed again. The inputs are read as values: a host hands a new object for a
 * new style, as the page builder does, rather than changing one in place. A
 * sheet is CSS text, the same for every request with the same inputs, so
 * keeping it shares nothing between visitors.
 */
const KEPT_SITE_SHEETS = new WeakMap<object, KeptSiteSheet[]>();

/** How many sheets one input keeps: a page and its regions, each scoped. */
const KEPT_PER_INPUT = 4;

/** The sheet compiled from `key`, compiling it only the first time. */
export function keptSiteSheet(
  key: SiteSheetKey,
  compile: () => SiteSheetArtifact
): SiteSheetArtifact {
  const owner = key.siteInput ?? key.styleContext;
  // A caller's own predicate with no stated id may answer differently next
  // time, and nothing here can tell: such a sheet is never reused, as a
  // stored one under that label is never trusted (`effectiveCompile`).
  if (owner === undefined || key.fetchPolicyId === UNIDENTIFIED_FETCH_POLICY)
    return compile();
  const kept = KEPT_SITE_SHEETS.get(owner) ?? [];
  const found = kept.find(
    entry =>
      entry.siteInput === key.siteInput &&
      sameFields(entry.styleContext, key.styleContext) &&
      entry.fetchPolicyId === key.fetchPolicyId &&
      entry.parts === key.parts &&
      entry.fontsLinked === key.fontsLinked
  );
  if (found !== undefined) return found.sheet;
  const sheet = compile();
  // Newest first, the oldest dropped past the bound.
  KEPT_SITE_SHEETS.set(
    owner,
    [{ ...key, sheet }, ...kept].slice(0, KEPT_PER_INPUT)
  );
  return sheet;
}

/** Whether two compile contexts hold the same values under the same keys. */
function sameFields(
  before: StyleCompileContext | undefined,
  after: StyleCompileContext | undefined
): boolean {
  if (before === after) return true;
  if (before === undefined || after === undefined) return false;
  const keys = Object.keys(before) as (keyof StyleCompileContext)[];
  return (
    keys.length === Object.keys(after).length &&
    keys.every(key => Object.hasOwn(after, key) && before[key] === after[key])
  );
}

/**
 * The full site sheet for `input` and the parts of the types drawn, kept by
 * the parts' text. Parts that cannot be written as text (a cycle, a bigint)
 * are compiled afresh rather than kept.
 */
export function keptPageSiteSheet(
  key: Omit<SiteSheetKey, "parts">,
  input: SiteSheetInput,
  parts: Parameters<typeof compileSiteSheet>[1]
): SiteSheetArtifact {
  let text: string;
  try {
    text = JSON.stringify(parts);
  } catch {
    return compileSiteSheet(input, parts);
  }
  return keptSiteSheet({ ...key, parts: text }, () =>
    compileSiteSheet(input, parts)
  );
}
