/**
 * One item of a Design ⋯ menu, drawn the same way in every one of them: an
 * icon before its words, Remove in the danger color, and an item that
 * cannot be used now grayed with the reason under it, rather than left out,
 * so the author learns why. The menus put a line between kinds of action
 * and Remove last.
 *
 * @module design-menu-item
 */
import { DropdownMenuItem } from "@nextlyhq/ui";
import type { LucideIcon } from "lucide-react";
import type * as React from "react";

/**
 * One item of a Design ⋯ menu: its icon, its words, and, while it cannot be
 * used, grayed with the reason it cannot. `danger` draws it in the danger
 * color, for Remove, which ends the menu.
 */
export function DesignMenuItem({
  icon: Icon,
  children,
  onSelect,
  reason,
  danger = false,
}: {
  icon: LucideIcon;
  children: React.ReactNode;
  onSelect?: () => void;
  /** Why the item cannot be used now: given, it is grayed and says so. */
  reason?: string | undefined;
  danger?: boolean;
}): React.JSX.Element {
  return (
    <DropdownMenuItem
      className="nx-vars__menu-item"
      data-danger={danger ? "" : undefined}
      disabled={reason !== undefined}
      {...(onSelect === undefined ? {} : { onSelect })}
    >
      <Icon aria-hidden="true" size={14} className="nx-vars__menu-icon" />
      <span className="nx-vars__menu-words">
        {children}
        {reason === undefined ? null : (
          // Said after the item's name, apart from it.
          <span className="nx-vars__menu-reason">
            <span className="nx-sr-only">. </span>
            {reason}
          </span>
        )}
      </span>
    </DropdownMenuItem>
  );
}
