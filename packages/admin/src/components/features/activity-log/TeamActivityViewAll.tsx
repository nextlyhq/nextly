"use client";

/**
 * The dashboard's Team activity card's "View all": the Activity log filtered
 * to what the card shows, for a reader who may open the log.
 *
 * Whether AI is turned off decides whether the agents are in it, so the AI
 * status is asked, and only by a holder of the log's grant: anyone else gets
 * no link and costs no request. Until the status answers there's no link, so
 * it never names the agents on a site where AI is off; if the status can't be
 * read, the link opens Source People alone, which is right either way.
 *
 * @module components/features/activity-log/TeamActivityViewAll
 */

import type { UseQueryResult } from "@tanstack/react-query";
import type { AIStatus } from "nextly/ai-contract";
import type { JSX, ReactNode } from "react";

import { useAIStatus } from "@admin/hooks/queries/useAIStatus";

import {
  teamActivityFilters,
  useActivityLogHrefs,
  type ShortcutFilters,
} from "./activity-log-shortcuts";

/** What draws the card, handed the View all address, or undefined for none. */
type DrawCard = (viewAllHref: string | undefined) => ReactNode;

/**
 * The View all filters once the AI status is known: with the agents unless AI
 * is turned off; People alone if the status failed; none while it's asked.
 */
export function viewAllFiltersOf(
  status: Pick<UseQueryResult<AIStatus, Error>, "data" | "isError">
): ShortcutFilters | undefined {
  if (status.data) {
    return teamActivityFilters(status.data.reason === "turned-off");
  }
  return status.isError ? teamActivityFilters(true) : undefined;
}

/** A holder's View all: the AI status asked, then the address. */
function HolderViewAll({
  hrefOf,
  draw,
}: {
  hrefOf: (filters: ShortcutFilters) => string;
  draw: DrawCard;
}): JSX.Element {
  const filters = viewAllFiltersOf(useAIStatus());
  return <>{draw(filters === undefined ? undefined : hrefOf(filters))}</>;
}

/** Draws the card with its View all, asked for only where the reader may follow it. */
export function TeamActivityViewAll({
  children,
}: {
  children: DrawCard;
}): JSX.Element {
  const hrefOf = useActivityLogHrefs();
  return hrefOf ? (
    <HolderViewAll hrefOf={hrefOf} draw={children} />
  ) : (
    <>{children(undefined)}</>
  );
}
