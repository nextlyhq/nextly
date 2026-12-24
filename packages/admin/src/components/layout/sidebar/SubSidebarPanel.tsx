"use client";

/**
 * The secondary panel: the detail menu beside the icon rail.
 *
 * Its own component because it owns one question — whether the panel is showing
 * at all — and that question has three inputs: the rail's selection, whether
 * the selection is a category that HAS a panel, and whether a mounted surface
 * has asked for the panel to go. Answering it inside the sidebar meant a
 * 500-line component grew another branch every time one of those changed.
 *
 * The suppression is read here rather than passed in, because this is the
 * component the answer is about: an immersive editor asking for `subSidebar`
 * wants the width back, and the layout above only drops the whole sidebar
 * COLUMN when the primary rail is surrendered too.
 *
 * On the wide layout the panel's track is held at the open panel's width on
 * every surface, panel or not, so the main column keeps one left edge as the
 * reader moves between the dashboard and a collection.
 */

import type { JSX, ReactNode } from "react";

import { ChevronLeft } from "@admin/components/icons";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { cn } from "@admin/lib/utils";

import { useSuppressedChrome } from "../ChromeSuppression";

import { isContentSection } from "./lib/content-rail";
import {
  isPanelReleased,
  isSubSidebarCategory,
  isSubSidebarOpen,
} from "./lib/has-sub-sidebar";
import {
  subSidebarBorderClass,
  subSidebarHoldsWidth,
} from "./lib/sub-sidebar-classes";
import { PanelGhostBody } from "./RailColumn";
import { SubSidebarContent } from "./SubSidebarContent";

/** The panel's own title, which is the selection's name unless it has one. */
function panelTitle(selectedMain: string, standaloneLabel: string): string {
  if (selectedMain.startsWith("standalone-")) return standaloneLabel;
  if (selectedMain === "media") return "Media Library";
  if (selectedMain === "builders") return "Builders";
  // Both content sections show in the one Content panel.
  if (isContentSection(selectedMain)) return "Content";
  return selectedMain;
}

const TITLE_CLASS =
  "font-bold text-base tracking-tight capitalize text-foreground motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150";

/**
 * The panel's title. The Content panel's goes where a click on Content opens,
 * at `contentHref`, Content's own address unless given; the others name it.
 */
function PanelTitle({
  selectedMain,
  standaloneLabel,
  contentHref = ROUTES.CONTENT,
}: {
  selectedMain: string;
  standaloneLabel: string;
  contentHref?: string;
}): JSX.Element {
  const title = panelTitle(selectedMain, standaloneLabel);
  if (!isContentSection(selectedMain)) {
    return <span className={TITLE_CLASS}>{title}</span>;
  }
  return (
    <Link
      href={contentHref}
      className={cn(
        TITLE_CLASS,
        "rounded-sm outline-none hover:underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring"
      )}
    >
      {title}
    </Link>
  );
}

/**
 * Whether the selected section owns a panel, from the selection, which
 * follows the route: the track is held from the first paint on a page whose
 * section has a panel, and absent on one whose section has none. A content
 * section the reader can open nothing in has none either, once the answers
 * say so: the page saying there is no content they can open then starts at
 * the rail's edge, with no empty column.
 */
function sectionOwnsPanel(
  selectedMain: string,
  isFolderTreeVisible: boolean,
  content: React.ComponentProps<typeof SubSidebarContent> | undefined,
  // Unsaid means answered: only the panel told otherwise holds its track.
  contentAnswered: boolean | undefined
): boolean {
  if (!isSubSidebarCategory(selectedMain, isFolderTreeVisible)) return false;
  if (content === undefined || contentAnswered === false) return true;
  if (!isContentSection(selectedMain)) return true;
  return content.hasCollectionsSection || content.hasSinglesSection;
}

/** The panel track's classes, from its layout. */
function trackClass(
  layout: Parameters<typeof subSidebarHoldsWidth>[0]
): string {
  return cn(
    "flex flex-col bg-background overflow-hidden shrink-0",
    // The width is one decision (`subSidebarHoldsWidth`): on the wide
    // layout the track has it on a page whose section owns a panel, from
    // the first paint, and none on a page without one; on the narrow
    // layout the panel overlays inside the drawer and has width only while
    // open.
    subSidebarHoldsWidth(layout) ? "w-64" : "w-0",
    subSidebarBorderClass(layout),
    layout.isMobile && "relative",
    layout.isMobile &&
      !layout.hasSubSidebar &&
      "opacity-0 -translate-x-full pointer-events-none"
  );
}

