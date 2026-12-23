import * as DismissableLayerPrimitive from "@radix-ui/react-dismissable-layer";

/**
 * A layer that closes on Escape or a press outside it, stacked with the kit's popovers, menus
 * and dialogs: Radix's own, from the one copy the kit and the app share. Radix keeps which layer
 * is on top in module scope, so a second copy would be a second stack, and Escape or an outside
 * press would reach the wrong layer. A floating toolbar that is not a popover (it never takes the
 * focus) uses this rather than importing Radix itself.
 *
 * @experimental
 */
const DismissableLayer: typeof DismissableLayerPrimitive.Root =
  DismissableLayerPrimitive.Root;

export { DismissableLayer };
