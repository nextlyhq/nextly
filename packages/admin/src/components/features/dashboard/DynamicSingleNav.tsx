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
  searchSidebarSingles,
  singleDisplayName,
} from "@admin/lib/sidebar-landing";
import { cn } from "@admin/lib/utils";
import type { ApiSingle } from "@admin/types/entities";

import { pinnedFirst } from "./DynamicCollectionNav";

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
      {singles.map(single => {
        // Opened by the one rule, read from the Single the list holds; marked
        // current by its form's address, which its views' addresses sit
        // under, so the item stays current in the form and in a view alike.
        const href = addressOf(
          { kind: "single", slug: single.slug },
          { collection: single }
        );
        const isItemActive = isActive(
          buildRoute(ROUTES.SINGLE_EDIT, { slug: single.slug })
        );
        const singlePinned = isPinned(single.slug);
        const displayName = singleDisplayName(single);
        const removed = removedMarkOf(single, displayName);

        return (
          <SidebarMenuItem key={single.slug}>
            <Tooltip>
              <TooltipTrigger asChild>
                <SidebarMenuButton
                  asChild
                  isActive={isItemActive}
                  className={cn(!isCollapsed && "justify-start")}
                >
                  <Link
                    href={href}
                    aria-describedby={
                      [
                        removed ? removedFromCodeMarkId(removed.entity) : null,
                        !isCollapsed && markKind
                          ? kindMarkId(single.slug)
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" ") || undefined
                    }
                  >
                    {/* The icon it names, else the framed page that marks a
                        Single. */}
                    {React.createElement(
                      contentIcon("single", single.admin?.icon),
                      {
                        "aria-hidden": true,
                        className: cn(
                          "h-4 w-4 shrink-0",
                          !isItemActive && "text-muted-foreground"
                        ),
                      }
                    )}
                    {/* Truncated itself: the button truncates only its last
                        span, which the mark would otherwise be. */}
                    {!isCollapsed && (
                      <span className="min-w-0 truncate">{displayName}</span>
                    )}
                    {/* In words, so a Single is told from the collections
                        beside it without its icon. Its description rather
                        than part of its name, so the link is still named
                        "Homepage" wherever it is looked for by name. The
                        space keeps the text "Homepage Single" apart; the row
                        is a flex row, so it draws no gap of its own. */}
                    {!isCollapsed && markKind ? (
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
                    {!isCollapsed && removed ? (
                      <RemovedFromCodeMark {...removed} />
                    ) : null}
                  </Link>
                </SidebarMenuButton>
              </TooltipTrigger>
              <TooltipContent
                side="right"
                hidden={!isCollapsed}
                className="bg-primary text-primary-foreground"
              >
                {displayName}
              </TooltipContent>
            </Tooltip>
            {removed ? <RemovedFromCodeDescription {...removed} /> : null}
            {!isCollapsed && (
              <SidebarMenuAction
                showOnHover={!singlePinned}
                onClick={e => {
                  e.preventDefault();
                  e.stopPropagation();
                  togglePin(single.slug);
                  e.currentTarget.blur();
                }}
                aria-label={singlePinned ? "Unpin single" : "Pin single"}
                aria-pressed={singlePinned}
                title={singlePinned ? "Unpin single" : "Pin single"}
                className={
                  singlePinned
                    ? "opacity-100 text-sidebar-accent-foreground"
                    : ""
                }
              >
                <Bookmark
                  className={
                    singlePinned
                      ? "h-4 w-4 fill-current cursor-pointer"
                      : "cursor-pointer"
                  }
                />
              </SidebarMenuAction>
            )}
          </SidebarMenuItem>
        );
      })}
    </>
  );
}
