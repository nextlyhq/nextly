"use client";

import {
  Button,
  Sheet,
  SheetContent,
  SheetTitle,
  SheetDescription,
} from "@nextlyhq/ui";
import type React from "react";
import { useCallback, useState, useEffect, useLayoutEffect } from "react";

import { EnvironmentMark } from "@admin/components/features/environments/EnvironmentMark";
import { Menu } from "@admin/components/icons";
import { ErrorBoundary } from "@admin/components/shared/error-boundary";
import { ThemeAwareLogo } from "@admin/components/shared/ThemeAwareLogo";
import { useBranding } from "@admin/context/providers/BrandingProvider";
import { useRouter } from "@admin/hooks/useRouter";
import { useT } from "@admin/lib/i18n/I18nProvider";

import {
  ChromeSuppressionProvider,
  useSuppressedChrome,
} from "../components/layout/ChromeSuppression";
import { DashboardHeader } from "../components/layout/header";
import { HeaderTrailProvider } from "../components/layout/header/HeaderTrail";
import { TopBarPlacesProvider } from "../components/layout/header/TopBarPlaces";
import { PanelFoldProvider } from "../components/layout/PanelFold";
import { SidebarProvider } from "../components/layout/sidebar";
import { DualSidebar } from "../components/layout/sidebar/DualSidebar";
import { DualSidebarOutline } from "../components/layout/sidebar/DualSidebarOutline";
import {
  RailFootPluginItemsProvider,
  useIsInRailFootHost,
} from "../components/layout/sidebar/RailFootPluginItems";
import {
  SidePanelReservationProvider,
  useReservedInlineEnd,
} from "../components/layout/SidePanelReservation";
import {
  MAIN_CONTENT_ID,
  SkipToContent,
} from "../components/layout/SkipToContent";
import {
  ScreenWaitProvider,
  ScreenWaitSigns,
} from "../components/shared/loading-frame/screen-wait";
import { MediaProvider } from "../context/providers/MediaProvider";

interface DashboardLayoutProps {
  children: React.ReactNode;
  /**
   * Whether the server has confirmed the session. Until it has, the frame is
   * drawn with an outline of the sidebar, which reads none of the reader's
   * data, and `children` is the screen's outline rather than the screen.
   * Defaults to confirmed, for a caller that mounts the layout only after.
   */
  sessionConfirmed?: boolean;
}

/**
 * Dashboard Layout Component
 *
 * Provides the main layout structure for the dashboard with responsive design.
 * Features a dual-sidebar system (Main Icon Sidebar + Detail Sub Sidebar).
 *
 * ## Responsive Behavior
 *
 * - **Desktop (≥ 1024px)**: Dual sidebar layout
 * - **Below 1024px**: the rail and its panel open in a drawer, from the menu
 *   button at the start of the top bar
 */
/**
 * The provider sits ABOVE the chrome and above `children`, because the surfaces
 * that ask for chrome to be hidden are rendered as `children` and React state
 * has to be lifted past both to be read by the one and written by the other.
 */
export function DashboardLayout({
  children,
  sessionConfirmed = true,
}: DashboardLayoutProps): React.JSX.Element {
  return (
    <ChromeSuppressionProvider>
      {/* Inside chrome suppression: a page folding its panel asks for the
          panel to go through it, and the bar reads the fold to draw its
          toggle. */}
      <PanelFoldProvider>
        <SidePanelReservationProvider>
          {/* Above the chrome for the same reason: the top bar draws the trail
            a page below it registers. */}
          <HeaderTrailProvider>
            {/* And the bar draws what a page puts in its places. */}
            <TopBarPlacesProvider>
              {/* Around the chrome and the screen: the screen reports its
                  wait, and the chrome draws the signs of it. */}
              <ScreenWaitProvider>
                <DashboardChrome sessionConfirmed={sessionConfirmed}>
                  {children}
                </DashboardChrome>
              </ScreenWaitProvider>
            </TopBarPlacesProvider>
          </HeaderTrailProvider>
        </SidePanelReservationProvider>
      </PanelFoldProvider>
    </ChromeSuppressionProvider>
  );
}

