import type { JSX } from "react";

import { EnvironmentBarMark } from "@admin/components/features/environments/EnvironmentMark";
import { Menu, PanelLeftClose, PanelLeftOpen } from "@admin/components/icons";
import { PluginSlot } from "@admin/components/shared/plugin-slot";
import { useBranding } from "@admin/context/providers/BrandingProvider";
import { cn } from "@admin/lib/utils";

import { useSuppressedChrome } from "../ChromeSuppression";
import { usePanelFold } from "../PanelFold";
import { RailAccount } from "../sidebar/RailAccount";

import {
  BAR_ROOM_ATTRIBUTE,
  END_PLACE_ROOM,
  START_PLACE_FOLDED_ROOM,
} from "./bar-fold";
import { pluginHeaderItems } from "./header-visibility";
import { HeaderTrail, useMenuOpener, type MenuOpener } from "./HeaderTrail";
import { STAND_IN_PLACE, TopBarPlaceTarget } from "./TopBarPlaces";

interface DashboardHeaderProps {
  className?: string;
  /**
   * Opens the navigation drawer, below the width where the rail shows: on
   * the panel of the page's own section, or, from a trail's Content, on the
   * Content panel (`"content"`).
   */
  onOpenMenu?: MenuOpener;
}

/**
 * The admin's one top bar: the page's own place, and nothing global but the
 * environment's "Live" label at its left on production.
 *
 * Its left part says where the page is: the trail an open document registered,
 * or the breadcrumb the page drew into the bar's `start` place. Its right part,
 * the `end` place, holds the page's own actions. On a page that started its
 * panel folded, the toggle that brings the panel back comes first, and below
 * the width where the rail shows, the menu button that opens it in a drawer
 * comes before that. The reader's Inbox and account menu are at the foot of the
 * icon rail, so the bar's width belongs to the page, save for one thing: a
 * plugin's own header item (`header.slot`) stays at the bar's far right, on
 * every page, where plugins have always put it, unless the plugin chose the
 * rail's foot or the person's menu instead. Some draw a button there, and
 * some draw nothing and register what a page needs, so it is mounted for as
 * long as the bar is.
 *
 * A surface that takes the rail away but keeps the bar (translation mode)
 * would take the Inbox and the account menu with it, so while the rail is
 * suppressed they are drawn at the bar's right end instead.
 *
 * Its height is `--admin-bar-height`, which whatever measures against the bar
 * reads too.
 */
export function DashboardHeader({
  className,
  onOpenMenu,
}: DashboardHeaderProps): JSX.Element {
  const pluginItems = pluginHeaderItems(useBranding()?.plugins);
  const railSuppressed = useSuppressedChrome().has("primaryRail");
  // What opens the menu drawer, offered to the page's trail: a trail with no
  // step that has a page of its own makes it the way back on a narrow bar.
  useMenuOpener(onOpenMenu);
  return (
    <header
      className={cn(
        "h-(--admin-bar-height) shrink-0 border-b border-border bg-background/80 backdrop-blur-md sticky top-0 z-40 w-full",
        "flex items-center gap-3 px-6 max-lg:px-3",
        // A container, so the trail answers to the bar's own width: a sidebar
        // narrows it as much as a small window does.
        "@container/topbar",
        className
      )}
    >
      {onOpenMenu && (
        <button
          type="button"
          // Called with nothing, not the click: the drawer then opens on the
          // page's own section.
          onClick={() => onOpenMenu()}
          aria-label="Open the navigation menu"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary lg:hidden"
        >
          <Menu className="h-5 w-5" aria-hidden="true" />
        </button>
      )}
      {/* On production, the calm "Live" label at the bar's left, before the
          page's own place: the environment, on every page with a bar. */}
      <EnvironmentBarMark />
      {/* The room the trail and the page's right part share: the bar less
          a plugin's header items beside them, which keep their own width.
          A document's controls fold by this room's width (`bar-fold`), so
          they fold rather than run past the bar's right edge. */}
      <div
        {...{ [BAR_ROOM_ATTRIBUTE]: "" }}
        className="@container/barroom flex min-w-0 flex-1 items-center gap-3"
      >
        {/* The page's place keeps its own width, at most half the bar, and
            gives way first; the right part takes the rest, so an open
            document's status sits right after the trail and its actions at the
            bar's right end. */}
        <div
          className={cn(
            "flex min-w-0 max-w-1/2 items-center gap-4",
            START_PLACE_FOLDED_ROOM
          )}
        >
          <PanelFoldToggle />
          <HeaderTrail />
          <TopBarPlaceTarget
            name="start"
            className="flex min-w-0 items-center empty:hidden"
          />
        </div>
        <TopBarPlaceTarget
          name="end"
          // The `toolbar` container: an open document's controls size themselves
          // against the room this part actually has, after the trail, as they did
          // against a bar of their own. Its width comes from the bar, not from
          // its content, so it can be one.
          // Holding only a page's stand-in (an editor's outline) it has no box,
          // so the box first appears with the page and its trail together, and
          // the trail never pushes it (`STAND_IN_PLACE`).
          // From a bar wide enough for every control, the part keeps their
          // 32rem and the trail gives way (`bar-fold`).
          className={cn(
            "@container/toolbar flex min-w-0 flex-1 items-center justify-end gap-2 empty:hidden",
            END_PLACE_ROOM,
            STAND_IN_PLACE
          )}
        />
      </div>
      {pluginItems.length > 0 && (
        <div
          className="ml-auto flex shrink-0 items-center gap-1"
          data-testid="plugin-header-items"
        >
          {pluginItems.map(item => (
            <PluginSlot key={item.name} path={item.slot} />
          ))}
        </div>
      )}
      {railSuppressed && <RailAccount placement="bar" />}
    </header>
  );
}

/**
 * The panel toggle, at the bar's left end, on a page that started its panel
 * folded. Nothing on any other page: there the panel follows the rail.
 */
function PanelFoldToggle(): JSX.Element | null {
  const { declared, open, toggle } = usePanelFold();
  if (!declared) return null;
  const Icon = open ? PanelLeftClose : PanelLeftOpen;
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={open}
      aria-label={open ? "Hide the panel" : "Show the panel"}
      title={open ? "Hide the panel" : "Show the panel"}
      className="-ml-2 flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      <Icon className="h-5 w-5" aria-hidden="true" />
    </button>
  );
}
