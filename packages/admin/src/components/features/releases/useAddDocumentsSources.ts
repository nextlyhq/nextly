"use client";

/**
 * The documents the Add documents picker lists: from every collection and
 * Single with a Draft/Published lifecycle that the reader may publish or
 * unpublish, narrowed by the picker's search, its chosen chip (one
 * collection, the Singles, or all) and "Has unpublished changes".
 *
 * There is no read across collections, so each collection in scope is read on
 * its own, its first page only, and the picker says which ones held more.
 * A Single is one document, read by its slug for the id a release names it by.
 *
 * A collection's row does not say whether it holds unpublished changes, so a
 * second read of each collection asks that of the listed rows alone, by id,
 * for the state each row's chip says.
 *
 * @module components/features/releases/useAddDocumentsSources
 */

import { useQueries, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { entryTitleValue } from "@admin/components/features/entries/entry-title";
import { useEveryNavCollection } from "@admin/hooks/queries/useCollections";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { isApiError } from "@admin/lib/api/parseApiError";
import { entryApi } from "@admin/services/entryApi";
import { singleApi } from "@admin/services/singleApi";

import {
  chipHolds,
  chipOver,
  type PickerDocument,
  type ScopeChip,
} from "./add-documents";

/** The documents read from each collection at once. */
const DOCUMENTS_PER_SCOPE = 20;

/** A collection or Single the picker may list documents from. */
export interface PickerScope {
  kind: "collection" | "single";
  slug: string;
  /** The collection's plural name, or the Single's label. */
  label: string;
  useAsTitle?: string;
}

/** What the picker is narrowed by. */
export interface PickerFilters {
  search: string;
  /** The chosen chip: every scope, one collection, or the Singles. */
  scope: ScopeChip;
  pendingOnly: boolean;
}

/**
 * Whether a collection or Single read says it has a Draft/Published
 * lifecycle. The reads carry `status`, which the admin's list types do not
 * declare, so it is narrowed here rather than cast.
 */
function hasLifecycle(value: object): boolean {
  return "status" in value && value.status === true;
}

/** A document's status, where its row gives a recognised one. */
function statusOf(value: unknown): PickerDocument["status"] {
  return value === "draft" || value === "published" ? value : null;
}

/**
 * The scopes the reader may add documents from: those with a lifecycle, since
 * a release publishes or unpublishes, and of those the ones the reader may
 * publish or unpublish, either being enough to list it.
 */
function usePickerScopes(enabled: boolean): {
  scopes: PickerScope[];
  isPending: boolean;
  isError: boolean;
} {
  const { can } = useCurrentUserPermissions();
  const mayAct = (slug: string) =>
    can(`publish-${slug}`) || can(`unpublish-${slug}`);
  const collections = useEveryNavCollection();
  const singles = useQuery({
    queryKey: ["release-picker", "singles"],
    queryFn: () => singleApi.list(),
    enabled,
  });
  const scopes: PickerScope[] = [
    ...(collections.data ?? [])
      .filter(each => hasLifecycle(each) && mayAct(each.name))
      .map(each => ({
        kind: "collection" as const,
        slug: each.name,
        label: each.labels?.plural ?? each.label ?? each.name,
        useAsTitle: each.admin?.useAsTitle,
      })),
    ...(singles.data ?? [])
      .filter(each => hasLifecycle(each) && mayAct(each.slug))
      .map(each => ({
        kind: "single" as const,
        slug: each.slug,
        label: each.label || each.slug,
      })),
  ];
  return {
    scopes,
    isPending: enabled && (collections.isPending || singles.isPending),
    // Not a refresh that failed: the lists read before still stand.
    isError: collections.isLoadingError || singles.isLoadingError,
  };
}

/**
 * Which of a collection's listed rows hold unpublished changes: every one
 * where the list was narrowed to those, the ids its check named once it has
 * answered, and not known (`null`) before it answers or when it fails.
 */
function pendingIds(
  pendingOnly: boolean,
  checked: readonly unknown[] | undefined
): "every" | ReadonlySet<string> | null {
  if (pendingOnly) return "every";
  if (!checked) return null;
  return new Set(
    checked.map(entry => String((entry as Record<string, unknown>).id))
  );
}

/** Whether a read failed because what it asked for is not there. */
function isNotThere(error: unknown): boolean {
  return isApiError(error) && error.status === 404;
}

/** Whether a read failed because the reader may not make it. */
function isRefused(error: unknown): boolean {
  return isApiError(error) && error.status === 403;
}

/**
 * What a read may still list. A refresh that merely failed leaves what was read before; one refused,
 * or that found nothing there, takes it off the list, since the reader may no longer see it.
 */
function listable<T>(read: {
  data: T | undefined;
  error: unknown;
}): T | undefined {
  return isRefused(read.error) || isNotThere(read.error)
    ? undefined
    : read.data;
}

/**
 * A read that failed is made again whenever the picker opens, however recently it had answered: a
 * collection put back, or a permission given back, is then listed again.
 */
function refetchOnOpen(query: { state: { status: string } }): true | "always" {
  return query.state.status === "error" ? "always" : true;
}

/** Tells a collection from a Single of the same slug. */
const scopeId = (scope: PickerScope): string => `${scope.kind}:${scope.slug}`;

/**
 * The scopes that are there. A plugin can retire a collection and keep it declared for its storage:
 * the site still lists it, and every read of it answers "not found". One found so is offered no
 * more, for as long as the picker is open.
 */
function useScopesThere(scopes: readonly PickerScope[]): {
  there: PickerScope[];
  /** Leaves out those of `asked` whose read, at the same place in `reads`, says so. */
  leaveOutMissing: (
    asked: readonly PickerScope[],
    reads: readonly { error: unknown; isFetching: boolean }[]
  ) => void;
} {
  const [missing, setMissing] = useState<readonly string[]>([]);
  return {
    there: scopes.filter(scope => !missing.includes(scopeId(scope))),
    leaveOutMissing: (asked, reads) => {
      // An error still being read again is the last answer, not this one.
      const found = asked.filter(
        (_, i) => !reads[i]?.isFetching && isNotThere(reads[i]?.error)
      );
      // Set while rendering, so the picker never draws one it is about to leave out. The next
      // render asks nothing of those found, and finds none.
      if (found.length > 0) setMissing([...missing, ...found.map(scopeId)]);
    },
  };
}

/** The picker's documents, as the reads in scope answer them. */
export function useAddDocumentsSources(
  filters: PickerFilters,
  enabled: boolean
): {
  scopes: PickerScope[];
  /** The chip the list is narrowed by: the chosen one, or all where what it held is not there. */
  scope: ScopeChip;
  documents: PickerDocument[];
  /** Labels of the collections that held more than were listed. */
  truncated: string[];
  /**
   * Labels of the collections and Singles that could not be read, whose documents are missing. Not
   * one whose refresh failed, whose documents read before are still listed, unless it was refused.
   */
  unread: string[];
  /**
   * Whether a collection's check of which listed rows hold unpublished
   * changes failed, so its published rows say nothing of their state.
   */
  changesUnknown: boolean;
  /**
   * Whether Singles are listed whatever their changes, because "Has unpublished changes" is on
   * and a Single's read does not say whether it has any.
   */
  singlesUnfiltered: boolean;
  isPending: boolean;
  /** Whether nothing can be listed: one read of several failing leaves the rest. */
  isError: boolean;
} {
  const all = usePickerScopes(enabled);
  const { there: scopes, leaveOutMissing } = useScopesThere(all.scopes);
  const chip = chipOver(filters.scope, all.scopes, scopes);
  const inScope = scopes.filter(each => chipHolds(chip, each));
  const search = filters.search.trim();
  const collections = inScope.filter(each => each.kind === "collection");
  // A Single's read says nothing of unpublished changes, so with that filter on Singles are
  // still listed, unfiltered, and the picker says so rather than hiding them.
  const singles = inScope.filter(each => each.kind === "single");

  const collectionReads = useQueries({
    queries: collections.map(scope => ({
      queryKey: [
        "release-picker",
        "collection",
        scope.slug,
        search,
        filters.pendingOnly,
      ],
      queryFn: () =>
        entryApi.find(scope.slug, {
          ...(search === "" ? {} : { search }),
          ...(filters.pendingOnly ? { where: { _pendingChange: true } } : {}),
          limit: DOCUMENTS_PER_SCOPE,
          depth: 0,
        }),
      enabled,
      refetchOnMount: refetchOnOpen,
    })),
  });
  const collectionPages = collectionReads.map(read => listable(read));
  // The listed rows of each collection that hold unpublished changes. Not
  // asked with "Has unpublished changes" on, where every row listed holds
  // some, nor of a collection that listed nothing.
  const listedIds = collections.map(
    (_, i) =>
      collectionPages[i]?.items.map(entry =>
        String((entry as Record<string, unknown>).id)
      ) ?? []
  );
  const pendingReads = useQueries({
    queries: collections.map((scope, i) => {
      const ids = listedIds[i] ?? [];
      return {
        queryKey: ["release-picker", "pending", scope.slug, ids],
        queryFn: () =>
          entryApi.find(scope.slug, {
            where: { _pendingChange: true, id: { in: ids } },
            // Only which rows answer is used, so only their ids are read.
            select: { id: true },
            limit: ids.length,
            depth: 0,
          }),
        enabled: enabled && !filters.pendingOnly && ids.length > 0,
        // Asked again each time the sheet opens: changes saved elsewhere
        // since it last opened would otherwise read as they were.
        staleTime: 0,
      };
    }),
  });

  const singleReads = useQueries({
    queries: singles.map(scope => ({
      queryKey: ["release-picker", "single", scope.slug],
      queryFn: () => singleApi.getDocument(scope.slug, { depth: 0 }),
      enabled,
      refetchOnMount: refetchOnOpen,
    })),
  });

  const documents: PickerDocument[] = [];
  const truncated: string[] = [];
  collections.forEach((scope, i) => {
    const read = collectionPages[i];
    if (!read) return;
    const pending = pendingIds(
      filters.pendingOnly,
      pendingReads[i]?.data?.items
    );
    for (const entry of read.items) {
      const row = entry as Record<string, unknown>;
      const entryId = String(row.id);
      documents.push({
        scopeKind: "collection",
        scopeSlug: scope.slug,
        entryId,
        title: entryTitleValue(row, scope.useAsTitle) ?? "Untitled",
        scopeLabel: scope.label,
        status: statusOf(row.status),
        pendingChange:
          pending === "every" ? true : pending ? pending.has(entryId) : null,
      });
    }
    if (read.meta.hasNext) truncated.push(scope.label);
  });
  const singleDocuments = singleReads.map(read => listable(read));
  singles.forEach((scope, i) => {
    const read = singleDocuments[i];
    // A Single is named by its label, and a search matches that label.
    if (!read || !scope.label.toLowerCase().includes(search.toLowerCase())) {
      return;
    }
    documents.push({
      scopeKind: "single",
      scopeSlug: scope.slug,
      entryId: read.id,
      title: scope.label,
      scopeLabel: scope.label,
      status: statusOf(read.status),
    });
  });

  const asked = [...collections, ...singles];
  const reads = [...collectionReads, ...singleReads];
  leaveOutMissing(asked, reads);
  const unread = asked
    .filter((_, i) => reads[i]?.isLoadingError || isRefused(reads[i]?.error))
    .map(scope => scope.label);
  return {
    scopes,
    scope: chip,
    documents,
    truncated,
    unread,
    // Not part of `isError`: the list itself is there, and only the state
    // chips of its published rows are held back.
    changesUnknown: pendingReads.some(read => read.isError),
    singlesUnfiltered: filters.pendingOnly && singles.length > 0,
    isPending: all.isPending || (enabled && reads.some(read => read.isPending)),
    isError:
      all.isError || (asked.length > 0 && unread.length === asked.length),
  };
}