/**
 * What can be a Tab stop, as axe's scrollable-region-focusable counts it: a
 * link, a control that is not disabled, and anything given a tab stop of its
 * own. Each match is then asked whether the keyboard really reaches it.
 */
const TAB_STOPS =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), iframe, summary, [contenteditable=""], [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

/**
 * Whether the keyboard reaches `element` by Tab: not taken out of the order
 * by its own tabindex, not disabled (a disabled fieldset's controls
 * included), not under an inert part of the page, and drawn. A control hidden
 * by CSS, such as a file input behind its own button, is not; where the
 * browser can't say what is drawn, it is taken as drawn.
 */
function reachedByTab(element: HTMLElement): boolean {
  if (element.hasAttribute("tabindex") && element.tabIndex < 0) return false;
  if (element.matches(":disabled")) return false;
  if (element.closest("[inert]") !== null) return false;
  return typeof element.checkVisibility === "function"
    ? element.checkVisibility({ visibilityProperty: true })
    : true;
}

/** Whether anything in `region` is reached by Tab. */
function holdsATabStop(region: HTMLElement): boolean {
  return Array.from(region.querySelectorAll<HTMLElement>(TAB_STOPS)).some(
    reachedByTab
  );
}

/**
 * Whether the page's main region needs a tab stop of its own: it scrolls, and
 * holds nothing the keyboard reaches by Tab, so a keyboard user would have no
 * way into it to scroll it (WCAG 2.1.1). Measured again when the region or its
 * content changes size, and when its content changes, so a page that loads its
 * controls later, or navigates to one without any, is answered for what it
 * holds now. Measured once a frame at most.
 */
function useMainNeedsTabStop(main: HTMLElement | null): boolean {
  const [needsStop, setNeedsStop] = useState(false);
  useLayoutEffect(() => {
    if (!main) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const scrolls = main.scrollHeight > main.clientHeight;
      setNeedsStop(scrolls && !holdsATabStop(main));
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };
    measure();
    // The region's own size, and its content's, whose height is what scrolls.
    const resized =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(schedule)
        : null;
    const watchSizes = () => {
      resized?.disconnect();
      resized?.observe(main);
      for (const child of Array.from(main.children)) resized?.observe(child);
    };
    watchSizes();
    const changed = new MutationObserver(() => {
      watchSizes();
      schedule();
    });
    changed.observe(main, {
      childList: true,
      subtree: true,
      attributes: true,
      // What decides whether a control is reached: hiding it by class or
      // style, or making a part of the page inert, included.
      attributeFilter: [
        "disabled",
        "href",
        "tabindex",
        "contenteditable",
        "inert",
        "hidden",
        "type",
        "class",
        "style",
      ],
    });
    return () => {
      resized?.disconnect();
      changed.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [main]);
  return needsStop;
}

/**
 * The page's main region, the skip link's target: an id to name, and
 * tabIndex -1 so focus can land on it without adding a Tab stop, unless it
 * scrolls with nothing inside the keyboard reaches, when it is a stop of its
 * own so the keyboard can scroll it. As a stop it shows where focus is, inside
 * its own edge so the scroll area's clip never hides it.
 */
function MainRegion({ children }: { children: React.ReactNode }) {
  const [main, setMain] = useState<HTMLElement | null>(null);
  const needsTabStop = useMainNeedsTabStop(main);
  return (
    <main
      ref={setMain}
      id={MAIN_CONTENT_ID}
      tabIndex={needsTabStop ? 0 : -1}
      className={`@container/content flex-1 overflow-y-auto bg-transparent focus:outline-none${needsTabStop ? " focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" : ""}`}
    >
      {children}
    </main>
  );
}

/**
 * The phone's navigation drawer: whether it is open, and which panel it opens
 * on, the page's own section's (the bar's menu button) or Content's where a
 * trail's "< Content" opened it.
 */
function useNavigationDrawer(pathname: string): {
  isMobileMenuOpen: boolean;
  setIsMobileMenuOpen: (open: boolean) => void;
  menuOpensOn: "content" | undefined;
  openMenu: (on?: "content") => void;
  openMenuOnSection: () => void;
} {
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [menuOpensOn, setMenuOpensOn] = useState<"content" | undefined>();
  const openMenu = useCallback((on?: "content") => {
    setMenuOpensOn(on);
    setIsMobileMenuOpen(true);
  }, []);
  const openMenuOnSection = useCallback(() => openMenu(), [openMenu]);
  // Close the drawer on a route change.
  useEffect(() => {
    setIsMobileMenuOpen(false);
  }, [pathname]);
  return {
    isMobileMenuOpen,
    setIsMobileMenuOpen,
    menuOpensOn,
    openMenu,
    openMenuOnSection,
  };
}

function DashboardChrome({
  children,
  sessionConfirmed = true,
}: DashboardLayoutProps) {
  const { pathname } = useRouter();
  const {
    isMobileMenuOpen,
    setIsMobileMenuOpen,
    menuOpensOn,
    openMenu,
    openMenuOnSection,
  } = useNavigationDrawer(pathname);
  const hidden = useSuppressedChrome();
  /*
   * The rail and the panel live in one component, so "hide the rail" is asked of
   * `DualSidebar` while "hide the whole sidebar column" is decided here. Hiding
   * the column only when BOTH are suppressed keeps a request for one of them
   * from silently taking the other.
   */
  const hideSidebarColumn =
    hidden.has("primaryRail") && hidden.has("subSidebar");
  const branding = useBranding();
  /*
   * A panel pinned to the window's edge is `position: fixed`, so it is outside
   * this column's layout and the column keeps its full width underneath it.
   * Padding the column is what turns "drawn over" into "beside": the header's
   * account controls and every document action move inboard of the panel
   * instead of sitting under it, unclickable and silent about it.
   */
  const reservedInlineEnd = useReservedInlineEnd();

  return (
    <MediaProvider>
      <SidebarProvider defaultOpen className="h-full overflow-hidden">
        {/* Above every rail foot (the rail's, the drawer's and the bar's),
            so plugins' rail-foot items are mounted once, for as long as the
            layout is, and only moved into the foot that is showing. */}
        <RailFootPluginItemsProvider>
          <div className="h-full flex flex-col bg-background overflow-hidden relative w-full">
            {/* First in the tab order, ahead of the menu, rail and header, on
              every page this layout draws, the editor included. */}
            <SkipToContent />
            {/* The environment's strip, at the very top of the window on
              local and staging and on any held site, and the held banner
              under it, page-wide above the rail and the top bar, on every
              page this layout draws, the editor included. One mount for both,
              which read one answer; asked only once the session is confirmed,
              as the answer is the signed-in person's. */}
            <EnvironmentMark place="strip" asked={sessionConfirmed} />
            {/* The phone header: the logo and the menu button, drawn only while
              a surface has taken the top bar away (a document view such as
              the builder). Otherwise the menu button is in the top bar, so a
              phone gets the one bar every other width gets. */}
            {hidden.has("header") && (
              <div className="lg:hidden flex h-14 shrink-0 items-center justify-between  border-b border-border px-4 bg-background z-30">
                <div className="flex items-center gap-3 justify-between w-full flex-row-reverse">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="-ml-2 h-9 w-9 text-foreground"
                    onClick={openMenuOnSection}
                  >
                    <Menu className="h-5 w-5" />
                    <span className="sr-only">Open the navigation menu</span>
                  </Button>
                  <div className="flex items-center gap-2">
                    {/* The one boxed mark the rail and sign-in show, or the
                      configured logo fitted to the same square. */}
                    <ThemeAwareLogo
                      boxed
                      alt={branding?.logoText ?? "Logo"}
                      className="size-7 object-contain"
                    />
                    {!branding?.logoUrl &&
                      !branding?.logoUrlLight &&
                      !branding?.logoUrlDark && (
                        <span className="text-sm font-semibold tracking-tight text-foreground">
                          {branding?.logoText ?? "Nextly"}
                        </span>
                      )}
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-1 min-h-0 overflow-hidden">
              {!hideSidebarColumn && (
                <div className="hidden lg:flex h-full overflow-hidden shrink-0">
                  {sessionConfirmed ? <DualSidebar /> : <DualSidebarOutline />}
                </div>
              )}

              <NavigationDrawer
                open={isMobileMenuOpen}
                onOpenChange={setIsMobileMenuOpen}
              >
                {sessionConfirmed ? (
                  <DualSidebar isMobile opensOn={menuOpensOn} />
                ) : (
                  <DualSidebarOutline isMobile />
                )}
              </NavigationDrawer>

              {/* Main Content */}
              <div
                className="flex-1 min-w-0 flex flex-col min-h-0 overflow-hidden relative transition-[padding] duration-150"
                style={{ paddingInlineEnd: reservedInlineEnd }}
              >
                {!hidden.has("header") && (
                  <DashboardHeader onOpenMenu={openMenu} />
                )}
                {/* The line under the bar and the slow-start message, while
                  the screen waits; laid over the column, so they move
                  nothing. */}
                <ScreenWaitSigns />
                {/* Named container so content responds to the panel width
                  (viewport minus sidebar), not the viewport. */}
                <MainRegion>
                  {/* Cleared by moving to another screen, so the screen
                      moved to is drawn rather than the last one's error,
                      or by Try again; never by this layout drawing again. */}
                  <ErrorBoundary
                    resetKeys={[pathname]}
                    fallback={({ reset }) => <ScreenFailed reset={reset} />}
                  >
                    {children}
                  </ErrorBoundary>
                </MainRegion>
              </div>
            </div>
          </div>
        </RailFootPluginItemsProvider>
      </SidebarProvider>
    </MediaProvider>
  );
}

/** What the content column shows when its screen fails, with Try again. */
function ScreenFailed({ reset }: { reset: () => void }): React.JSX.Element {
  const t = useT();
  return (
    <div className="flex h-full items-center justify-center bg-background p-6 text-center">
      <div
        role="alert"
        className="max-w-md rounded-lg bg-card p-6 shadow-xl  border border-border"
      >
        <h2 className="text-xl font-bold text-foreground mb-2">
          Something went wrong
        </h2>
        <p className="text-sm text-muted-foreground">
          Failed to load the dashboard content.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-4"
          onClick={reset}
        >
          {t("nextly.errors.section.retry")}
        </Button>
      </div>
    </div>
  );
}

/**
 * The navigation drawer, below the width where the rail shows.
 *
 * The plugins' rail-foot items are moved into its foot while it is open, but
 * drawn from outside it in the React tree, so a press or focus on one would
 * read as outside the drawer and close it, losing the click. Those count as
 * inside.
 */
function NavigationDrawer({
  open,
  onOpenChange,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}): React.JSX.Element {
  const inRailFoot = useIsInRailFootHost();
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="left"
        className="p-0 border-none w-auto max-w-[calc(100vw-2rem)] flex bg-transparent"
        onInteractOutside={event => {
          if (inRailFoot(event.target)) event.preventDefault();
        }}
      >
        {/* Screen-reader label for the drawer dialog. */}
        <SheetTitle className="sr-only">Navigation menu</SheetTitle>
        <SheetDescription className="sr-only">
          Primary admin navigation
        </SheetDescription>
        {children}
      </SheetContent>
    </Sheet>
  );
}
