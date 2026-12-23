import {
  Avatar,
  AvatarFallback,
  AvatarImage,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@nextlyhq/ui";
import type { JSX } from "react";

import { LogOut, User as UserIcon } from "@admin/components/icons";
import { ThemeChoice } from "@admin/components/shared/theme-toggle";
import { ROUTES } from "@admin/constants/routes";
import { adminMediaSrc } from "@admin/lib/media-utils";
import { navigateTo } from "@admin/lib/navigation";

import {
  splitPluginUserMenuItems,
  type PluginUserMenuEntry,
} from "../header/header-visibility";

import {
  PluginMenuActionDialog,
  PluginUserMenuItems,
  usePluginMenuAction,
} from "./plugin-user-menu";

interface UserProfileDropdownProps {
  user: {
    id?: string;
    name?: string;
    email?: string;
    avatar?: string;
    /** The names of the person's roles, shown beside their email. */
    roleNames?: readonly string[];
  } | null;
  onLogout: () => void;
  className?: string;
  /**
   * Every item plugins put in this menu (`header.place: "menu"`), in order.
   * The menu draws the first two; the rest are the rail's Help menu's.
   */
  pluginItems?: readonly PluginUserMenuEntry[];
  /** Where the menu opens from its trigger: to the right of the rail. */
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
}

/** A row the person acts on: an icon and its words, muted until highlighted. */
const ROW_CLASS =
  "group flex w-full cursor-pointer items-center gap-3 rounded-sm px-3 py-2 text-sm font-medium transition-colors hover-subtle-row text-muted-foreground";

/**
 * Who is signed in: their name, then their email and role. Plain text, not a
 * link or a menu item, since there is nowhere it leads that Account settings
 * does not.
 */
function Identity({
  user,
}: {
  user: UserProfileDropdownProps["user"];
}): JSX.Element {
  const role = user?.roleNames?.join(", ");
  const details = [user?.email, role].filter(Boolean);
  return (
    <div
      className="mb-1 border-b border-border px-3 py-2.5"
      data-testid="user-menu-identity"
    >
      <p className="truncate text-sm font-semibold leading-tight text-foreground">
        {user?.name || "Super Admin"}
      </p>
      {/* Drawn only with something to say: no placeholder address. A long
          address is cut short first, so the role stays read; a long role is
          cut short too, at most the line's greater part, so neither leaves
          the menu. The whole line is the title, read on hover. */}
      {details.length > 0 && (
        <p
          className="mt-0.5 flex min-w-0 text-xs leading-tight text-muted-foreground"
          title={details.join(" · ")}
        >
          {user?.email && (
            <span className="min-w-0 truncate">{user.email}</span>
          )}
          {user?.email && role && (
            <span className="shrink-0 whitespace-pre"> · </span>
          )}
          {role && (
            <span className="min-w-0 max-w-[60%] shrink-0 truncate">
              {role}
            </span>
          )}
        </p>
      )}
    </div>
  );
}

/**
 * The person's menu, opened from their avatar at the rail's foot: who they
 * are, Account settings, the theme as one row, up to two plugins' items, and
 * Sign out. The interface language is set on Account settings, and the help
 * links sit in the rail's Help item beside this one, so the menu stays short.
 */
export function UserProfileDropdown({
  user,
  onLogout,
  className,
  pluginItems = [],
  side = "bottom",
  align = "end",
}: UserProfileDropdownProps): JSX.Element {
  // Held here, outside the menu, so what an item opened outlives the menu
  // closing on the choice.
  const pluginAction = usePluginMenuAction();
  const { menu: menuPluginItems } = splitPluginUserMenuItems(pluginItems);
  return (
    <div className={className}>
      {/* Not modal. A modal menu sets `aria-hidden` on the whole page behind
          it while the page's links and buttons stay focusable, so assistive
          technology is told they are gone while they can still be reached.
          Without it the menu still takes focus on opening, moves by arrow
          keys and refuses Tab, and Escape closes it and returns focus to the
          avatar; a click outside closes it and leaves focus where it landed.
          The page simply stays as it was: scrollable, and announced. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="flex items-center justify-center h-11 w-11 rounded-md transition-all duration-200 cursor-pointer relative focus-visible:ring-2 focus-visible:ring-primary focus:outline-none hover-subtle-row group"
            aria-label="User profile menu"
          >
            <Avatar className="h-11 w-11 bg-primary/5  border border-border group-hover:border-border transition-colors">
              <AvatarImage
                src={adminMediaSrc(user?.avatar)}
                alt={user?.name || "User"}
              />
              <AvatarFallback className="bg-transparent text-sidebar-foreground text-xs font-bold">
                {user?.name?.charAt(0)?.toUpperCase() || "U"}
              </AvatarFallback>
            </Avatar>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className="w-64 p-2 mb-2 ml-2 rounded-lg shadow-xl shadow-(color:--nx-shadow-color)/5 admin-dropdown-content border border-border bg-popover"
          side={side}
          align={align}
          forceMount
        >
          <Identity user={user} />
          <DropdownMenuItem
            // The signed-in person's own page, which every one of them may
            // open: the users edit page needs a permission many lack.
            onClick={() => navigateTo(ROUTES.ACCOUNT)}
            className={ROW_CLASS}
          >
            <UserIcon className="h-4 w-4 transition-colors" />
            <span>Account settings</span>
          </DropdownMenuItem>
          <ThemeChoice />
          {menuPluginItems.length > 0 && (
            <>
              <DropdownMenuSeparator className="my-1" />
              <PluginUserMenuItems
                items={menuPluginItems}
                onAction={item => {
                  void pluginAction.run(item);
                }}
              />
            </>
          )}
          <DropdownMenuSeparator className="my-1" />
          <DropdownMenuItem onClick={onLogout} className={ROW_CLASS}>
            <LogOut className="h-4 w-4 transition-colors" />
            <span>Sign out</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <PluginMenuActionDialog
        opened={pluginAction.opened}
        close={pluginAction.close}
      />
    </div>
  );
}
