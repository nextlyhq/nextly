"use client";

/**
 * Where a Section's Padding choice was drawn, above its spacing sides:
 * Compact, Normal and Roomy are now the first steps of its Padding rows
 * (`spacing-box-fields.tsx`), so nothing is drawn here. Kept as the place
 * the Spacing section's settings search finds the Section's padding by, and
 * drawing nothing there.
 *
 * @module section-padding-fields
 */
import type * as React from "react";

import type { StyleFieldSurroundings } from "./style-field-surroundings";

/** Nothing: a Section's padding steps are in its Padding rows. */
export function SectionPaddingFields(_props: {
  surroundings: StyleFieldSurroundings;
}): React.JSX.Element | null {
  return null;
}
