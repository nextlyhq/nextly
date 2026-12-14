/**
 * How a dropdown or context menu item is drawn, shared by both menus so the
 * two cannot drift apart.
 */

import type { DropdownMenuItemProps } from "../types/dropdown-menu";

/**
 * A menu item's look: an ordinary action, or one that deletes or discards.
 * Read from the public item props, so the union is declared once.
 */
export type MenuItemVariant = NonNullable<DropdownMenuItemProps["variant"]>;

/**
 * Shared treatment for every interactive menu item.
 *
 * Radix sets `data-highlighted` for pointer hover *and* keyboard navigation, so
 * driving the highlight off that one state keeps mouse and keyboard in sync.
 * `bg-muted` is a real surface token: it reads clearly against the popover
 * without the full-contrast flip a solid `bg-primary` produces.
 */
export const MENU_ITEM_BASE =
  "cursor-pointer transition-colors data-[highlighted]:bg-muted data-[highlighted]:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50";

/**
 * The destructive arm, drawn after {@link MENU_ITEM_BASE} so `cn` drops the
 * base's highlight colours. The red stays when the item is highlighted, on the
 * faint danger surface rather than muted, so the warning is still there at the
 * moment the item is chosen. A `className` of `text-destructive` alone loses
 * to the base's `data-[highlighted]:text-foreground` and turns the item black.
 */
const MENU_ITEM_DESTRUCTIVE =
  "text-destructive data-[highlighted]:bg-danger-surface data-[highlighted]:text-destructive";

/** The classes a menu item of `variant` adds to its base. */
export function menuItemVariantClasses(
  variant: MenuItemVariant | undefined
): string | undefined {
  return variant === "destructive" ? MENU_ITEM_DESTRUCTIVE : undefined;
}
