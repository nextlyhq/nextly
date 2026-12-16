import { Slot } from "@radix-ui/react-slot";
import { cva } from "class-variance-authority";
import * as React from "react";
import {
  forwardRef,
  type ForwardRefExoticComponent,
  type PropsWithoutRef,
  type RefAttributes,
} from "react";

import { cn } from "../lib/utils";
import type { VariantsFn } from "../lib/variants";
import type { ButtonProps } from "../types/button";

/** The arms `buttonVariants` is built from. Its type is read from them: {@link VariantsFn}. */
export const BUTTON_VARIANT_MAP = {
  variant: {
    // Hover paints the named `primary-hover` shade rather than fading the
    // button with an opacity: a faded button shows the surface through its
    // fill and its label alike, which drew the two together (a light brand
    // fill with a black label read 3.96:1 hovered on a dark page). The shade
    // is set where the label is chosen, so the label keeps 4.5:1 hovered.
    default:
      "bg-primary text-primary-foreground border border-transparent hover:bg-primary-hover",
    primary:
      "bg-primary text-primary-foreground border border-transparent hover:bg-primary-hover",
    // Solid fill uses the emphasis token so on-color text stays AA in dark
    // mode (the base token is the readable text color, too light here).
    // Hover darkens to a deeper shade rather than opacity-90, which would
    // composite the fill toward the page and drop the label under 4.5:1.
    // One step, not two: the label is white in light mode and black in
    // dark, so mixing the fill toward black moves it away from the label in
    // one mode and into it in the other. `-600` clears both (5.92:1 light,
    // 5.67:1 dark); `-700` reads at 3.70:1 against the dark label.
    destructive:
      "bg-destructive-solid text-destructive-foreground border border-transparent hover:bg-destructive-hover",
    // border-border is the decorative separator token, and it is the right
    // one here: a button is identified by its label and fill, so its edge
    // carries no meaning on its own, unlike border-input, which is the
    // token for controls identified by their boundary (that token is now
    // below 1.4.11's 3:1 in light mode; see contrast/accepted.ts). It is
    // still used in preference to a faint primary alpha, which reads as a
    // tint of the brand colour rather than as an edge.
    outline: "border border-border text-foreground hover-unified bg-background",
    secondary:
      "bg-background border border-border text-foreground hover:bg-primary/5",
    ghost: "text-foreground border border-transparent hover-unified",
    // The words in the text colour, underlined at rest: the primary token is
    // a fill a brand may set to any colour, and small text drawn in it can
    // fall under AA's 4.5:1 (an indigo brand reads 4.22:1 on a dark popover,
    // 3.80:1 on a dark warning alert). The underline says "link" without the
    // brand's colour; hover thickens it.
    link: "text-foreground border border-transparent underline underline-offset-4 hover:decoration-2",
  },
  size: {
    default: "h-[var(--nx-control-height)] px-6 py-2",
    sm: "h-[var(--nx-control-height-md)] px-4 text-sm",
    md: "h-[var(--nx-control-height)] px-6 text-sm",
    lg: "h-[var(--nx-control-height-lg)] px-8 text-base",
    icon: "h-[var(--nx-control-height)] w-[var(--nx-control-height)] p-0",
    "icon-sm":
      "h-[var(--nx-control-height-md)] w-[var(--nx-control-height-md)] p-0",
    "icon-lg":
      "h-[var(--nx-control-height-lg)] w-[var(--nx-control-height-lg)] p-0",
  },
};

// The keyboard focus ring: a 2px outline of the ring token, set 2px out from
// the button. An outline's offset is a real gap, not a painted one, so the
// surface the button sits on (a card, the page, a dialog) shows through it in
// either mode, and the ring is judged against that surface, where the ring
// token holds its contrast, whatever the variant's fill. A 1px ring flush on
// the fill could not be seen at all on the fill that matches the ring token
// (the black primary in light mode, the white one in dark).
//
// Inside a parent that clips (a segmented control's `overflow-hidden` row),
// an outline outside the button would be cut away, and the next option would
// paint over its inner edge. There the outline moves inside the button's edge,
// with an inset stripe of the page's background just within it: on a light
// fill the ring shows; on a fill matching the ring (a selected primary option)
// the stripe does. The stripe reads `--nx-background`, the token both the
// Tailwind v4 theme and the v3 preset define; `--color-background` is the v4
// theme's alias only, and unset under the preset would drop the stripe.
const BUTTON_FOCUS_RING =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [.overflow-hidden>&]:focus-visible:outline-offset-[-2px] [.overflow-hidden>&]:focus-visible:shadow-[inset_0_0_0_4px_var(--nx-background)]";

/**
 * Button Component - Design System Specification
 *
 * Interactive button element for user actions. Supports multiple variants,
 * sizes, and the asChild pattern for composition.
 *
 * Variants:
 * - default/primary: Primary action button (blue background, white text)
 * - secondary: Secondary action button (gray background)
 * - destructive: Destructive action button (red background)
 * - outline: Outlined button (transparent background, border)
 * - ghost: Minimal button (transparent, no border)
 * - link: Link-style button (text colour, underlined at rest)
 *
 * Note: 'primary' is a semantic alias for 'default' variant for better code readability
 * @experimental
 */
const buttonVariants: VariantsFn<typeof BUTTON_VARIANT_MAP> = cva(
  `inline-flex items-center justify-center whitespace-nowrap rounded-md text-sm font-medium cursor-pointer transition-all duration-150 ${BUTTON_FOCUS_RING} disabled:pointer-events-none disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.98] [&_svg]:text-current`,
  {
    variants: BUTTON_VARIANT_MAP,
    defaultVariants: {
      variant: "default",
      size: "md",
    },
  }
);

/** @public */
const Button: ForwardRefExoticComponent<
  PropsWithoutRef<ButtonProps> & RefAttributes<HTMLButtonElement>
> = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant = "default",
      size = "md",
      asChild = false,
      children,
      ...props
    },
    ref
  ) => {
    const Comp = asChild ? Slot : "button";

    // Automatically apply gap-2 if there are multiple children (e.g., icon + text)
    const hasMultipleChildren = React.Children.count(children) > 1;

    return (
      <Comp
        data-slot={`button.${variant}`}
        className={cn(
          buttonVariants({ variant, size, className }),
          hasMultipleChildren && "gap-1.5"
        )}
        ref={ref}
        {...props}
      >
        {children}
      </Comp>
    );
  }
);
Button.displayName = "Button";

export { Button, buttonVariants };