/**
 * The panel's title band: its way back to the list (in the phone's drawer)
 * and its title, both only while the panel is open. The band itself stays
 * while the track is empty, so the rule under it continues the header's own
 * across the shell.
 */
function PanelTitleBand({
  open,
  onBack,
  selectedMain,
  standaloneLabel,
  contentTitleHref,
}: {
  open: boolean;
  onBack: (() => void) | undefined;
  selectedMain: string;
  standaloneLabel: string;
  contentTitleHref: string | undefined;
}): JSX.Element {
  return (
    <div className="h-(--admin-bar-height) shrink-0 px-6 flex items-center border-b border-border">
      {open && onBack !== undefined ? (
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to the menu"
          className="-ml-2 mr-2 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover-unified cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : null}
      {open ? (
        <PanelTitle
          selectedMain={selectedMain}
          standaloneLabel={standaloneLabel}
          contentHref={contentTitleHref}
        />
      ) : null}
    </div>
  );
}

export function SubSidebarPanel({
  isMobile,
  selectedMain,
  visibleMenuItemIds,
  isFolderTreeVisible,
  standaloneLabel,
  content,
  outlineBody,
  contentAnswered,
  contentTitleHref,
  onBack,
}: {
  isMobile: boolean;
  selectedMain: string;
  visibleMenuItemIds: readonly string[];
  isFolderTreeVisible: boolean;
  standaloneLabel: string;
  /**
   * Everything `SubSidebarContent` needs, passed through unread. Absent for
   * the panel's outline, drawn before the session is confirmed: then the panel
   * opens for the route's section alone and holds neutral rows where its
   * links will be.
   */
  content?: React.ComponentProps<typeof SubSidebarContent>;
  /**
   * What the panel's outline holds in place of its neutral rows: the panel
   * drawn from what this device remembered, where it remembered one.
   */
  outlineBody?: ReactNode;
  /**
   * Whether the server's answer about the reader's content is in hand. An
   * answer kept on screen for another language grants nothing, which would
   * read as a reader with no content: the track holds until it is.
   */
  contentAnswered?: boolean;
  /**
   * Where the Content panel's title leads: Content, or, on a Single's page,
   * Content naming that Single as the one being left (`contentLeaving`), since
   * Content may otherwise open that same Single and the title would go nowhere.
   */
  contentTitleHref?: string;
  /**
   * Back to the list of entries: the phone's drawer is one column, and shows
   * a panel in the list's place.
   */
  onBack?: () => void;
}): JSX.Element {
  const suppressed = useSuppressedChrome();
  const hasSubSidebar = isSubSidebarOpen(
    selectedMain,
    // The outline knows no entries yet, so the route's section stands for
    // the one entry it will open.
    content === undefined ? [selectedMain] : visibleMenuItemIds,
    isFolderTreeVisible,
    suppressed,
    // In the phone's drawer a page's fold does not apply.
    isMobile
  );
  const layout = {
    isMobile,
    hasSubSidebar,
    sectionHasPanel: sectionOwnsPanel(
      selectedMain,
      isFolderTreeVisible,
      content,
      contentAnswered
    ),
    released: isPanelReleased(suppressed, isMobile),
  };

  return (
    <aside
      data-testid="sub-sidebar"
      // The held track on the wide layout is empty while the selection owns no
      // panel, and an empty landmark is noise to assistive technology.
      aria-hidden={hasSubSidebar ? undefined : true}
      className={trackClass(layout)}
    >
      {/*
        The title band stays while the track is empty, so the rule under it
        continues the header's own across the shell instead of stopping at the
        track's edge. What arrives in the track fades in, under motion-safe, so
        it reads as the panel opening in place rather than appearing.
      */}
      <PanelTitleBand
        open={hasSubSidebar}
        onBack={onBack}
        selectedMain={selectedMain}
        standaloneLabel={standaloneLabel}
        contentTitleHref={contentTitleHref}
      />

      {/*
        Not rendered while closed, rather than hidden. Zero width, zero opacity
        and `pointer-events-none` remove a subtree from SIGHT and from the
        mouse, and leave every link in the tab order — so a keyboard user tabs
        through an invisible menu and is navigated out of the editor by a link
        they cannot see. `inert` would express this directly, but it is a
        boolean prop only from React 19 and this package supports 18 as well.
      */}
      {hasSubSidebar ? (
        <div className="flex-1 overflow-y-auto motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150">
          {content === undefined ? (
            (outlineBody ?? <PanelGhostBody />)
          ) : (
            <SubSidebarContent {...content} />
          )}
        </div>
      ) : null}
    </aside>
  );
}
