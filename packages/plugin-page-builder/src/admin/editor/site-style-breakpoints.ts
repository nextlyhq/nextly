/**
 * The breakpoints writer: a new set of the site's breakpoints stored, refused
 * where it would empty the set, since an empty one is never what the site
 * then draws with.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/site-style-breakpoints
 */
import type { BreakpointSet } from "@nextlyhq/blocks-engine";
import { authoredBreakpoints } from "@nextlyhq/builder/shell";
import { useCallback } from "react";

import { siteBreakpoints, type SiteStyleData } from "../../site-style";
import { useSaveSiteStyle } from "../site-style-client";

/**
 * Why a set emptied of every screen size is not saved, or `undefined` for a
 * set holding one.
 *
 * An empty set is not storable as an intention. `resolveSiteStyle` layers the
 * stored record over the host's config and decides "was anything stored" with
 * `hasBreakpoints`, so writing `{ viewport: [], container: [] }` succeeds,
 * reads back as NOTHING STORED, and the sizes the site falls back to return:
 * the config's where the host states some, else the built-in Tablet and
 * Mobile every site has when it states none. Either way the author removes
 * every row, is told it saved, and watches them reappear.
 *
 * Refusing says what happened and where the remaining sizes come from, which
 * is the one thing the author cannot see from this screen. Representing
 * "explicitly none" would take a stored-format change, and that is not a
 * decision this check should make silently.
 *
 * Refused only where storing it would bring sizes back: the host's config
 * states some, or states none at all, so the built-in ones apply. A config
 * stating a set with no authored size (only the built-in `{ id: "base" }`
 * row, or an empty set) is what an empty save returns the site to, so that
 * save goes through. Read from the config tier rather than from the merged
 * value, because the merged one cannot tell a stored set from a defaulted
 * one, and through the SAME base filter the manager uses.
 */
export function emptiedSetRefusal(
  next: BreakpointSet,
  configSiteStyle: SiteStyleData | undefined
): string | undefined {
  const emptied = next.viewport.length === 0 && next.container.length === 0;
  if (!emptied) return undefined;
  // What the site draws with once nothing is stored: the config's set, else
  // the built-in one.
  const after = authoredBreakpoints(siteBreakpoints(configSiteStyle));
  if (after.viewport.length === 0 && after.container.length === 0) {
    return undefined;
  }
  return configSiteStyle?.breakpoints === undefined
    ? "A site with no screen sizes uses the built-in Tablet and Mobile, so removing them all here would bring those back. Keep at least one, or change these instead."
    : "Your site's configuration defines these screen sizes, so removing them all here would restore them. Remove them from the config instead.";
}

/**
 * Writing the site's breakpoints, for the manager in the top bar.
 *
 * A hook rather than a callback inside the editor, because that component is
 * already the largest branch point on this surface and every decision folded
 * into it is one more path through the whole thing. What it needs from here is
 * one stable function.
 *
 * Section-scoped, so this sends the breakpoints and nothing else — the other
 * three fields of the record are owned by other studios and are not read here in
 * order to write this one.
 */
export function useBreakpointWriter(
  configSiteStyle: SiteStyleData | undefined
): (next: BreakpointSet) => Promise<string | undefined> {
  const { save: saveSiteStyle } = useSaveSiteStyle();

  return useCallback(
    async (next: BreakpointSet): Promise<string | undefined> => {
      const refused = emptiedSetRefusal(next, configSiteStyle);
      if (refused !== undefined) return refused;
      const result = await saveSiteStyle("breakpoints", next);
      if (result.saved) return undefined;
      const reasons = Object.values(result.issues);
      // `issues` can be empty on a refusal the transport could not describe.
      // Answering `undefined` there would report a save that did not happen,
      // which is the one outcome that must never be silent.
      return reasons.length > 0
        ? reasons.join(" ")
        : "These screen sizes could not be saved.";
    },
    [saveSiteStyle, configSiteStyle]
  );
}
