import { useCallback, useState } from "react";

import { contentSectionToOpen } from "./lib/content-rail";
import { isSubSidebarOpen } from "./lib/has-sub-sidebar";
import type { MainMenuCategory } from "./sidebar-types";

/** What the phone's drawer shows in its one column. */
type DrawerShows = "list" | "panel";

/**
 * The section the sidebar selects when it mounts: Content's own part where
 * the phone's drawer was opened on Content (by a trail's "< Content"), decided
 * as the rail's Content entry decides it; else the route's section.
 */
export function initialSidebarSection(
  activeCategory: MainMenuCategory,
  drawer: { isMobile: boolean; opensOn: "content" | undefined },
  available: { collections: boolean; singles: boolean }
): MainMenuCategory {
  return drawer.isMobile && drawer.opensOn === "content"
    ? contentSectionToOpen(activeCategory, available)
    : activeCategory;
}

/**
 * The phone's drawer is one column: one entry's panel, or the list of entries
 * by name. A panel is shown where one was chosen and the panel itself is open
 * for it, by the panel's own rule (`isSubSidebarOpen`, asked for the drawer,
 * where a page's fold does not apply); otherwise the list, so the drawer
 * always draws one of the two and is never empty. Off a phone both columns
 * are drawn, the rail and its panel side by side.
 *
 * The drawer mounts each time it opens, so this starts afresh each time: on a
 * panel (Content's, or the page's own section's), and on the list where the
 * shown section has none.
 */
export function useDrawerColumn(inputs: {
  isMobile: boolean;
  shownMain: string;
  panelIds: readonly string[];
  isFolderTreeVisible: boolean;
  suppressed: ReadonlySet<string>;
}): {
  /** Whether the rail (on a phone, the list of entries by name) is drawn. */
  railDrawn: boolean;
  /** Whether the panel is drawn. */
  panelDrawn: boolean;
  /** On a phone, put the chosen entry's panel in the list's place. */
  showPanel: () => void;
  /** The panel's way back to the list, on a phone only. */
  backProps: { onBack?: () => void };
} {
  const { isMobile } = inputs;
  const [drawerShows, setDrawerShows] = useState<DrawerShows>("panel");
  const showPanel = useCallback(() => setDrawerShows("panel"), []);
  const backToList = useCallback(() => setDrawerShows("list"), []);
  const drawerPanelShown =
    isMobile &&
    drawerShows === "panel" &&
    isSubSidebarOpen(
      inputs.shownMain,
      inputs.panelIds,
      inputs.isFolderTreeVisible,
      inputs.suppressed,
      true
    );
  return {
    railDrawn: !drawerPanelShown,
    panelDrawn: !isMobile || drawerPanelShown,
    showPanel,
    backProps: isMobile ? { onBack: backToList } : {},
  };
}
