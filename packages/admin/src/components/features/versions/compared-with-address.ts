/**
 * The "Compared with" choice of a past version, kept in the page's address
 * beside the history panel's own keys (`history-address.ts`).
 *
 * A module of its own because it reads the comparison's start
 * (`version-search-params`, which builds on `version-pairing` and the
 * versions API). `history-address.ts` is read by the shell every route
 * shares, so a hook kept there would ship that reader on every page; here it
 * loads only with the history panel that draws the choice.
 *
 * @module components/features/versions/compared-with-address
 */

import { useCallback, useEffect, useState } from "react";

import { useSearchParams } from "@admin/hooks/useSearchParams";
import { setSearchParams } from "@admin/lib/navigation";

import { COMPARE_PARAM } from "./history-address";
import { PREVIOUS_BASELINE } from "./version-pairing";
import { readFromParam, type ComparisonFrom } from "./version-search-params";

/** What the version on screen is compared with, as the address holds it. */
export interface ComparedWithAddress {
  /**
   * The baseline chosen: a baseline's name or a version's number;
   * `PREVIOUS_BASELINE`, the version before it, where the address names none.
   */
  compare: ComparisonFrom;
  setCompare: (next: ComparisonFrom) => void;
}

/**
 * The "Compared with" choice of a past version, kept in the address so a
 * reload or a copied link compares with the same baseline. Read as any
 * comparison's start is (`readFromParam`): the address is untrusted, and a
 * value that is neither a baseline's name nor a version's number is the
 * default. Written in place, as choosing a version is, so Back leaves the
 * history rather than walking through every baseline looked at.
 *
 * Held in local state as well, set the moment it is chosen, so the bar
 * answers the choice without waiting for the router.
 */
export function useComparedWithAddress(): ComparedWithAddress {
  const params = useSearchParams();
  const addressCompare =
    readFromParam(params[COMPARE_PARAM]) ?? PREVIOUS_BASELINE;
  const [compare, setCompareState] = useState<ComparisonFrom>(addressCompare);
  useEffect(() => setCompareState(addressCompare), [addressCompare]);
  const setCompare = useCallback((next: ComparisonFrom) => {
    setCompareState(next);
    setSearchParams(
      {
        // The default leaves the address as a version opened from the list.
        [COMPARE_PARAM]: next === PREVIOUS_BASELINE ? null : String(next),
      },
      { replace: true }
    );
  }, []);
  return { compare, setCompare };
}
