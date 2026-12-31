"use client";

import { Tooltip, TooltipContent, TooltipTrigger } from "@nextlyhq/ui";
import React from "react";

import { isRemovedFromCode } from "@admin/components/features/entries/removed-from-code-notice";
import {
  RemovedFromCodeDescription,
  RemovedFromCodeMark,
  removedFromCodeMarkId,
} from "@admin/components/features/entries/RemovedFromCodeNotice";
import { Bookmark } from "@admin/components/icons";
import {
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@admin/components/layout/sidebar";
import { Link } from "@admin/components/ui/link";
import { ROUTES, buildRoute } from "@admin/constants/routes";
import { useSidebarSingleList } from "@admin/hooks/useSidebarContentLists";
import { contentIcon } from "@admin/lib/content-icons";
import { useDocumentAddress } from "@admin/lib/navigation/useDocumentAddress";
import {
  pinnedFirst,
  searchSidebarSingles,
  singleDisplayName,
} from "@admin/lib/sidebar-landing";
import { cn } from "@admin/lib/utils";
import type { ApiSingle } from "@admin/types/entities";

/**
 * A Single removed from code stays listed, marked, with the step that retires
 * it as the link's description: what the mark needs, or null for any other
 * Single. Kept apart from the list's item so the item's own branching stays small.
 */
function removedMarkOf(
  single: ApiSingle,
  displayName: string
): {
  entity: { kind: "single"; label: string; slug: string };
  state: ApiSingle["removedFromCodeState"];
} | null {
  return isRemovedFromCode(single)
    ? {
        entity: { kind: "single", label: displayName, slug: single.slug },
        state: single.removedFromCodeState,
      }
    : null;
}

/** The id of a Single's "Single" mark, which its link is described by. */
function kindMarkId(slug: string): string {
  return `content-menu-single-mark-${slug}`;
}

interface DynamicSingleNavProps {
  isActive: (href?: string) => boolean;
  /** Search query to filter singles */
  search?: string;
  /**
   * The Singles to list, by slug, in this order: the run of one Content menu
   * heading, as the server arranges the menu. Absent lists every Single the
   * reader has, in the sidebar's order.
   */
  slugs?: readonly string[];
  /**
   * Whether each row says "Single" after its name, as the Content panel marks
   * a Single among the collections it is listed with.
   */
  markKind?: boolean;
}

/**
 * DynamicSingleNav Component
 *
 * Renders each Single entity directly in the sidebar for easy access.
 * Each item links where the admin's one "open this document" rule opens it:
 * its form, or the view its main field opens first in (a Homepage whose main
 * field is a page layout opens in the Page Builder).
 */

export function DynamicSingleNav({
  isActive,
  search = "",
  slugs,
  markKind = false,
}: DynamicSingleNavProps): React.JSX.Element | null {
  // The listed Singles, their pins and their search come from the hook and
  // helper the Content panel also reads, so its match count can't disagree.
  const {
    items: baseSingles,
    isLoading,
    isPinned,
    togglePin,
  } = useSidebarSingleList();

  const addressOf = useDocumentAddress();
  const { state } = useSidebar();
  const isCollapsed = state === "collapsed";

  const matched = searchSidebarSingles(baseSingles, search);
  // A heading's run, in the order the server arranged it; a slug the reader's
  // list does not hold (not loaded yet) is skipped.
  const singles =
    slugs === undefined
      ? matched
      : pinnedFirst(
          slugs.flatMap(slug => matched.find(s => s.slug === slug) ?? []),
          s => isPinned(s.slug)
        );

  if (isLoading) return null;

  if (singles.length === 0) {
    return null;
  }

  return (
    <>
      {singles.map(single => (
        <SingleNavRow
          key={single.slug}
          single={single}
          // Opened by the one rule, read from the Single the list holds.
          href={addressOf(
            { kind: "single", slug: single.slug },
            { collection: single }
          )}
          // Marked current by its form's address, which its views' addresses
          // sit under, so the item stays current in the form and in a view.
          current={isActive(
            buildRoute(ROUTES.SINGLE_EDIT, { slug: single.slug })
          )}
          collapsed={isCollapsed}
          markKind={markKind}
          pinned={isPinned(single.slug)}
          // Named in a toast, as the row names it, should the pin not save.
          onTogglePin={() => togglePin(single.slug, singleDisplayName(single))}
        />
      ))}
    </>
  );
}

/** What a Single's row draws, worked out by the list. */
interface SingleNavRowProps {
  single: ApiSingle;
  href: string;
  current: boolean;
  collapsed: boolean;
  markKind: boolean;
  pinned: boolean;
  onTogglePin: () => void;
}

/** One Single in the list: its link, named in a tooltip while collapsed, and its pin. */
function SingleNavRow(props: SingleNavRowProps): React.JSX.Element {
  const { single, current, collapsed } = props;
  const displayName = singleDisplayName(single);
  const removed = removedMarkOf(single, displayName);
  return (
    <SidebarMenuItem>
      <Tooltip>
        <TooltipTrigger asChild>
          <SidebarMenuButton
            asChild
            isActive={current}
            className={cn(!collapsed && "justify-start")}
          >
            <SingleNavLink
              single={single}
              href={props.href}
              current={current}
              collapsed={collapsed}
              markKind={props.markKind}
              displayName={displayName}
              removed={removed}
            />
          </SidebarMenuButton>
        </TooltipTrigger>
        <TooltipContent
          side="right"
          hidden={!collapsed}
          className="bg-primary text-primary-foreground"
        >
          {displayName}
        </TooltipContent>
      </Tooltip>
      {removed ? <RemovedFromCodeDescription {...removed} /> : null}
      {!collapsed && (
        <SinglePinAction
          name={displayName}
          pinned={props.pinned}
          onToggle={props.onTogglePin}
        />
      )}
    </SidebarMenuItem>
  );
}

/** What a Single's link draws. */
type SingleNavLinkProps = Pick<
  SingleNavRowProps,
  "single" | "href" | "current" | "collapsed" | "markKind"
> & {
  displayName: string;
  removed: ReturnType<typeof removedMarkOf>;
};

/** The ids a Single's link is described by: its removed-from-code note, and its "Single" mark. */
function describedByOf(link: SingleNavLinkProps): string | undefined {
  const ids = [
    link.removed ? removedFromCodeMarkId(link.removed.entity) : null,
    showsKindMark(link) ? kindMarkId(link.single.slug) : null,
  ].filter((id): id is string => id !== null);
  return ids.length > 0 ? ids.join(" ") : undefined;
}

/** Whether a row draws its "Single" mark: only open, and only where asked. */
function showsKindMark(
  props: Pick<SingleNavRowProps, "collapsed" | "markKind">
): boolean {
  return !props.collapsed && props.markKind;
}

/** A Single's link: its icon, its name, its "Single" mark and its removed note. */
// Forwards the menu button's own props and ref to the anchor, as the button
// draws its child in its own place.
const SingleNavLink = React.forwardRef<
  HTMLAnchorElement,
  SingleNavLinkProps &
    Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href">
>(function SingleNavLink(
  {
    single,
    href,
    current,
    collapsed,
    markKind,
    displayName,
    removed,
    ...anchor
  },
  ref
) {
  return (
    <Link
      ref={ref}
      {...anchor}
      href={href}
      aria-describedby={describedByOf({
        single,
        href,
        current,
        collapsed,
        markKind,
        displayName,
        removed,
      })}
    >
      {/* The icon it names, else the framed page that marks a Single. */}
      {React.createElement(contentIcon("single", single.admin?.icon), {
        "aria-hidden": true,
        className: cn("h-4 w-4 shrink-0", !current && "text-muted-foreground"),
      })}
      {/* Truncated itself: the button truncates only its last span, which
          the mark would otherwise be. */}
      {!collapsed && <span className="min-w-0 truncate">{displayName}</span>}
      {/* In words, so a Single is told from the collections beside it
          without its icon. Its description rather than part of its name, so
          the link is still named "Homepage" wherever it is looked for by
          name. The space keeps the text "Homepage Single" apart; the row is
          a flex row, so it draws no gap of its own. */}
      {showsKindMark({ collapsed, markKind }) ? (
        <>
          {" "}
          <span
            id={kindMarkId(single.slug)}
            aria-hidden
            className="shrink-0 text-xs text-muted-foreground"
          >
            Single
          </span>
        </>
      ) : null}
      {!collapsed && removed ? <RemovedFromCodeMark {...removed} /> : null}
    </Link>
  );
});

/** A Single's pin, drawn while the list is open. */
function SinglePinAction({
  name,
  pinned,
  onToggle,
}: {
  /** The Single's name as the row shows it, which names the control. */
  name: string;
  pinned: boolean;
  onToggle: () => void;
}): React.JSX.Element {
  // Named for the item it pins, so a screen reader says which ("Pin Homepage").
  const label = pinned ? `Unpin ${name}` : `Pin ${name}`;
  return (
    <SidebarMenuAction
      showOnHover={!pinned}
      onClick={e => {
        e.preventDefault();
        e.stopPropagation();
        onToggle();
        e.currentTarget.blur();
      }}
      aria-label={label}
      aria-pressed={pinned}
      title={label}
      // Always shown where nothing can hover (a touch screen), as well as on
      // hover and keyboard focus. A 24px target, the smallest a pointer
      // target may be (WCAG 2.5.8), centred in the 32px row.
      className={cn(
        "w-6 top-1 peer-data-[size=default]/menu-button:top-1",
        "[@media(hover:none)]:opacity-100",
        pinned && "opacity-100 text-sidebar-accent-foreground"
      )}
    >
      <Bookmark
        className={
          pinned ? "h-4 w-4 fill-current cursor-pointer" : "cursor-pointer"
        }
      />
    </SidebarMenuAction>
  );
}
