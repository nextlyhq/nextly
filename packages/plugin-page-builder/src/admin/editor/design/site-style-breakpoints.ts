/**
 * The breakpoints writer: a new set of the site's breakpoints stored, refused
 * where emptying it would bring sizes back (`emptiedSetRefusal`, which the
 * route applies too).
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/design/site-style-breakpoints
 */
import type { BreakpointSet } from "@nextlyhq/blocks-engine";
import { useCallback } from "react";

import {
  emptiedSetRefusal,
  siteBreakpoints,
  type SiteStyleData,
} from "../../../site-style";
import {
  savedWith,
  type BreakpointsSaveAnswer,
} from "../../site-breakpoints-write";
import { useSaveSiteStyle } from "../../site-style-client";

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
 *
 * `from` is the set the author began from, which goes with the save: the site
 * then changes only what they changed, and refuses a change to a size someone
 * else changed meanwhile.
 */
export function useBreakpointWriter(
  configSiteStyle: SiteStyleData | undefined
): (
  next: BreakpointSet,
  from: BreakpointSet
) => Promise<BreakpointsSaveAnswer> {
  const { save: saveSiteStyle } = useSaveSiteStyle();

  return useCallback(
    async (
      next: BreakpointSet,
      from: BreakpointSet
    ): Promise<BreakpointsSaveAnswer> => {
      const refused = emptiedSetRefusal(next, configSiteStyle);
      if (refused !== undefined) return refused;
      const result = await saveSiteStyle("breakpoints", next, { base: from });
      // The list as stored, with what someone else added since: what Settings
      // shows until its own read brings it.
      if (result.saved) {
        return savedWith(
          result.stored as BreakpointSet | null | undefined,
          siteBreakpoints(configSiteStyle)
        );
      }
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
