"use client";

/**
 * The queue's pages, as one query: "Load more" asks for the page the previous
 * answer's cursor names, and the list flattens what has arrived.
 *
 * An infinite query by cursor, not a page number: the cursor is the server's
 * own position, and a save mid-run moves the list without moving it — the page
 * after a save starts where the last answer ended, whether three items were
 * served or thirty.
 *
 * @module components/features/translations/queue/useTranslationQueue
 */

import {
  useInfiniteQuery,
  type UseInfiniteQueryResult,
  type InfiniteData,
} from "@tanstack/react-query";

import { protectedApi } from "@admin/lib/api/protectedApi";

import type { TranslationQueueResponse } from "nextly/translation-queue-states";

import type { QueueWork } from "./queue-params";

export interface TranslationQueueParams {
  /** The language being worked on. Undefined until the translator picks one. */
  locale: string | undefined;
  work: QueueWork;
  limit?: number;
}

export type TranslationQueueQuery = UseInfiniteQueryResult<
  InfiniteData<TranslationQueueResponse, string | undefined>,
  Error
>;

export function useTranslationQueue({
  locale,
  work,
  limit = 50,
}: TranslationQueueParams): TranslationQueueQuery {
  return useInfiniteQuery<
    TranslationQueueResponse,
    Error,
    InfiniteData<TranslationQueueResponse, string | undefined>,
    readonly unknown[],
    string | undefined
  >({
    queryKey: ["translations", "queue", locale, work, limit],
    queryFn: ({ pageParam }) =>
      protectedApi.get<TranslationQueueResponse>(
        `/translations/fields?locale=${encodeURIComponent(locale ?? "")}&state=${work}&limit=${limit}${pageParam === undefined ? "" : `&cursor=${encodeURIComponent(pageParam)}`}`
      ),
    // Nothing to ask until a language is chosen, and the cursor starts at none.
    enabled: locale !== undefined && locale !== "",
    initialPageParam: undefined,
    getNextPageParam: lastPage => lastPage.meta.nextCursor,
    staleTime: 0,
    gcTime: 5 * 60 * 1000,
    retry: 2,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
}
