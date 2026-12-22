"use client";

/**
 * What waits for the reader's review, as the "Waiting for my review" view and the Content panel
 * read it: whether anything can ever wait for them (the panel shows its link on it), and a page of
 * what waits now, as rows the view draws.
 *
 * @module hooks/queries/useWaitingForMe
 */

import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";

import { waitingForWords } from "@admin/components/features/entries/review/review-words";
import type { StagedPart } from "@admin/components/features/entries/review/StageShape";
import {
  contentTypeKey,
  useContentTypeLabels,
} from "@admin/hooks/queries/useContentTypeLabels";
import {
  useWorkflowEntities,
  workflowMayHold,
} from "@admin/hooks/useWorkflowEntities";
import { documentAddress } from "@admin/lib/navigation/document-address";
import {
  fetchWaitingForMe,
  fetchWaitingScope,
} from "@admin/services/workflowApi";
import type { WaitingItem } from "@admin/types/workflows";

/** The query keys of the waiting list and its scope, all under one root so a move can refresh both. */
export const waitingKeys = {
  all: () => ["workflow-waiting"] as const,
  scope: () => ["workflow-waiting", "scope"] as const,
  page: (page: number, limit: number, before: string | null = null) =>
    ["workflow-waiting", "page", page, limit, before] as const,
};

/** The scope of a reader no workflow can hold anything for, as the route would answer it. */
const NOTHING_WAITS: { reviews: boolean; stages: number } = {
  reviews: false,
  stages: 0,
};

/** Reads any scope held from before the last workflow was detached as nothing waiting. */
const asNothingWaits = (): { reviews: boolean; stages: number } =>
  NOTHING_WAITS;

/**
 * Whether anything can ever wait for the reader's review: how many stages' next step they may take.
 * Kept for five minutes, as the navigation lists are: it changes only with grants and workflows.
 * Not asked where the server's workspace answer says no workflow holds anything this reader may
 * read: nothing can wait for them then, and it is answered so, as the route would answer it, over
 * any scope held from before the last workflow was detached, so the panel and the list show no
 * review link or move.
 */
export function useWaitingScope(): UseQueryResult<
  { reviews: boolean; stages: number },
  Error
> {
  const entities = useWorkflowEntities();
  const asked = workflowMayHold(entities);
  // Known: the server said which entities a workflow holds, and there are none.
  const nothingHeld = !asked && typeof entities === "object";
  return useQuery({
    queryKey: waitingKeys.scope(),
    queryFn: fetchWaitingScope,
    staleTime: 5 * 60 * 1000,
    enabled: asked,
    ...(nothingHeld
      ? { placeholderData: NOTHING_WAITS, select: asNothingWaits }
      : {}),
  });
}

/** One row of the waiting view. */
export interface WaitingRow {
  key: string;
  title: string;
  href: string;
  /** The collection or Single it lives in, with its language for a part in one. */
  where: string;
  /** Its stage in words, as Settings labels it. */
  stage: string;
  /** Its stage's colour as Settings saved it, which its shape is drawn in. */
  stageColour: string | null;
  /** What its stage's shape is read from (`stageShapeOf`), as a list row's is. */
  staged: StagedPart;
  waitingFor: string;
  submitted: string;
}

/** A waiting item as a row, its document named and linked, its place labelled. */
function waitingRow(
  item: WaitingItem,
  labels: ReadonlyMap<string, string>
): WaitingRow {
  const { scopeKind, scopeSlug, entryId } = item.document;
  const label = labels.get(contentTypeKey(scopeKind, scopeSlug)) ?? scopeSlug;
  return {
    key: `${scopeKind}:${scopeSlug}:${entryId}:${item.part ?? "-"}`,
    title: item.title ?? "Untitled",
    // The shared rule for a document's address, in the part's own language, so the editor opens
    // the copy awaiting review rather than the default language's.
    href: documentAddress(
      scopeKind === "single"
        ? { kind: "single", slug: scopeSlug }
        : { kind: "collection", slug: scopeSlug, id: entryId },
      undefined,
      {
        canUpdate: false,
        ...(item.part === null ? {} : { locale: item.part }),
      },
      []
    ),
    where: item.part === null ? label : `${label} (${item.part})`,
    stage: item.stageLabel,
    stageColour: item.stageColour,
    staged: {
      stage: item.stage,
      publishable: item.publishable,
      reviewStage: item.reviewStage,
      // The server lists no part left in a stage its workflow no longer has: such a part waits as
      // stranded, in Needs attention, so a waiting part's stage is never a removed one.
      removedStage: null,
      lastMove:
        item.lastMove === null
          ? null
          : { kind: item.lastMove.kind, to: item.lastMove.to },
    },
    waitingFor: waitingForWords(item.waitingFor) ?? "No one",
    submitted: item.enteredAt,
  };
}

