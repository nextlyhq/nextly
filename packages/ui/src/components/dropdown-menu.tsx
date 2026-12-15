/**
 * DropdownMenu Component
 *
 * A composable dropdown menu component built on Radix UI primitives.
 * Provides context menus, action menus, and navigation menus with full keyboard support.
 *
 * **Design Specifications**:
 * - Border-radius: `rounded-lg` for the menu surface, `rounded-sm` for items
 * - Padding: 4px (p-1) - compact spacing for menu items
 * - Shadow: shadow-md - floating element elevation
 * - Z-index: z-50 - above most content, below modals
 * - Min-width: 8rem (128px) - prevents cramped menus
 * - Item padding: 8px horizontal, 6px vertical (px-2 py-1.5)
 * - Font-size: 14px (text-sm)
 * - Transition: Tailwind animate utilities (fade, zoom, slide)
 *
 * **Accessibility**:
 * - Full keyboard navigation (Arrow keys, Enter, Escape, Tab)
 * - ARIA roles and attributes (menu, menuitem, menuitemcheckbox, menuitemradio)
 * - Focus management (auto-focus first item, focus back to the trigger)
 * - Not modal by default: the page around an open menu stays in reach and
 *   in the accessibility tree; pass `modal` for a menu that must hold it
 * - Screen reader support (labels, descriptions, indicators)
 * - WCAG 2.2 Level AA compliant
 *
 * **Features**:
 * - Portal rendering via PortalProvider for proper z-index stacking
 * - Checkbox and Radio item variants
 * - Sub-menu support (nested menus)
 * - Keyboard shortcuts display
 * - Customizable positioning (side, align, sideOffset)
 * - Disabled state support
 * - Inset support (for items with icons)
 *
 * @example
 * ```tsx
 * // Basic usage
 * <DropdownMenu>
 *   <DropdownMenuTrigger asChild>
 *     <Button variant="outline">Open Menu</Button>
 *   </DropdownMenuTrigger>
 *   <DropdownMenuContent>
 *     <DropdownMenuItem>Profile</DropdownMenuItem>
 *     <DropdownMenuItem>Settings</DropdownMenuItem>
 *     <DropdownMenuSeparator />
 *     <DropdownMenuItem>Logout</DropdownMenuItem>
 *   </DropdownMenuContent>
 * </DropdownMenu>
 * ```
 *
 * @example
 * ```tsx
 * // With icons and shortcuts
 * <DropdownMenu>
 *   <DropdownMenuTrigger asChild>
 *     <Button variant="ghost" size="icon">
 *       <MoreHorizontal className="h-4 w-4" />
 *     </Button>
 *   </DropdownMenuTrigger>
 *   <DropdownMenuContent align="end">
 *     <DropdownMenuLabel>Actions</DropdownMenuLabel>
 *     <DropdownMenuItem>
 *       <Edit className="h-4 w-4" />
 *       Edit
 *       <DropdownMenuShortcut>⌘E</DropdownMenuShortcut>
 *     </DropdownMenuItem>
 *     <DropdownMenuItem>
 *       <Trash2 className="h-4 w-4" />
 *       Delete
 *       <DropdownMenuShortcut>⌘⌫</DropdownMenuShortcut>
 *     </DropdownMenuItem>
 *   </DropdownMenuContent>
 * </DropdownMenu>
 * ```
 *
 * @example
 * ```tsx
 * // With checkbox items
 * <DropdownMenu>
 *   <DropdownMenuTrigger asChild>
 *     <Button variant="outline">View Options</Button>
 *   </DropdownMenuTrigger>
 *   <DropdownMenuContent>
 *     <DropdownMenuLabel>Display</DropdownMenuLabel>
 *     <DropdownMenuSeparator />
 *     <DropdownMenuCheckboxItem checked={showPanel} onCheckedChange={setShowPanel}>
 *       Show Panel
 *     </DropdownMenuCheckboxItem>
 *     <DropdownMenuCheckboxItem checked={showToolbar} onCheckedChange={setShowToolbar}>
 *       Show Toolbar
 *     </DropdownMenuCheckboxItem>
 *   </DropdownMenuContent>
 * </DropdownMenu>
 * ```
 *
 * @see https://www.radix-ui.com/docs/primitives/components/dropdown-menu - Radix UI DropdownMenu
 */
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { Check, ChevronRight, Circle } from "lucide-react";
import * as React from "react";

