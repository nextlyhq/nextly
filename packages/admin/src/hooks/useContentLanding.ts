/**
 * Where a click on Content lands for the signed-in person, once every answer
 * it rests on is in: the Content menu's headings, every collection and Single
 * they may read, the server's answer about what they may do, their kept
 * preferences and whether reviews can wait for them. `contentLanding` decides;
 * this only gathers its answers. Read by Content's own page, which the rail's
 * link and the old addresses all lead to: the rail is on every page and asks
 * none of these reads itself.
 *
 * The kept last list is read only from an answer the server gave for this
 * session. Before that answer, the page draws from the copy this browser kept
 * for the person last confirmed here, which after another person signed in
 * with no sign-out between is theirs; and a change drawn before the answer
 * builds on that copy. Neither is trusted to say where this person goes: the
 * landing waits while such a change is on its way, since its answer brings
 * the person's preferences, and falls back to the first item when none came.
 *
 * Content's own address passes on the Single a person is leaving by its back
 * link (`leaving`), which is never where they land.
 *
 * @module hooks/useContentLanding
 */

import {
  useBranding,
  useBrandingStatus,
} from "@admin/context/providers/BrandingProvider";
import { useContentMenuGroups } from "@admin/hooks/queries/useContentMenu";
import {
  useChangeAwaitingAnswer,
  useHasDrawnAnAnswer,
  useMyPreferences,
} from "@admin/hooks/queries/useMyPreferences";
import { useWaitingScope } from "@admin/hooks/queries/useWaitingForMe";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import {
  useEveryListedCollection,
  useSidebarCollectionPins,
  useSidebarSingleList,
} from "@admin/hooks/useSidebarContentLists";
import { useDocumentAddress } from "@admin/lib/navigation/useDocumentAddress";
import {
  firstMenuLink,
  resolveVisibleMenuItems,
} from "@admin/lib/plugins/menu";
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

export function useContentLanding({
  leaving = null,
}: {
  /** The slug of the Single the person is leaving, as `singleLeftFrom` read it. */
  leaving?: string | null;
} = {}): ContentLandingState {
  const groups = useContentMenuGroups();
  // Every collection, past the first page the panel reads: a kept list on a
  // later page is still the person's to open.
  const collections = useEveryListedCollection();
  const singles = useSidebarSingleList();
  const collectionPins = useSidebarCollectionPins();
  const { content, retry, hasPermission } = useCurrentUserPermissions();
  const branding = useBranding();
  // Where a Single opens, by the rule its link in the panel is drawn with.
  const addressOf = useDocumentAddress();
  const preferences = useMyPreferences();
  const answerDrawn = useHasDrawnAnAnswer();
  const changeAwaitingAnswer = useChangeAwaitingAnswer();
  // Where a Single opens and a plugin's menu items both come from the admin's
  // metadata: settled without it, a builder Single would land on its form.
  const metadata = useBrandingStatus();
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
  // A list failed with nothing to show for it: a refresh that failed over a
  // list already in hand still lands on that list. Asked of the answer, not
  // of what the reader may read in it, which is empty for a reader of
  // Singles alone.
  const failedList = [
    { ...collections, empty: !collections.hasArrived },
    { ...singles, empty: !singles.isComplete },
  ].find(list => list.error !== null && list.empty);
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
    // An answer not yet in, or one for another language kept on screen while
    // this one's is asked: it grants nothing, which would read as nothing to open.
    !content.hasAnswer ||
    (groups.isPending && !groups.isError) ||
    (preferences.isPending && !preferences.isError) ||
    // A change made before the first read answered lets that read go, which
    // reads as a failure; the change's answer, or the read after its refusal,
    // brings the person's preferences, so it is waited for. Once neither
    // brought one, Content opens the first item.
    changeAwaitingAnswer ||
    (waiting.isPending && !waiting.isError) ||
    // A refused metadata read ends its wait, as a failed read does above.
    metadata.isPending;
  if (pending) return { status: "pending" };

  const answered = preferences.isSuccess && answerDrawn;
  return {
    status: "settled",
    landing: contentLanding({
      lastList: answered ? (preferences.data.contentLastList ?? null) : null,
      groups: groups.data ?? [],
      lists: { collections: collections.items, singles: singles.items },
      // The lists are already narrowed to what the reader may read.
      available: { collections: true, singles: true },
      reviewsOffered: waiting.data?.reviews === true,
      isPinned: item =>
        item.kind === "collection"
          ? collectionPins.isPinned(item.slug)
          : singles.isPinned(item.slug),
      leaving,
      singleHref: slug => {
        const single = singles.items.find(each => each.slug === slug);
        return addressOf(
          { kind: "single", slug },
          single === undefined ? undefined : { collection: single }
        );
      },
      pluginItemHref:
        firstMenuLink([
          ...resolveVisibleMenuItems(
            branding?.plugins,
            hasPermission,
            "collections"
          ),
          ...resolveVisibleMenuItems(
            branding?.plugins,
            hasPermission,
            "singles"
          ),
        ]) ?? null,
    }),
  };
}
