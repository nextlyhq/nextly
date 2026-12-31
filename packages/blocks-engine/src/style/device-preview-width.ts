// The width a device is previewed at: a typical screen of its kind, inside
// the widths it styles.
//
// Here rather than in the editor, as `breakpoint-set.ts` is, because the
// editor is not the only asker: its canvas and the admin's page preview both
// offer a site's devices at a width, the preview on the server where the
// editor's client code cannot run, and the two must never show one device at
// two widths.

/**
 * The kind of screen a device is, from the widest width it styles: a phone up
 * to 640, a tablet up to 1024, a computer past that. Read off the width
 * rather than the name, which is whatever the site called it.
 *
 * @experimental
 */
export type DeviceKind = "phone" | "tablet" | "computer";

/** The widest a phone's screen size reaches; past it, a tablet. */
const PHONE_WIDEST = 640;
/** The widest a tablet's screen size reaches; past it, a computer. */
const TABLET_WIDEST = 1024;

/** @experimental */
export function deviceKind(bound: number): DeviceKind {
  if (bound <= PHONE_WIDEST) return "phone";
  if (bound <= TABLET_WIDEST) return "tablet";
  return "computer";
}

/**
 * A typical screen of each kind: a phone about 390px wide (an iPhone 14 or
 * 15), a tablet about 820px (an iPad Air or a 10th-generation iPad), and a
 * computer at 1280px, the narrowest window the editor supports.
 *
 * A sample, not a limit: where a site's layout switches is still its own
 * screen sizes.
 *
 * @experimental
 */
export const TYPICAL_PREVIEW_WIDTHS: Readonly<Record<DeviceKind, number>> =
  Object.freeze({ phone: 390, tablet: 820, computer: 1280 });

/**
 * The width a bounded device is previewed at: the typical width for its kind,
 * brought inside the widths it styles, from one past the next narrower bound
 * up to its own (the bounds are inclusive `max-width` queries).
 *
 * Inside, because the layout on screen has to be the layout of the device
 * being styled: a Tablet up to 768 shown at 820 would be showing Desktop. So
 * a site whose sizes don't hold the typical width gets the nearest width that
 * does: a Tablet up to 768 at 768, a phone size up to 360 at 360, and a
 * Tablet from 901 at 901.
 *
 * `bounds` is every viewport bound the site's sheet switches at, this one
 * included, in any order.
 *
 * @experimental
 */
export function typicalPreviewWidth(
  bound: number,
  bounds: readonly number[]
): number {
  const narrower = Math.max(0, ...bounds.filter(other => other < bound));
  return Math.min(
    bound,
    Math.max(narrower + 1, TYPICAL_PREVIEW_WIDTHS[deviceKind(bound)])
  );
}
