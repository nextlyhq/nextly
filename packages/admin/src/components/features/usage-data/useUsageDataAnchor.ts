"use client";

/**
 * Where a link to `/admin/settings#usage-data` lands: the Usage data section,
 * scrolled into view, with focus on its switch, so a person sent there to
 * review it can act on it at once. While the switch cannot be changed (locked,
 * or read-only), focus goes to the section itself, which Tab would otherwise
 * pass over along with the disabled switch.
 *
 * Followed once the switch has drawn, on arrival and whenever the link is
 * followed again on the page already open.
 *
 * @module components/features/usage-data/useUsageDataAnchor
 */

import { useEffect, useRef, type RefObject } from "react";

/** The id the link names, and the section carries. */
export const USAGE_DATA_ANCHOR = "usage-data";

export function useUsageDataAnchor(
  ready: boolean
): RefObject<HTMLDivElement | null> {
  const anchor = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!ready) return;
    const land = () => {
      const section = anchor.current;
      if (!section || window.location.hash !== `#${USAGE_DATA_ANCHOR}`) return;
      section.scrollIntoView?.({ block: "center" });
      const control = section.querySelector<HTMLElement>(
        '[role="switch"]:not(:disabled)'
      );
      (control ?? section).focus({ preventScroll: true });
    };
    land();
    window.addEventListener("hashchange", land);
    return () => window.removeEventListener("hashchange", land);
  }, [ready]);
  return anchor;
}