/**
 * A page of what waits for the reader now, as rows, with its total and whether that is a floor.
 * Each page past the first is read from the cursor the page before handed back (`nextBefore`), so
 * a page beyond what one request scans by page number is still reached; the total stays the one
 * the first page counted, since a page read by cursor counts only its own window.
 */
export function useWaitingForMe({
  page,
  limit,
}: {
  page: number;
  limit: number;
}): {
  rows: WaitingRow[];
  total: number;
  totalCapped: boolean;
  /** Whether a next or an earlier page exists, as the list read says. */
  hasNext: boolean;
  hasPrev: boolean;
  isLoading: boolean;
  /** Why the list could not be read, once its retries are spent; null while it is read or was. */
  error: Error | null;
} {
  // Where each page starts, as the page before handed it back: page 2's from page 1's read, and
  // on. A page whose start is not known yet (none walked to it) is read by its number.
  const [cursors, setCursors] = useState<Readonly<Record<number, string>>>({});
  const before = page > 1 ? cursors[page] : undefined;
  const query = useQuery({
    queryKey: waitingKeys.page(page, limit, before ?? null),
    queryFn: () =>
      fetchWaitingForMe(
        before === undefined ? { page, limit } : { page: 1, limit, before }
      ),
  });
  const meta = query.data?.meta;
  // Each page's read records where the next one starts, as it arrives (adjusted during render, so
  // the Next it enables already knows its cursor).
  const nextBefore = meta?.nextBefore;
  if (nextBefore !== undefined && cursors[page + 1] !== nextBefore) {
    setCursors(known => ({ ...known, [page + 1]: nextBefore }));
  }
  // The list's total, as its first page counts it: a read by cursor counts only its own window.
  // On a page read by cursor, the first page's own query (one cache entry with page 1's) is what
  // counts, so a refetch on focus or after a move refreshes the count with the rows.
  const counting = useQuery({
    queryKey: waitingKeys.page(1, limit, null),
    queryFn: () => fetchWaitingForMe({ page: 1, limit }),
    enabled: before !== undefined,
  });
  const counted = before === undefined ? meta : counting.data?.meta;
  // Each type by the name the sidebar shows for it.
  const labels = useContentTypeLabels();
  return {
    rows: (query.data?.items ?? []).map(item => waitingRow(item, labels)),
    total: counted?.total ?? 0,
    totalCapped: counted?.totalCapped === true,
    hasNext: meta?.hasNext === true,
    // A page read by cursor always has one before it: the page that handed the cursor over.
    hasPrev: page > 1 || meta?.hasPrev === true,
    isLoading: query.isLoading,
    error: query.error ?? null,
  };
}

/**
 * How many parts wait for the reader now, for the Content panel's Waiting for my review row: the
 * waiting list's own total, read from its first page of one row, so the number and the list are
 * the same count. `atLeast` where the list counted only so far ("1000+"); `count` is null until it
 * is known or where it could not be read, and no number is drawn then.
 *
 * Kept under the waiting list's root, so a move that refreshes the list refreshes it too. Many rows
 * of the panel are drawn while it is read, so a read that failed is not asked again as each one
 * mounts (`retryOnMount: false`) and is asked once more at most.
 */
export function useWaitingCount({ enabled }: { enabled: boolean }): {
  count: number | null;
  atLeast: boolean;
} {
  const query = useQuery({
    queryKey: waitingKeys.page(1, 1, null),
    queryFn: () => fetchWaitingForMe({ page: 1, limit: 1 }),
    enabled,
    staleTime: 60 * 1000,
    retry: 1,
    retryOnMount: false,
  });
  const meta = query.data?.meta;
  return meta === undefined
    ? { count: null, atLeast: false }
    : { count: meta.total, atLeast: meta.totalCapped === true };
}
