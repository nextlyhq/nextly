"use client";

/**
 * The rail's Help item: a "?" button directly above the avatar, opening
 * Documentation, GitHub and Discord, and the plugins' items the person's menu
 * has no room for.
 *
 * The help links are the admin's one list, which the command palette reads
 * too, and a plugin's `header.hide` takes a link away from both. Help is left
 * out altogether when nothing is left in it.
 *
 * @module components/layout/sidebar/RailHelp
 */
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@nextlyhq/ui";
import { useId, type ComponentType, type JSX } from "react";

import {
  Discord,
  ExternalLink,
  Github,
  HelpCircle,
} from "@admin/components/icons";
import {
  visibleHelpLinks,
  type HelpLink,
} from "@admin/components/shared/command-palette/help-links";

import {
  splitPluginUserMenuItems,
  type HeaderButtonId,
  type PluginUserMenuEntry,
} from "../header/header-visibility";

import {
  PluginMenuActionDialog,
  PluginUserMenuItems,
  usePluginMenuAction,
} from "./plugin-user-menu";

/** Each help link's icon, by its id. */
const HELP_LINK_ICONS: Record<
  HelpLink["id"],
  ComponentType<{ className?: string; "aria-hidden"?: "true" }>
> = {
  docs: HelpCircle,
  github: Github,
  discord: Discord,
};

export function RailHelp({
  hidden,
  pluginItems,
  side = "right",
  align = "end",
}: {
  /** The built-in links plugins hide (`header.hide` / `hideDefaults`). */
  hidden: ReadonlySet<HeaderButtonId>;
  /**
   * Every item plugins put in the person's menu, in order. Help draws those
   * past the menu's two.
   */
  pluginItems: readonly PluginUserMenuEntry[];
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
}): JSX.Element | null {
  // Held here, outside the menu, so what an item opened outlives the menu
  // closing on the choice.
  const pluginAction = usePluginMenuAction();
  const newTabNote = useId();
  const links = visibleHelpLinks(hidden);
  const { help: movedItems } = splitPluginUserMenuItems(pluginItems);
  if (links.length === 0 && movedItems.length === 0) return null;
  return (
    <>
      {/* Not modal, as the person's menu is not: the page behind stays
          announced, and Escape gives focus back to the button. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="Help"
            title="Help"
            className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover-subtle-row focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <HelpCircle className="h-5 w-5" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className="w-56 p-2 mb-2 ml-2 rounded-lg shadow-xl shadow-(color:--nx-shadow-color)/5 admin-dropdown-content border border-border bg-popover"
          side={side}
          align={align}
        >
          {/* What every link here is described by: they leave the admin. */}
          <span id={newTabNote} hidden>
            Opens in a new tab
          </span>
          {links.map(({ id, label, href }) => {
            const Icon = HELP_LINK_ICONS[id];
            return (
              <DropdownMenuItem
                key={id}
                asChild
                className="cursor-pointer text-sm"
              >
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-describedby={newTabNote}
                >
                  <Icon className="mr-2 h-4 w-4" aria-hidden="true" />
                  {label}
                  <ExternalLink
                    className="ml-auto h-3.5 w-3.5 text-muted-foreground"
                    aria-hidden="true"
                  />
                </a>
              </DropdownMenuItem>
            );
          })}
          {movedItems.length > 0 && (
            <>
              {links.length > 0 && <DropdownMenuSeparator className="my-1" />}
              <PluginUserMenuItems
                items={movedItems}
                onAction={item => {
                  void pluginAction.run(item);
                }}
              />
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <PluginMenuActionDialog
        opened={pluginAction.opened}
        close={pluginAction.close}
      />
    </>
  );
}
