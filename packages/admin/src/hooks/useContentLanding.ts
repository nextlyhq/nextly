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

import { usePinnedItems } from "@admin/components/layout/sidebar/PinnedItems";
import { isExternalHref } from "@admin/components/ui/link";
import { useBranding } from "@admin/context/providers/BrandingProvider";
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
import { useStaysInContent } from "@admin/hooks/useStaysInContent";
import { useDocumentAddress } from "@admin/lib/navigation/useDocumentAddress";
import { menuLinks, resolveVisibleMenuItems } from "@admin/lib/plugins/menu";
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
  | {
      status: "settled";
      landing: Exclude<ContentLanding, { kind: "unknown" }>;
    };

/** The access and list reads a failure is judged by, as their hooks give them. */
interface ReadsForFailure {
  content: ReturnType<typeof useCurrentUserPermissions>["content"];
  retry: () => void;
  collections: ReturnType<typeof useEveryListedCollection>;
  singles: ReturnType<typeof useSidebarSingleList>;
}

/** Why the landing cannot be decided, or `null` when it can. */
function failureOf({
  content,
  retry,
  collections,
  singles,
}: ReadsForFailure): ContentLandingFailure | null {
  // Without the server's answer about what the reader may do, the lists are
  // filtered through nothing and read as empty, which would say there is no
  // content to open; that is said as a failure instead.
  if (!content.hasAnswer && content.error !== null) {
    return {
      title: "Couldn't check your access",
      description:
        "The admin couldn't load what you may do with collections and Singles, so it can't tell where Content opens.",
      error: content.error,
      retry,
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
  if (failedList === undefined) return null;
  return {
    title: "Couldn't load your content",
    description:
      "The admin couldn't load every collection and Single, so it can't tell where Content opens.",
    error: failedList.error,
    retry: () => {
      collections.retry();
      singles.retry();
    },
  };
}

/** A read's state as the wait asks of it: still on its way, or failed. */
interface ReadState {
  isPending: boolean;
  isError: boolean;
}

/** Whether a read is still on its way; a failed one is not waited on. */
const onItsWay = (read: ReadState): boolean => read.isPending && !read.isError;

/**
 * Whether an answer the landing rests on is still on its way. A failed
 * preferences, menu or review read is not waited on: Content then opens the
 * first item, as it does for a person with no kept list.
 */
function stillAsking(answers: {
  collections: ReturnType<typeof useEveryListedCollection>;
  singles: ReturnType<typeof useSidebarSingleList>;
  content: ReturnType<typeof useCurrentUserPermissions>["content"];
  groups: ReadState;
  preferences: ReadState;
  waiting: ReadState;
  changeAwaitingAnswer: boolean;
  menusPending: boolean;
}): boolean {
  return (
    answers.collections.isLoading ||
    !answers.singles.isComplete ||
    answers.content.isLoading ||
    // An answer not yet in, or one for another language kept on screen while
    // this one's is asked: it grants nothing, which would read as nothing to open.
    !answers.content.hasAnswer ||
    onItsWay(answers.groups) ||
    onItsWay(answers.preferences) ||
    // A change made before the first read answered lets that read go, which
    // reads as a failure; the change's answer, or the read after its refusal,
    // brings the person's preferences, so it is waited for. Once neither
    // brought one, Content opens the first item.
    answers.changeAwaitingAnswer ||
    onItsWay(answers.waiting) ||
    // The admin's metadata, and which menu an address opens in: settled
    // without them, a builder Single would land on its form, or Content would
    // open a screen of another menu. A failed read ends its wait, as above.
    answers.menusPending
  );
}

/**
 * The landing as the page has it. Where it reached a plugin's item before the
 * permission list answered, it waits for that answer; where that read failed,
 * it says it cannot tell, with a retry, rather than that there is nothing.
 */
function settledOrAsking(
  landing: ContentLanding,
  permissionList: { retrying: boolean; error: Error | null },
  retry: () => void
): ContentLandingState {
  if (landing.kind !== "unknown") return { status: "settled", landing };
  // A failure kept while the list is asked again is not yet the answer.
  const permissionsError = permissionList.retrying
    ? null
    : permissionList.error;
  // The pins are read just after the first render, and a kept Scheduled View
  // is asked about only while the permission read has not failed: waited
  // for, never failed.
  if (
    landing.on === "pins" ||
    landing.on === "scheduled" ||
    permissionsError === null
  ) {
    return { status: "pending" };
  }
  return {
    status: "failed",
    failure: {
      title: "Couldn't check your access",
      description:
        "The admin couldn't load what you may open in plugins, so it can't tell where Content opens.",
      error: permissionsError,
      retry,
    },
  };
}

/** Whether both kinds' stored pins have been read. */
function pinsRead(
  collectionPins: ReturnType<typeof useSidebarCollectionPins>,
  singles: ReturnType<typeof useSidebarSingleList>
): boolean {
  return collectionPins.isLoaded && singles.pinsLoaded;
}

/** Whether "Waiting for my review" is offered to this reader. */
function reviewsOfferedIn(
  waiting: ReturnType<typeof useWaitingScope>
): boolean {
  return waiting.data?.reviews === true;
}

/**
 * The kept last list, from an answer of the server's drawn for this session
 * only; `null` before one, so neither the device's copy nor a change drawn on
 * it says where Content opens.
 */
function keptLastList(
  preferences: ReturnType<typeof useMyPreferences>,
  answerDrawn: boolean
): string | null {
  if (!preferences.isSuccess || !answerDrawn) return null;
  return preferences.data.contentLastList ?? null;
}

/**
 * Whether it is known if the reader may open Scheduled: once the permission
 * list has given an answer, or its read has failed and is not being asked
 * again. A kept Scheduled View then falls back as for a reader of no
 * releases, rather than waiting for ever.
 */
function scheduledAnswerKnown(permissions: {
  hasAnswer: boolean;
  error: unknown;
  retrying: boolean;
}): boolean {
  return (
    permissions.hasAnswer ||
    (permissions.error !== null && !permissions.retrying)
  );
}

/**
 * The Content menu's headings as read, or none when the read failed: a failed
 * menu read is not waited on, so the landing is then decided with no headings.
 */
function menuGroupsOf(
  groups: ReturnType<typeof useContentMenuGroups>
): NonNullable<ReturnType<typeof useContentMenuGroups>["data"]> {
  return groups.data ?? [];
}

/** Where a Single opens, by the rule its link in the panel is drawn with. */
function singleAddress(
  addressOf: ReturnType<typeof useDocumentAddress>,
  singles: ReturnType<typeof useSidebarSingleList>
): (slug: string) => string {
  return slug => {
    const single = singles.items.find(each => each.slug === slug);
    return addressOf(
      { kind: "single", slug },
      single === undefined ? undefined : { collection: single }
    );
  };
}

/**
 * The plugin menu items placed under Collections or Singles that open in the
 * admin, by their links in the panel's order. A link outside it (an absolute
 * or protocol-relative URL) is left out: a click on Content never takes the
 * reader off the admin, and its forward would read such a link as an admin path.
 * The branding is read here, so a site whose branding has not loaded counts
 * as one with no plugin items.
 */
function pluginMenuHrefs(
  branding: ReturnType<typeof useBranding>,
  hasPermission: Parameters<typeof resolveVisibleMenuItems>[1]
): string[] {
  const plugins = branding?.plugins;
  const items = [
    ...resolveVisibleMenuItems(plugins, hasPermission, "collections"),
    ...resolveVisibleMenuItems(plugins, hasPermission, "singles"),
  ];
  // Each link as the panel draws it: a branch's children, never the branch's
  // own address, which the panel offers as no link. A branch whose first
  // child links out may still have one that opens in the admin.
  return menuLinks(items).filter(link => !isExternalHref(link));
}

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
  // The reader's pins as the panel draws them under Pinned, oldest first,
  // from the same lists: the panel's first item is the oldest of them.
  const pinned = usePinnedItems({
    collections: collections.items,
    singles: singles.items,
  });
  const {
    content,
    capabilities,
    retry,
    hasPermission,
    hasAnswer: permissionsAnswered,
    retrying,
    error,
  } = useCurrentUserPermissions();
  const branding = useBranding();
  // Where a Single opens, by the rule its link in the panel is drawn with.
  const addressOf = useDocumentAddress();
  const preferences = useMyPreferences();
  const answerDrawn = useHasDrawnAnAnswer();
  const changeAwaitingAnswer = useChangeAwaitingAnswer();
  const waiting = useWaitingScope();
  const menus = useStaysInContent();

  const failure = failureOf({ content, retry, collections, singles });
  if (failure !== null) return { status: "failed", failure };
  const asking = stillAsking({
    collections,
    singles,
    content,
    groups,
    preferences,
    waiting,
    changeAwaitingAnswer,
    menusPending: menus.isPending,
  });
  if (asking) return { status: "pending" };

  return settledOrAsking(
    contentLanding({
      // Read only from an answer the server gave for this session.
      lastList: keptLastList(preferences, answerDrawn),
      groups: menuGroupsOf(groups),
      lists: { collections: collections.items, singles: singles.items },
      // The lists are already narrowed to what the reader may read.
      available: { collections: true, singles: true },
      reviewsOffered: reviewsOfferedIn(waiting),
      // The admin's one releases capability, as the panel offers Scheduled by it.
      scheduledOffered: capabilities.canViewReleases,
      scheduledKnown: scheduledAnswerKnown({
        hasAnswer: permissionsAnswered,
        error,
        retrying,
      }),
      pinned,
      leaving,
      singleHref: singleAddress(addressOf, singles),
      pluginItemHrefs: pluginMenuHrefs(branding, hasPermission),
      pluginItemsKnown: permissionsAnswered,
      pinsKnown: pinsRead(collectionPins, singles),
      staysInContent: menus.staysInContent,
    }),
    { retrying, error },
    retry
  );
}