import { MENU_ITEM_BASE, menuItemVariantClasses } from "../lib/menu-item";
import { cn } from "../lib/utils";
import { usePortalContainer } from "../providers/portal-provider";
import type { DropdownMenuItemProps } from "../types/dropdown-menu";

/**
 * Whether the menu around a content is modal, as {@link DropdownMenu} was
 * asked; `undefined` under a root that is not this module's, whose
 * modality is not known here.
 */
const MenuModalContext = React.createContext<boolean | undefined>(undefined);

/**
 * Give the focus back to the button that opened the menu, at once, and say
 * whether it went there.
 *
 * Escape closes a menu and returns the focus to its menu button (WAI-ARIA
 * APG, menu button pattern). Radix does that from a timer run after the
 * menu is gone, and until it runs nothing holds the focus: a key pressed in
 * that gap reaches the page's body, and an editor that reads "nothing
 * focused" as "on the page" acts on it there. Moving it while the Escape is
 * handled closes the gap.
 *
 * The menu is the one the Escape was pressed in, found as Radix finds it
 * (`data-radix-menu-content`), and only while the focus is still in it, so
 * focus a caller's own Escape handling moved elsewhere stays where it was
 * put. The trigger is the element the menu is labelled by AND that says it
 * controls the menu, the two ways Radix ties them together; where a caller
 * has relabelled the menu, or nothing matches, the focus is left to Radix.
 */
function returnFocusToTrigger(event: KeyboardEvent): boolean {
  const target = event.target;
  if (target === null || !("closest" in target)) return false;
  const menu = (target as Element).closest("[data-radix-menu-content]");
  if (menu === null) return false;
  const owner = menu.ownerDocument;
  if (!menu.contains(owner.activeElement)) return false;
  const triggerId = menu.getAttribute("aria-labelledby");
  const trigger = triggerId === null ? null : owner.getElementById(triggerId);
  if (trigger === null || menu.id === "") return false;
  if (trigger.getAttribute("aria-controls") !== menu.id) return false;
  trigger.focus();
  return owner.activeElement === trigger;
}

/**
 * The menu's root: Radix's, not modal unless a caller asks.
 *
 * A menu is a list of choices, not a dialog. A modal one marks everything
 * around it `aria-hidden` while those controls stay focusable, which hides
 * the page from a screen reader without taking it out of reach (axe:
 * `aria-hidden-focus`). Not modal, the menu still closes on Escape, on Tab
 * and on a press outside, and gives focus back to its trigger; the press
 * outside also reaches what it was on, and the page can scroll while the
 * menu is open. A menu that must hold the page still passes `modal`.
 *
 * @public
 */
const DropdownMenu: typeof DropdownMenuPrimitive.Root = ({
  modal = false,
  ...props
}) => (
  <MenuModalContext.Provider value={modal}>
    <DropdownMenuPrimitive.Root modal={modal} {...props} />
  </MenuModalContext.Provider>
);
DropdownMenu.displayName = "DropdownMenu";

/** @public */
const DropdownMenuTrigger: typeof DropdownMenuPrimitive.Trigger =
  DropdownMenuPrimitive.Trigger;

/** @experimental */
const DropdownMenuGroup: typeof DropdownMenuPrimitive.Group =
  DropdownMenuPrimitive.Group;

/** @experimental */
const DropdownMenuPortal: typeof DropdownMenuPrimitive.Portal =
  DropdownMenuPrimitive.Portal;

