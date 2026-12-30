"use client";

/**
 * The icon rail's column: its surface, the logo at its head, the scrolling
 * list of entries and the account foot. One component for the rail the reader
 * uses and for the rail drawn while the session is still being checked, so
 * the two are the same column and the entries land where its outline stood.
 *
 * @module components/layout/sidebar/RailColumn
 */

import {
  Skeleton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@nextlyhq/ui";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ElementType,
  type JSX,
  type ReactNode,
  type RefObject,
} from "react";

import { ChevronDown } from "@admin/components/icons";
import { ThemeAwareLogo } from "@admin/components/shared/ThemeAwareLogo";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { useBranding } from "@admin/context/providers/BrandingProvider";
import { cn } from "@admin/lib/utils";

import { shellAnswersMarker } from "../lib/shell-answers";

/**
 * Where keyboard focus is on the rail: a ring, drawn on `:focus-visible`
 * alone, so a pointer click draws none. Offset onto the rail's own surface,
 * so it stays clear of a selected entry's fill and reads in both themes.
 *
 * The browser's outline is hidden only where the ring takes its place, and
 * by `outline-hidden` rather than `outline-none`: under forced colors, as in
 * Windows High Contrast, a box shadow is not drawn, and `outline-hidden`
 * draws a 2px outline there in the system's colour, where `outline-none`
 * would leave focus with nothing drawn at all.
 */
const RAIL_FOCUS_RING =
  "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar";

