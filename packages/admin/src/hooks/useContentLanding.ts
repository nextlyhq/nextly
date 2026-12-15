/**
 * Where a click on Content lands for the signed-in person, once every answer
 * it rests on is in: the Content menu's headings, every collection and Single
 * they may read, the server's answer about what they may do, their kept
 * preferences and whether reviews can wait for them. `contentLanding` decides;
 * this only gathers its answers, so the rail's link and the old addresses ask
 * the same question of the same answers.
 *
 * The kept last list is read only from an answer the server gave for this
 * session. Before that answer, the page draws from the copy this browser kept
 * for the person last confirmed here, which after another person signed in
 * with no sign-out between is theirs; and a change drawn before the answer
 * builds on that copy. Neither is trusted to say where this person goes: the
 * landing falls back to the first item instead.
 *
 * @module hooks/useContentLanding
 */
import { useQueryClient } from "@tanstack/react-query";

import { useContentMenuGroups } from "@admin/hooks/queries/useContentMenu";
import {
  hasDrawnAnAnswer,
  useMyPreferences,
} from "@admin/hooks/queries/useMyPreferences";
import { useWaitingScope } from "@admin/hooks/queries/useWaitingForMe";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import {
  useEveryListedCollection,
  useSidebarSingleList,
} from "@admin/hooks/useSidebarContentLists";
import {
  contentLanding,
  type ContentLanding,
} from "@admin/lib/sidebar-landing";

/** What a failed read leaves: what to say, and how to ask again. */
export interface ContentLandingFailure {
  title: string;
  description: string;
  error: Error | null;
  retry: () => void;
}

/** The landing, once every answer is in; or why it cannot be decided. */
export type ContentLandingState =
  | { status: "pending" }
  | { status: "failed"; failure: ContentLandingFailure }
  | { status: "settled"; landing: ContentLanding };

export function useContentLanding(): ContentLandingState {
  const queryClient = useQueryClient();
  const groups = useContentMenuGroups();
  // Every collection, past the first page the panel reads: a kept list on a
  // later page is still the person's to open.
  const collections = useEveryListedCollection();
  const singles = useSidebarSingleList();
  const { content, retry } = useCurrentUserPermissions();
  const preferences = useMyPreferences();
  const waiting = useWaitingScope();

  // Without the server's answer about what the reader may do, the lists are
  // filtered through nothing and read as empty, which would say there is no
  // content to open; that is said as a failure instead.
  if (!content.hasAnswer && content.error !== null) {
    return {
      status: "failed",
      failure: {
        title: "Couldn't check your access",
        description:
          "The admin couldn't load what you may do with collections and Singles, so it can't tell where Content opens.",
        error: content.error,
        retry,
      },
    };
  }
  const failedList = [collections, singles].find(list => list.error !== null);
  if (failedList !== undefined) {
    return {
      status: "failed",
      failure: {
        title: "Couldn't load your content",
        description:
          "The admin couldn't load every collection and Single, so it can't tell where Content opens.",
        error: failedList.error,
        retry: () => {
          collections.retry();
          singles.retry();
        },
      },
    };
  }

  // A failed preferences, menu or review read is not waited on: Content then
  // opens the first item, as it does for a person with no kept list.
  const pending =
    collections.isLoading ||
    !singles.isComplete ||
    content.isLoading ||
    (groups.isPending && !groups.isError) ||
    (preferences.isPending && !preferences.isError) ||
    (waiting.isPending && !waiting.isError);
  if (pending) return { status: "pending" };

  const answered = preferences.isSuccess && hasDrawnAnAnswer(queryClient);
  return {
    status: "settled",
    landing: contentLanding({
      lastList: answered ? (preferences.data.contentLastList ?? null) : null,
      groups: groups.data ?? [],
      lists: { collections: collections.items, singles: singles.items },
      // The lists are already narrowed to what the reader may read.
      available: { collections: true, singles: true },
      reviewsOffered: waiting.data?.reviews === true,
    }),
  };
}