/** @experimental */
const DropdownMenuSub: typeof DropdownMenuPrimitive.Sub =
  DropdownMenuPrimitive.Sub;

/** @experimental */
const DropdownMenuRadioGroup: typeof DropdownMenuPrimitive.RadioGroup =
  DropdownMenuPrimitive.RadioGroup;

type DropdownMenuSubTriggerProps = React.ComponentPropsWithoutRef<
  typeof DropdownMenuPrimitive.SubTrigger
> & {
  inset?: boolean;
};

/** @experimental */
const DropdownMenuSubTrigger: React.ForwardRefExoticComponent<
  React.PropsWithoutRef<DropdownMenuSubTriggerProps> &
    React.RefAttributes<
      React.ElementRef<typeof DropdownMenuPrimitive.SubTrigger>
    >
> = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.SubTrigger>,
  DropdownMenuSubTriggerProps
>(({ className, inset, children, ...props }, ref) => (
  <DropdownMenuPrimitive.SubTrigger
    ref={ref}
    className={cn(
      "flex select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none data-[state=open]:bg-muted data-[state=open]:text-foreground [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
      MENU_ITEM_BASE,
      inset && "pl-8",
      className
    )}
    {...props}
  >
    {children}
    <ChevronRight className="ml-auto" />
  </DropdownMenuPrimitive.SubTrigger>
));
DropdownMenuSubTrigger.displayName =
  DropdownMenuPrimitive.SubTrigger.displayName;

type DropdownMenuSubContentProps = React.ComponentPropsWithoutRef<
  typeof DropdownMenuPrimitive.SubContent
>;

/** @experimental */
const DropdownMenuSubContent: React.ForwardRefExoticComponent<
  React.PropsWithoutRef<DropdownMenuSubContentProps> &
    React.RefAttributes<
      React.ElementRef<typeof DropdownMenuPrimitive.SubContent>
    >
> = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.SubContent>,
  DropdownMenuSubContentProps
>(({ className, ...props }, ref) => (
  <DropdownMenuPrimitive.SubContent
    ref={ref}
    className={cn(
      "z-50 min-w-[8rem] overflow-hidden rounded-lg  border border-border bg-popover p-1 text-popover-foreground shadow-lg data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 origin-[--radix-dropdown-menu-content-transform-origin]",
      className
    )}
    {...props}
  />
));
DropdownMenuSubContent.displayName =
  DropdownMenuPrimitive.SubContent.displayName;

type DropdownMenuContentProps = React.ComponentPropsWithoutRef<
  typeof DropdownMenuPrimitive.Content
>;
/** The events Radix hands a menu's "outside" handlers. */
type FocusOutsideEvent = Parameters<
  NonNullable<DropdownMenuContentProps["onFocusOutside"]>
>[0];
type PointerDownOutsideEvent = Parameters<
  NonNullable<DropdownMenuContentProps["onPointerDownOutside"]>
>[0];

/** @public */
const DropdownMenuContent: React.ForwardRefExoticComponent<
  React.PropsWithoutRef<DropdownMenuContentProps> &
    React.RefAttributes<React.ElementRef<typeof DropdownMenuPrimitive.Content>>
> = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Content>,
  DropdownMenuContentProps