export function RailColumn({
  settled,
  children,
  foot,
  search,
  named = false,
}: {
  /** Whether every answer the rail draws from is in. */
  settled: boolean;
  /** The rail's entries. */
  children: ReactNode;
  /** The rail's foot: the reader's Inbox and account menu. */
  foot: ReactNode;
  /**
   * The Search entry, under the logo and above the entries: kept out of the
   * scrolling list, so it stays in view on a short window as the logo does.
   * Its place is kept while it is absent (the loading outline).
   */
  search?: ReactNode;
  /**
   * The column as the phone's drawer draws it: wide enough for each entry's
   * name beside its icon (`RailEntry`'s `named`), rather than icons alone.
   */
  named?: boolean;
}): JSX.Element {
  const branding = useBranding();
  const { listRef, slotRef, overflow, measure, showMore } =
    useRailOverflow(children);
  return (
    <aside
      className={cn(
        // `min-h-0`, so on a short window the rail is as tall as the window
        // and its navigation scrolls, rather than the rail growing past the
        // window and pushing its foot out of sight. On a window too short
        // even for the list's least height (two entries) beside the logo,
        // Search and the foot, the column itself scrolls, so the foot stays
        // within reach rather than squeezing the entries out. `scroll-py-1`, as
        // the list has: an item the keyboard scrolls into view stops a ring's
        // width inside the edge, so its focus ring is not cut off.
        "flex min-h-0 flex-col overflow-y-auto scroll-py-1 py-4 bg-sidebar  border-r border-border z-50",
        named ? "w-64 items-stretch" : "w-[72px] items-center",
        "shrink-0"
      )}
      // Whether every answer the rail draws from is in, so a reader of the
      // page (the layout-shift browser test) can tell when the rail is done.
      data-shell-answers={shellAnswersMarker(settled)}
    >
      {/* Logo */}
      <Link
        href={ROUTES.DASHBOARD}
        className={cn(
          "mb-8 flex shrink-0 items-center justify-center h-10 w-10 rounded-md group",
          // Under the entries' icons, which a named column starts at its left.
          named && "ml-3",
          RAIL_FOCUS_RING
        )}
      >
        <ThemeAwareLogo
          boxed
          className="w-8 h-8 object-contain"
          alt={branding.logoText ?? "Logo"}
        />
      </Link>

      {/* Search's box, held whether or not Search is drawn yet: the loading
          outline passes none, and the entries below must not jump down when
          the settled rail replaces it. */}
      <div data-rail-search-slot="" className="mb-4 flex h-11 shrink-0 px-3">
        {search}
      </div>

      {/* Main Icons */}
      {/* The one part of the rail that gives way on a short window: it
          scrolls, so the logo above and the account foot below stay in
          view. Padded vertically so a focus ring at either end is not cut
          off by the scroll edge. */}
      {/* The list's cue: where entries run past an edge, a fade at that edge
          says more are there, so none is hidden without a sign. The fades lie
          over the list and take no pointer, so an entry under one still
          answers a click. The list keeps at least two entries' height (two
          2.75rem entries, the gap and its padding): with none in view, More
          would have nothing to scroll by. */}
      <div className="relative flex min-h-28 w-full flex-1 flex-col">
        <nav
          ref={listRef}
          onScroll={measure}
          // `scroll-py-1`: an entry scrolled into view by the keyboard stops a
          // ring's width inside the edge, so its focus ring (and the offset
          // inside it) is never cut off by the scrolling list.
          className="flex min-h-0 w-full flex-1 flex-col gap-4 overflow-y-auto px-3 py-1 scroll-py-1 [scrollbar-width:none]"
        >
          {children}
        </nav>
        {overflow.above ? (
          <div
            data-rail-fade="top"
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-8 bg-gradient-to-b from-sidebar to-transparent"
          />
        ) : null}
        {overflow.below ? (
          <div
            data-rail-fade="bottom"
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-sidebar to-transparent"
          />
        ) : null}
      </div>

      {/* While the entries run past the rail at all, a slot holds the More
          button: shown while some lie below, and kept empty once the reader
          has scrolled to the end, so the list does not change height and
          jump as the button comes and goes. */}
      {overflow.above || overflow.below ? (
        <div
          ref={slotRef}
          className="flex h-7 shrink-0 items-center justify-center"
        >
          {overflow.below ? (
            <button
              type="button"
              onClick={showMore}
              className={cn(
                "inline-flex min-h-6 items-center gap-0.5 rounded-md px-1.5 text-[11px] font-medium text-muted-foreground hover-unified cursor-pointer",
                RAIL_FOCUS_RING
              )}
            >
              More
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}

      {foot}
    </aside>
  );
}

/** Whether the rail's list has entries out of view above and below. */
interface RailOverflow {
  above: boolean;
  below: boolean;
}

/** Within a pixel of an edge counts as at it: a zoomed page scrolls to fractions. */
const EDGE_SLACK = 1;

/**
 * Whether the rail's entries run past either edge of its list, measured on
 * mount, whenever the entries change, the list is resized or it scrolls; and
 * what More does: scroll down by most of what the list shows, so the entries
 * that were last in view stay in sight at its top.
 */
function useRailOverflow(entries: ReactNode): {
  listRef: RefObject<HTMLElement | null>;
  slotRef: RefObject<HTMLDivElement | null>;
  overflow: RailOverflow;
  measure: () => void;
  showMore: () => void;
} {
  const listRef = useRef<HTMLElement | null>(null);
  const slotRef = useRef<HTMLDivElement | null>(null);
  const [overflow, setOverflow] = useState<RailOverflow>({
    above: false,
    below: false,
  });
  const measure = useCallback(() => {
    const list = listRef.current;
    if (list === null) return;
    // While More's slot shows, it takes its height from the list. Entries
    // that fit the list with that height given back are all in view once the
    // slot goes, as a fresh load at this size shows them: measured as if the
    // slot were not there, or a window resized taller keeps More for nothing.
    // However far the list is scrolled: a list scrolled before the window
    // grew keeps a clamped offset until the slot goes, and the entries fit
    // all the same.
    const slot = slotRef.current?.offsetHeight ?? 0;
    const fits = list.scrollHeight <= list.clientHeight + slot + EDGE_SLACK;
    const above = !fits && list.scrollTop > EDGE_SLACK;
    const below =
      !fits &&
      list.scrollTop + list.clientHeight < list.scrollHeight - EDGE_SLACK;
    // The same answer keeps the same object, so a scroll redraws nothing.
    setOverflow(prev =>
      prev.above === above && prev.below === below ? prev : { above, below }
    );
  }, []);

  // Before paint, so a cue never appears a frame late; again whenever the
  // entries change, since that changes how far they run.
  useLayoutEffect(measure, [measure, entries]);

  // A window resized taller or shorter changes the list's height alone.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [measure]);

  const showMore = useCallback(() => {
    const list = listRef.current;
    if (list === null) return;
    const still =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    list.scrollBy({
      top: Math.max(list.clientHeight * 0.75, 1),
      behavior: still ? "auto" : "smooth",
    });
  }, []);

  return { listRef, slotRef, overflow, measure, showMore };
}

/**
 * One rail entry: its icon in the rail's box, named for assistive technology
 * and by a tooltip, as a link where it goes somewhere and a button where it
 * only opens its panel. One component for the rail the reader uses and for
 * the rail drawn from what this device remembered, so the two look the same.
 */
export function RailEntry({
  label,
  icon: Icon,
  href,
  selected,
  asLink,
  onSelect,
  named = false,
}: {
  label: string;
  icon: ElementType;
  href: string;
  selected: boolean;
  /** A link to `href`, or a button that only selects the entry. */
  asLink: boolean;
  onSelect?: () => void;
  /**
   * Its name in words beside its icon, the whole width of the column: the
   * phone's drawer, where there is no pointer to show a tooltip.
   */
  named?: boolean;
}): JSX.Element {
  // Unselected items use muted foreground so the resting icon meets contrast; a faint primary alpha did not.
  const className = cn(
    "flex shrink-0 items-center h-11 rounded-md transition-all duration-200 cursor-pointer relative",
    named ? "w-full justify-start gap-3 px-3" : "w-11 justify-center",
    RAIL_FOCUS_RING,
    selected
      ? // `sidebar-accent` rather than `muted`: it is the surface
        // `sidebar-accent-foreground` is declared against. Pairing the
        // sidebar's ink with a surface from another scale is a combination no
        // theme declares, so the contrast suite -- which asserts each token
        // against its declared partner -- never checks it, and it goes
        // unreadable in any theme that does not happen to survive the
        // mismatch.
        "bg-sidebar-accent text-sidebar-accent-foreground"
      : "text-muted-foreground hover-unified"
  );
  const content = named ? (
    <>
      <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
      <span className="truncate text-sm font-medium">{label}</span>
    </>
  ) : (
    <Icon className="h-5 w-5" />
  );
  if (named) {
    // Named by its own words, so it needs no tooltip and no label of its own.
    return asLink ? (
      <Link
        href={href}
        onClick={onSelect}
        className={className}
        data-active={selected}
      >
        {content}
      </Link>
    ) : (
      <button
        type="button"
        onClick={onSelect}
        className={className}
        data-active={selected}
      >
        {content}
      </button>
    );
  }
  return (
    <Tooltip delayDuration={0}>
      <TooltipTrigger asChild>
        {asLink ? (
          <Link
            href={href}
            onClick={onSelect}
            className={className}
            data-active={selected}
            // Named for assistive technology: it draws an icon alone, and its tooltip
            // is shown on hover and does not name the control.
            aria-label={label}
          >
            {content}
          </Link>
        ) : (
          <button
            type="button"
            onClick={onSelect}
            className={className}
            data-active={selected}
            // Named as the link beside it is: an icon alone, with a tooltip that does
            // not name the control.
            aria-label={label}
          >
            {content}
          </button>
        )}
      </TooltipTrigger>
      <TooltipContent
        side="right"
        className="bg-primary border-border text-primary-foreground"
      >
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Neutral shapes in the place of rail entries not decided yet: an entry's box
 * with a still square where its icon goes. They name nothing, since what the
 * entries are is exactly what is not known.
 *
 * Each shape is keyed by its place in the rail (`from` is the place of the
 * first), so an entry decided at a place replaces the shape there and the
 * shapes after it stay put, rather than every shape sliding down one.
 */
export function RailGhostItems({
  count,
  from = 0,
}: {
  count: number;
  /** The rail place of the first shape: the number of entries drawn above. */
  from?: number;
}): JSX.Element {
  return (
    <>
      {Array.from({ length: Math.max(0, count) }, (_, index) => (
        <span
          key={from + index}
          aria-hidden="true"
          data-testid="rail-ghost-item"
          className="flex h-11 w-11 shrink-0 items-center justify-center"
        >
          <Skeleton still className="size-5 rounded-md" />
        </span>
      ))}
    </>
  );
}

/**
 * The rail's foot before the reader is known: the Inbox's, Help's and the
 * avatar's shapes, in the foot's order.
 */
export function RailFootGhost({
  className,
}: {
  className?: string;
}): JSX.Element {
  return (
    <div
      aria-hidden="true"
      data-testid="rail-foot-ghost"
      className={cn("flex flex-col items-center gap-2", className)}
    >
      {["inbox", "help"].map(item => (
        <span key={item} className="flex h-11 w-11 items-center justify-center">
          <Skeleton still className="size-5 rounded-md" />
        </span>
      ))}
      <Skeleton still className="size-11 rounded-full" />
    </div>
  );
}

/** The widths of the panel's outline rows' names, in order. */
const PANEL_ROW_WIDTHS = [96, 120, 70, 104, 88, 112, 76, 100] as const;

/**
 * One neutral row in the place of a panel's link not known yet: an icon's
 * square and a name's bar, at a link's height. `as="li"` inside a menu list.
 */
export function PanelGhostRow({
  as: Row = "div",
  width = PANEL_ROW_WIDTHS[0],
}: {
  as?: "div" | "li";
  /** The name's bar, in pixels. */
  width?: number;
}): JSX.Element {
  return (
    <Row
      aria-hidden="true"
      data-testid="panel-ghost-row"
      className="flex h-8 items-center gap-2 p-2"
    >
      <Skeleton still className="size-4 shrink-0 rounded-sm" />
      <Skeleton still className="h-3 max-w-full" style={{ width }} />
    </Row>
  );
}

/** Neutral rows in the place of a panel's links, as one row draws them. */
export function PanelGhostRows({
  as: Row = "div",
}: {
  as?: "div" | "li";
}): JSX.Element {
  return (
    <>
      {PANEL_ROW_WIDTHS.map(width => (
        <PanelGhostRow key={width} as={Row} width={width} />
      ))}
    </>
  );
}

/**
 * A panel's body before the session is confirmed: where its Collections and
 * Singles switch, its search and its links will be, at the Content panel's own
 * padding and spacing.
 */
export function PanelGhostBody(): JSX.Element {
  return (
    <div aria-hidden="true" className="space-y-4 px-4 py-6">
      <Skeleton still className="mx-2 h-10 rounded-md" />
      <div className="px-2 pb-2">
        <Skeleton still className="h-9 w-full" />
      </div>
      <div className="flex flex-col gap-1">
        <PanelGhostRows />
      </div>
    </div>
  );
}
