/**
 * "HELD", in the admin's one red: the word beside the environment's name in
 * the mark, its top-bar label and its tag, while the site is held. Red means
 * held and nothing else, and the word always says it.
 *
 * @module components/features/environments/HeldTag
 */

import type React from "react";

/** The red "HELD" tag. */
export function HeldTag(): React.JSX.Element {
  return (
    <span
      data-testid="held-tag"
      className="inline-flex h-4 flex-none items-center rounded-[3px] bg-held-solid px-[5px] text-[10px] font-bold tracking-[0.08em] text-held-foreground"
    >
      HELD
    </span>
  );
}