>(
  (
    {
      className,
      sideOffset = 4,
      onEscapeKeyDown,
      onFocusOutside,
      onInteractOutside,
      onCloseAutoFocus,
      ...props
    },
    ref
  ) => {
    const portalContainer = usePortalContainer();
    const modal = React.useContext(MenuModalContext);
    // The focus goes back to the trigger as the Escape is handled, not from
    // Radix's timer after the menu is gone (`returnFocusToTrigger`). Not where
    // the caller keeps the Escape (the menu stays open), nor where it chooses
    // the focus on close itself (`onCloseAutoFocus`), nor in a modal menu,
    // whose focus trap would pull the focus back in until the menu is gone;
    // Radix's own return serves those as before.
    const ownsCloseFocus = onCloseAutoFocus !== undefined;
    // Set while the focus is handed back. The move out of the menu is the
    // Escape's own, not the author leaving it: the caller's "outside"
    // handlers do not hear it, and it is kept from closing the menu a second
    // time (a controlled menu would be told to close twice).
    const returning = React.useRef(false);
    // Set once the focus has been handed back, until the menu's close focus
    // is asked for: Radix's late return then stays put, so a focus the
    // author has moved on since (the next key) is not pulled back.
    const handedBack = React.useRef(false);
    const escape = React.useCallback(
      (event: KeyboardEvent) => {
        handedBack.current = false;
        onEscapeKeyDown?.(event);
        if (event.defaultPrevented || modal !== false || ownsCloseFocus) return;
        returning.current = true;
        try {
          handedBack.current = returnFocusToTrigger(event);
        } finally {
          returning.current = false;
        }
      },
      [onEscapeKeyDown, modal, ownsCloseFocus]
    );
    const focusOutside = React.useCallback(
      (event: FocusOutsideEvent) => {
        if (returning.current) event.preventDefault();
        else onFocusOutside?.(event);
      },
      [onFocusOutside]
    );
    const interactOutside = React.useCallback(
      (event: FocusOutsideEvent | PointerDownOutsideEvent) => {
        if (!returning.current) onInteractOutside?.(event);
      },
      [onInteractOutside]
    );
    const closeAutoFocus = React.useCallback((event: Event) => {
      if (handedBack.current) event.preventDefault();
      handedBack.current = false;
    }, []);

    return (
      <DropdownMenuPrimitive.Portal container={portalContainer}>
        <DropdownMenuPrimitive.Content
          ref={ref}
          onEscapeKeyDown={escape}
          onFocusOutside={focusOutside}
          onInteractOutside={interactOutside}
          onCloseAutoFocus={onCloseAutoFocus ?? closeAutoFocus}
          sideOffset={sideOffset}
          className={cn(
            "z-50 max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-[8rem] overflow-y-auto overflow-x-hidden rounded-lg  border border-border bg-popover p-1 text-popover-foreground shadow-md data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 origin-[--radix-dropdown-menu-content-transform-origin]",
            className
          )}
          {...props}
        />
      </DropdownMenuPrimitive.Portal>
    );
  }
);
DropdownMenuContent.displayName = DropdownMenuPrimitive.Content.displayName;

/** @public */
const DropdownMenuItem: React.ForwardRefExoticComponent<
  React.PropsWithoutRef<DropdownMenuItemProps> &
    React.RefAttributes<React.ElementRef<typeof DropdownMenuPrimitive.Item>>
> = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Item>,
  DropdownMenuItemProps
>(({ className, inset, variant, ...props }, ref) => (
  <DropdownMenuPrimitive.Item
    ref={ref}
    data-variant={variant}
    className={cn(
      "relative flex select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
      MENU_ITEM_BASE,
      menuItemVariantClasses(variant),
      inset && "pl-8",
      className
    )}
    {...props}
  />
));
DropdownMenuItem.displayName = DropdownMenuPrimitive.Item.displayName;

type DropdownMenuCheckboxItemProps = React.ComponentPropsWithoutRef<
  typeof DropdownMenuPrimitive.CheckboxItem
>;

/** @public */
const DropdownMenuCheckboxItem: React.ForwardRefExoticComponent<
  React.PropsWithoutRef<DropdownMenuCheckboxItemProps> &
    React.RefAttributes<
      React.ElementRef<typeof DropdownMenuPrimitive.CheckboxItem>
    >
> = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.CheckboxItem>,
  DropdownMenuCheckboxItemProps
