"use client";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@nextlyhq/ui";
import React from "react";

import { Package, Settings } from "@admin/components/icons";
import {
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@admin/components/layout/sidebar";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { useBranding } from "@admin/context/providers/BrandingProvider";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import {
  type PluginSettingsLink,
  pluginSettingsLinks,
} from "@admin/lib/plugins/plugin-settings-permission";
import { cn } from "@admin/lib/utils";

/**
 * Props for the DynamicPluginNav component
 */
interface DynamicPluginNavProps {
  /** Function to check if a route is active */
  isActive: (href?: string) => boolean;
  /** The panel's search, which the plugin settings links obey. */
  search?: string;
}

/**
 * The Installed Plugins entry, drawn from admin-meta alone, for the readers
 * who may open the page it leads to.
 */
function PluginOverviewLink({
  isActive,
}: {
  isActive: (href?: string) => boolean;
}) {
  // The whole subtree, so a plugin's own pages — `/admin/plugins/<slug>` and
  // its settings — keep the overview selected. Nothing has to be subtracted
  // here: the directory lives outside this prefix, so it cannot be caught by
  // a descendant match and light both entries at once.
  const active = isActive(ROUTES.PLUGINS);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active}>
        <Link href={ROUTES.PLUGINS}>
          <Package
            className={cn("shrink-0", !active && "text-muted-foreground")}
          />
          <span>Installed Plugins</span>
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/**
 * Links straight to the settings pages this reader may open but cannot reach
 * through the overview (`pluginSettingsLinks`): a role a plugin keeps its
 * settings to, holding nothing else. Drawn like the overview link, from
 * admin-meta alone.
 */
function PluginSettingsLinks({
  links,
  isActive,
}: {
  links: readonly PluginSettingsLink[];
  isActive: (href?: string) => boolean;
}) {
  return (
    <>
      {links.map(link => {
        const active = isActive(link.href);
        return (
          <SidebarMenuItem key={link.slug}>
            <SidebarMenuButton asChild isActive={active} tooltip={link.label}>
              <Link href={link.href}>
                <Settings
                  className={cn("shrink-0", !active && "text-muted-foreground")}
                />
                <span>{link.label}</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        );
      })}
    </>
  );
}

/**
 * The Plugins panel's own links: the Installed Plugins overview, for readers
 * who may open it, and the plugin settings pages a reader may open but cannot
 * reach through it.
 *
 * Nothing a plugin contributes is listed here. A plugin's menu items and
 * collections are drawn in the place it puts them, and one put nowhere is
 * drawn in no panel; this panel is for managing plugins, not for going to
 * their pages.
 */
export function DynamicPluginNav({
  isActive,
  search = "",
}: DynamicPluginNavProps): React.JSX.Element | null {
  const { state } = useSidebar();
  const isCollapsed = state === "collapsed";
  const { capabilities, hasPermission } = useCurrentUserPermissions();
  const branding = useBranding();

  // The overview link is shown only to users who can open the page it points
  // at: /admin/plugins is guarded by the settings permissions, and linking
  // anyone else to it would offer a bounce.
  const canOpenOverview = capabilities.canManageSettings;
  // The settings pages a role of a plugin's own can open, which the overview
  // would otherwise be the only way to (and that role cannot open it), as the
  // panel's search finds them by name.
  const term = search.trim().toLowerCase();
  const settingsLinks = pluginSettingsLinks(branding?.plugins, {
    canManageSettings: capabilities.canManageSettings,
    hasPermission,
  }).filter(link => link.label.toLowerCase().includes(term));

  // Nothing to offer at all is the one case that renders nothing.
  if (!canOpenOverview && settingsLinks.length === 0) return null;

  // Collapsed mode: single icon with a dropdown listing the same links
  if (isCollapsed) {
    return (
      <CollapsedPluginDropdown
        isActive={isActive}
        isAnyActive={
          isActive(ROUTES.PLUGINS) ||
          settingsLinks.some(link => isActive(link.href))
        }
        canOpenOverview={canOpenOverview}
        settingsLinks={settingsLinks}
      />
    );
  }

  return (
    <>
      {canOpenOverview && <PluginOverviewLink isActive={isActive} />}
      <PluginSettingsLinks links={settingsLinks} isActive={isActive} />
    </>
  );
}

/**
 * Collapsed sidebar: Package icon with a hover dropdown listing the panel's
 * links.
 */
function CollapsedPluginDropdown({
  isActive,
  isAnyActive,
  canOpenOverview,
  settingsLinks,
}: {
  isActive: (href?: string) => boolean;
  isAnyActive: boolean;
  /** Whether this user can open `/admin/plugins`. */
  canOpenOverview: boolean;
  /** Settings pages reachable only straight, listed as the expanded panel lists them. */
  settingsLinks: readonly PluginSettingsLink[];
}) {
  const [isOpen, setIsOpen] = React.useState(false);
  const timeoutRef = React.useRef<NodeJS.Timeout | null>(null);

  const handleMouseEnter = () => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    setIsOpen(true);
  };

  const handleMouseLeave = () => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => {
      setIsOpen(false);
    }, 100);
  };

  return (
    <SidebarMenuItem
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <DropdownMenu open={isOpen} onOpenChange={setIsOpen} modal={false}>
        <DropdownMenuTrigger asChild>
          <SidebarMenuButton
            isActive={isAnyActive}
            className="transition-none group-data-[collapsible=icon]:p-2!"
          >
            <Package
              className={cn(
                "shrink-0",
                !isAnyActive && "text-muted-foreground"
              )}
            />
            <span className="sr-only">Plugins</span>
          </SidebarMenuButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="right"
          align="start"
          className="w-56 ml-2 admin-dropdown-content shadow-xl shadow-(color:--nx-shadow-color)/5 border-border"
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
        >
          <DropdownMenuLabel>Plugins</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {canOpenOverview && (
            <DropdownMenuItem asChild>
              <Link
                href={ROUTES.PLUGINS}
                data-active={isActive(ROUTES.PLUGINS) ? "true" : undefined}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-2 transition-none admin-dropdown-item",
                  isActive(ROUTES.PLUGINS) && "font-bold!"
                )}
              >
                <Package className="h-4 w-4" />
                <span>Installed Plugins</span>
              </Link>
            </DropdownMenuItem>
          )}
          {settingsLinks.map(link => {
            const active = isActive(link.href);
            return (
              <DropdownMenuItem key={link.slug} asChild>
                <Link
                  href={link.href}
                  data-active={active ? "true" : undefined}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 transition-none admin-dropdown-item",
                    active && "font-bold!"
                  )}
                >
                  <Settings className="h-4 w-4" />
                  <span>{link.label}</span>
                </Link>
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  );
}
