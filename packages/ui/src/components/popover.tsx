import * as PopoverPrimitive from "@radix-ui/react-popover";
import * as React from "react";

import { useEscapeFocus } from "../lib/escape-focus";
import { cn } from "../lib/utils";
import { usePortalContainer } from "../providers/portal-provider";

/** @experimental */
const Popover: typeof PopoverPrimitive.Root = PopoverPrimitive.Root;

/** @experimental */
const PopoverTrigger: typeof PopoverPrimitive.Trigger =
  PopoverPrimitive.Trigger;

/** @experimental */
const PopoverAnchor: typeof PopoverPrimitive.Anchor = PopoverPrimitive.Anchor;

type PopoverContentProps = React.ComponentPropsWithoutRef<
  typeof PopoverPrimitive.Content
>;

/** @experimental */
const PopoverContent: React.ForwardRefExoticComponent<
  React.PropsWithoutRef<PopoverContentProps> &
    React.RefAttributes<React.ElementRef<typeof PopoverPrimitive.Content>>
> = React.forwardRef<
  React.ElementRef<typeof PopoverPrimitive.Content>,
  PopoverContentProps
>(({ className, align = "center", sideOffset = 4, ...props }, ref) => {
  const portalContainer = usePortalContainer();
  // Escape gives the focus back at once, to the caller's close focus or the
  // trigger, not from Radix's timer after the popover is gone
  // (`lib/escape-focus`).
  const escapeFocus = useEscapeFocus(props, ref);

  return (
    <PopoverPrimitive.Portal container={portalContainer}>
      <PopoverPrimitive.Content
        ref={escapeFocus.ref}
        align={align}
        sideOffset={sideOffset}
        data-slot="popover-content"
        className={cn(
          "z-[100] w-72 rounded-lg  border border-border bg-popover p-4 text-popover-foreground shadow-md outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 origin-[--radix-popover-content-transform-origin]",
          className
        )}
        {...escapeFocus.props}
      />
    </PopoverPrimitive.Portal>
  );
});
PopoverContent.displayName = PopoverPrimitive.Content.displayName;

export { Popover, PopoverTrigger, PopoverContent, PopoverAnchor };