>(({ className, children, checked, ...props }, ref) => (
  <DropdownMenuPrimitive.CheckboxItem
    ref={ref}
    className={cn(
      "relative flex select-none items-center rounded-sm py-1.5 pl-8 pr-2 text-sm outline-none",
      MENU_ITEM_BASE,
      className
    )}
    checked={checked}
    {...props}
  >
    <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center">
      <DropdownMenuPrimitive.ItemIndicator>
        <Check className="h-4 w-4" />
      </DropdownMenuPrimitive.ItemIndicator>
    </span>
    {children}
  </DropdownMenuPrimitive.CheckboxItem>
));
DropdownMenuCheckboxItem.displayName =
  DropdownMenuPrimitive.CheckboxItem.displayName;

type DropdownMenuRadioItemProps = React.ComponentPropsWithoutRef<
  typeof DropdownMenuPrimitive.RadioItem
>;

/** @experimental */
const DropdownMenuRadioItem: React.ForwardRefExoticComponent<
  React.PropsWithoutRef<DropdownMenuRadioItemProps> &
    React.RefAttributes<
      React.ElementRef<typeof DropdownMenuPrimitive.RadioItem>
    >
> = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.RadioItem>,
  DropdownMenuRadioItemProps
>(({ className, children, ...props }, ref) => (
  <DropdownMenuPrimitive.RadioItem
    ref={ref}
    className={cn(
      "relative flex select-none items-center rounded-sm py-1.5 pl-8 pr-2 text-sm outline-none",
      MENU_ITEM_BASE,
      className
    )}
    {...props}
  >
    <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center">
      <DropdownMenuPrimitive.ItemIndicator>
        <Circle className="h-2 w-2 fill-current" />
      </DropdownMenuPrimitive.ItemIndicator>
    </span>
    {children}
  </DropdownMenuPrimitive.RadioItem>
));
DropdownMenuRadioItem.displayName = DropdownMenuPrimitive.RadioItem.displayName;

type DropdownMenuLabelProps = React.ComponentPropsWithoutRef<
  typeof DropdownMenuPrimitive.Label
> & {
  inset?: boolean;
};

/** @experimental */
const DropdownMenuLabel: React.ForwardRefExoticComponent<
  React.PropsWithoutRef<DropdownMenuLabelProps> &
    React.RefAttributes<React.ElementRef<typeof DropdownMenuPrimitive.Label>>
> = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Label>,
  DropdownMenuLabelProps
>(({ className, inset, ...props }, ref) => (
  <DropdownMenuPrimitive.Label
    ref={ref}
    className={cn(
      "px-2 py-1.5 text-sm font-semibold",
      inset && "pl-8",
      className
    )}
    {...props}
  />
));
DropdownMenuLabel.displayName = DropdownMenuPrimitive.Label.displayName;

type DropdownMenuSeparatorProps = React.ComponentPropsWithoutRef<
  typeof DropdownMenuPrimitive.Separator
>;

/** @public */
const DropdownMenuSeparator: React.ForwardRefExoticComponent<
  React.PropsWithoutRef<DropdownMenuSeparatorProps> &
    React.RefAttributes<
      React.ElementRef<typeof DropdownMenuPrimitive.Separator>
    >
> = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Separator>,
  DropdownMenuSeparatorProps
>(({ className, ...props }, ref) => (
  <DropdownMenuPrimitive.Separator
    ref={ref}
    className={cn("-mx-1 my-1 h-px bg-primary/5", className)}
    {...props}
  />
));
DropdownMenuSeparator.displayName = DropdownMenuPrimitive.Separator.displayName;

type DropdownMenuShortcutProps = React.HTMLAttributes<HTMLSpanElement>;

/** @experimental */
const DropdownMenuShortcut: React.ForwardRefExoticComponent<
  React.PropsWithoutRef<DropdownMenuShortcutProps> &
    React.RefAttributes<HTMLSpanElement>
> = React.forwardRef<HTMLSpanElement, DropdownMenuShortcutProps>(
  ({ className, ...props }, ref) => {
    return (
      <span
        ref={ref}
        className={cn("ml-auto text-xs tracking-widest opacity-60", className)}
        {...props}
      />
    );
  }
);
DropdownMenuShortcut.displayName = "DropdownMenuShortcut";

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuGroup,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuRadioGroup,
};
