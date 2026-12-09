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
import type { TranslationQueueResponse } from "nextly/translation-queue-states";

import { protectedApi } from "@admin/lib/api/protectedApi";

import type { QueueWork } from "./queue-params";

export interface TranslationQueueParams {
  /** The language being worked on. Undefined until the translator picks one. */
  locale: string | undefined;
  work: QueueWork;
  limit?: number;
}

/** A page of the queue, numbered by when it was asked for. */
type QueuePage = TranslationQueueResponse & {
  /** The count of queue pages asked for, this one included, as it was asked. */
  asked: number;
};

export type TranslationQueueQuery = UseInfiniteQueryResult<
  InfiniteData<QueuePage, string | undefined>,
  Error
>;

/** Queue pages asked for so far, in the order the requests were made. */
let pagesAsked = 0;

/**
 * How many queue pages have been asked for. A page whose `asked` is above a
 * count read at some moment was asked for after that moment, so its answer
 * reflects every save that finished before that moment.
 */
export function queuePagesAsked(): number {
  return pagesAsked;
}

/** Counts one more page asked for, and returns its number. */
function askOneMorePage(): number {
  pagesAsked += 1;
  return pagesAsked;
}

export function useTranslationQueue({
  locale,
  work,
  limit = 50,
}: TranslationQueueParams): TranslationQueueQuery {
  return useInfiniteQuery<
    QueuePage,
    Error,
    InfiniteData<QueuePage, string | undefined>,
    readonly unknown[],
    string | undefined
  >({
    queryKey: ["translations", "queue", locale, work, limit],
    queryFn: async ({ pageParam }) => {
      // Numbered as the request is made, not as it answers: an answer is only
      // as new as the question it was asked.
      const asked = askOneMorePage();
      const answer = await protectedApi.get<TranslationQueueResponse>(
        `/translations/fields?locale=${encodeURIComponent(locale ?? "")}&state=${work}&limit=${limit}${pageParam === undefined ? "" : `&cursor=${encodeURIComponent(pageParam)}`}`
      );
      return { ...answer, asked };
    },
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
