"use client";

/**
 * The editor's Pages panel: the site's pages, a group per collection they
 * belong to (Pages, Posts, ...), each with its own count and its own "Show
 * more", with search, and the ways to open, add, duplicate, rename and delete
 * them without leaving the editor.
 *
 * "New page" always makes a page in the plugin's own Pages collection. Another
 * collection's entries, such as posts, are made in Content, where every field
 * they need is filled in: its group links to its list there.
 *
 * Reads and writes go through the plugin's page routes, which act as the
 * author asking, so what is listed and what may be changed are core's to
 * decide. Opening a page goes through `navigateTo`, where the admin's
 * unsaved-changes guard asks first.
 *
 * @module pages-panel
 */

import { GroupToggle } from "@nextlyhq/builder/shell";
import {
  apiErrorMessage,
  navigateTo,
  readPluginRoute,
  useCurrentUserId,
  useDocumentField,
  useDocumentIdentity,
  useDocumentActions,
  useDocumentStatus,
  validationIssues,
  type DocumentAction,
} from "@nextlyhq/plugin-sdk/admin";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  toast,
} from "@nextlyhq/ui";
import {
  ArrowUpRight,
  FileText,
  House,
  MoreHorizontal,
  Plus,
  Search,
} from "lucide-react";
import * as React from "react";

import {
  HOME_PAGE_CHOSEN,
  HOME_PAGE_DELETE_HINT,
  HOME_PAGE_PUBLISH_FIRST_HINT,
  HOMEPAGE_BADGE,
  SET_AS_HOMEPAGE,
  SET_HOMEPAGE_ACTION,
  setHomepageText,
  setHomepageTitle,
} from "../../../home-page/words";
import { PAGE_BUILDER_PLUGIN_NAME } from "../../../library-contract";
import {
  pagesSearchPath,
  PAGES_SEARCH_LIMIT_MAX,
  type PageItem,
  type PageReference,
  type PagesSearchCollection,
  type PagesSearchResponse,
} from "../../../pages-search-contract";
import {
  useHomePage,
  useSetHomePage,
  type HomePageState,
} from "../../home-page-client";
import { useNewPageDialog } from "../../new-page/new-page-dialog";
import { deletePage, duplicatePage, renamePage } from "../../pages-client";
import { navigateWithin } from "../../plain-click";
import { DeletePageDialog } from "../delete-page-dialog";
import { builderAddress, collectionListPath } from "../mount/builder-address";
import { pagesFoldsStoreFor } from "../mount/editor-preference-stores";
import { useGroupFolds } from "../shared/group-folds";
import { RenameField } from "../shared/rename-field";
import { whenDrawn } from "../shared/when-drawn";

import {
  CollectionTemplatesGroup,
  TEMPLATES_GROUP,
} from "./collection-templates-group";
import { newPageOf, PagesEmpty } from "./pages-empty";

/** How long typing must pause before the list is searched. */
const SEARCH_DEBOUNCE_MS = 150;

/**
 * The Pages group's key in the panel's fold memory, kept from when it was the
 * panel's one group, so an author's fold of it holds.
 */
const PAGES_GROUP = "pages";

/** Another collection's group's key in the panel's fold memory. */
function foldKeyOf(group: PagesGroup): string {
  return group.primary ? PAGES_GROUP : `${PAGES_GROUP}:${group.collection}`;
}

/** What each state chip says. A plainly published page shows none. */
const STATE_WORDS: Readonly<Record<NonNullable<PageItem["state"]>, string>> = {
  draft: "Draft",
  changed: "Changed",
  scheduled: "Scheduled",
};

/** The Pages panel as the editor mounts it, and its request to open Settings. */
export interface PagesPanelMount {
  /** Draws the panel. */
  /** Draws the panel; `unsavedWork` is whether the editor holds unsaved work. */
  renderPagesPanel: (state: { unsavedWork: boolean }) => React.ReactNode;
  /** Sent to the shell, which opens Settings once per new count. */
  settingsRequest: { readonly count: number } | undefined;
  /** Asks the shell to open Settings, as a row's "Settings" does. */
  openSettings: () => void;
  /** The page being edited, or null before it has been saved. */
  currentPage: PageReference | null;
  /**
   * Asks the panel to show its Collection templates: the group unfolded,
   * brought into view and its heading focused, as the command search's
   * "Collection templates" leads there.
   */
  revealTemplates: () => void;
}

/**
 * The Pages panel's mount: the page being edited, and the Settings request a
 * row's "Settings" sends. A page opened from another page's "Settings" arrives
 * with `settings=1` in its address, and opens with Settings up.
 */
export function usePagesPanel(
  /** Whether the document being edited is a page, not a component or pattern. */
  editingPage: boolean
): PagesPanelMount {
  const identity = useDocumentIdentity();
  const collection =
    editingPage && identity?.kind === "collection" ? identity.slug : undefined;
  const documentId =
    collection === undefined ? undefined : identity?.documentId;
  // One object while it names the same page: the page checks, the provided
  // checks and the doubled-header notice are each read again when it changes,
  // and a new one each render ran every page check on every click and key.
  const currentPage = React.useMemo(
    (): PageReference | null =>
      collection !== undefined && documentId !== undefined
        ? { collection, id: documentId }
        : null,
    [collection, documentId]
  );
  const [settingsRequest, setSettingsRequest] = React.useState<
    { readonly count: number } | undefined
  >(() => (arrivedForSettings() ? { count: 1 } : undefined));
  const openSettings = React.useCallback(
    () => setSettingsRequest(earlier => ({ count: (earlier?.count ?? 0) + 1 })),
    []
  );
  // Each request to show Collection templates, counted; the last one met is
  // kept here, so a panel opened again later does not take an old request as
  // new.
  const [templatesRequest, setTemplatesRequest] = React.useState(0);
  const templatesMet = React.useRef(0);
  const revealTemplates = React.useCallback(
    () => setTemplatesRequest(count => count + 1),
    []
  );
  return {
    currentPage,
    settingsRequest,
    openSettings,
    revealTemplates,
    renderPagesPanel: ({ unsavedWork }) => (
      <PagesPanel
        current={currentPage}
        unsavedWork={unsavedWork}
        onOpenSettings={openSettings}
        reveals={{
          templates: { count: templatesRequest, met: templatesMet },
        }}
      />
    ),
  };
}

/** A request to show one group, counted, and the last count met. */
type RevealRequest =
  | { readonly count: number; readonly met: { current: number } }
  | undefined;

/**
 * Meets a request to show one group once: the group unfolded (an author's
 * own fold gives way to their asking for it), then `show` brings it into
 * view. A panel opened again later replays no request it has met.
 */
function useRevealGroup(
  reveal: RevealRequest,
  folds: ReturnType<typeof useGroupFolds>,
  group: string,
  show: () => void
): void {
  const count = reveal?.count ?? 0;
  // The latest `show`, so a new function each render asks nothing again.
  const latest = React.useRef(show);
  latest.current = show;
  React.useEffect(() => {
    if (reveal === undefined || count === 0 || reveal.met.current === count) {
      return;
    }
    reveal.met.current = count;
    if (folds.folded.has(group)) folds.onFold(group, false);
    latest.current();
  }, [count, reveal, folds, group]);
}

/**
 * The panel's reveal of Collection templates (the command search's "Go
 * to"): scrolled to and its heading focused once drawn, which is once its
 * read lands, so a keyboard author lands on it.
 */
function usePanelReveals(
  reveals: PagesPanelProps["reveals"],
  folds: ReturnType<typeof useGroupFolds>
): void {
  useRevealGroup(reveals?.templates, folds, TEMPLATES_GROUP, () => {
    // Not stopped when the folds change, since the unfold changes them; a
    // panel gone has no group, so the look finds nothing and stops.
    whenDrawn(
      () =>
        document.querySelector<HTMLElement>(
          `[data-pages-group="${TEMPLATES_GROUP}"]`
        ),
      group => {
        group.scrollIntoView({ block: "start" });
        group.querySelector<HTMLElement>("button")?.focus();
      }
    );
  });
}

/** Whether this page was opened from another page's "Settings". */
function arrivedForSettings(): boolean {
  if (typeof window === "undefined") return false;
  return new URL(window.location.href).searchParams.get("settings") === "1";
}

interface PagesPanelProps {
  /** The page being edited, so its row is marked and its actions act here. */
  current: PageReference | null;
  /** Whether the editor holds work not yet saved. */
  unsavedWork: boolean;
  /** Opens this page's Settings dialog. */
  onOpenSettings: () => void;
  /** Requests to show Collection templates, and the last one met. */
  reveals?: {
    readonly templates?: RevealRequest;
  };
}

function PagesPanel({
  current,
  unsavedWork,
  onOpenSettings,
  reveals,
}: PagesPanelProps): React.JSX.Element {
  const [query, setQuery] = React.useState("");
  const list = usePagesList(query);
  // The page being edited, as the editor knows it now: a save since the list
  // was read can have given it unpublished changes the list doesn't show.
  const liveStatus = useDocumentStatus();
  const [deleting, setDeleting] = React.useState<PageItem | null>(null);
  const [homing, setHoming] = React.useState<PageItem | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  // Which page is the homepage, pinned first with a house, and whether the
  // site lets an author set it (not where its code serves `/`).
  const home = homeFacts(useHomePage());

  const act = useActions({
    current,
    list,
    onOpenSettings,
    report: setProblem,
  });
  // The groups' folds, kept per author, as the Design panel's are.
  const userId = useCurrentUserId();
  const foldStore = React.useMemo(() => pagesFoldsStoreFor(userId), [userId]);
  const folds = useGroupFolds(foldStore);
  usePanelReveals(reveals, folds);
  // What the document open here is called: said by the New page dialog.
  const onScreenTitle = useOnScreenTitle(list, current);
  const newPage = useNewPageDialog({ unsavedWork, title: onScreenTitle });

  return (
    // In the builder's panel text; the surface is the panel region's own.
    // The panel scrolls as one, so every group stays reachable however long
    // the one above it is.
    <div className="nx-pb-pages">
      <div className="nx-pb-pages__head">
        <h2 className="nx-pb-pages__title">Pages</h2>
        <NewPageButton
          // Always the plugin's own Pages, whatever is open: a post open
          // here still makes a page, as the button says.
          collection={list.newPageCollection}
          onOpen={newPage.open}
        />
      </div>
      <label className="nx-pb-pages__search">
        <span className="nx-sr-only">Search pages</span>
        <Search aria-hidden="true" className="nx-pb-pages__search-icon" />
        <Input
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder="Search pages"
          className="nx-pb-pages__search-input"
        />
      </label>
      {problem === null ? null : (
        <p role="alert" className="nx-pb-pages__problem">
          {problem}
        </p>
      )}
      <PageGroups
        list={list}
        query={query}
        folds={folds}
        current={current}
        unsavedWork={unsavedWork}
        liveStatus={liveStatus}
        home={home}
        actions={{ ...act, remove: setDeleting, setHome: setHoming }}
        onNewPage={newPageOf(list.newPageCollection, newPage.open)}
      />
      <CollectionTemplatesGroup folds={folds} />
      {newPage.dialog}
      <RowQuestions
        homing={homing}
        deleting={deleting}
        homeTitle={home.title}
        onHoming={setHoming}
        onDeleting={setDeleting}
        act={act}
      />
    </div>
  );
}

/**
 * One group of the panel: a page collection, its rows read so far, its own
 * count, and where its next rows start.
 */
interface PagesGroup {
  readonly collection: string;
  /** What its heading says: the collection's plural name, else its name. */
  readonly label: string;
  /** Whether it is the plugin's own Pages, which "New page" makes pages in. */
  readonly primary: boolean;
  /** How many of its pages match, as the search counts them. */
  readonly total: number;
  readonly items: readonly PageItem[];
  /** The cursor its next rows are read from, while it has more. */
  readonly next: string | undefined;
  /** Whether its own next rows are being read, or failed to be. */
  readonly state: "ready" | "loading" | "failed";
}

/** Where the list stands, and the ways to change it. */
interface PagesList {
  readonly groups: readonly PagesGroup[];
  /** Every row read so far, across the groups. */
  readonly items: readonly PageItem[];
  /** The collection "New page" makes a page in, once the search named it. */
  readonly newPageCollection: string | undefined;
  readonly state: "loading" | "ready" | "failed";
  /** Reads one group's next rows. */
  readonly loadMore: (collection: string) => void;
  readonly reload: () => void;
}

/** An answer as the contract promises it, with each collection named. */
function isListAnswer(
  body: PagesSearchResponse | undefined
): body is PagesSearchResponse & {
  meta: { collections: readonly PagesSearchCollection[] };
} {
  return (
    body !== undefined &&
    Array.isArray(body.items) &&
    Array.isArray(body.meta?.collections)
  );
}

/**
 * The groups of one answer across every collection: each collection it
 * names, its rows in that answer, and its count; one with more rows goes on
 * from the answer's cursor, which holds where each collection stopped.
 */
function groupsOfAnswer(
  body: PagesSearchResponse & {
    meta: { collections: readonly PagesSearchCollection[] };
  }
): PagesGroup[] {
  return body.meta.collections.map(collection => ({
    collection: collection.slug,
    label: collection.pluralLabel ?? collection.label,
    primary: collection.primary === true,
    total: collection.total,
    items: body.items.filter(item => item.collection === collection.slug),
    next: collection.hasNext ? body.meta.nextBefore : undefined,
    state: "ready",
  }));
}

/** The groups on screen, with the search they were read for. */
interface ShownGroups {
  readonly query: string;
  readonly groups: readonly PagesGroup[];
}

/** No groups, one array, so drawing it again changes nothing. */
const NO_GROUPS: readonly PagesGroup[] = [];

/**
 * The pages for a search, a group per page collection, each read in pages
 * of the route's largest size and each going on by itself.
 *
 * The first read is across every collection, which names each one and its
 * count. A group that answer left with no rows but more to come reads its
 * own at once, so every group shows its first rows; later, each group's
 * "Show more" reads only its own collection, from where it stopped.
 *
 * A newer search abandons every read before it, so an answer never lands
 * under a search it was not for.
 */
function usePagesList(query: string): PagesList {
  // The groups on screen, with the search they were read for: rows for
  // another search are never shown, worked out while drawing rather than
  // cleared as each key is typed.
  const [shown, setShown] = React.useState<ShownGroups>({
    query,
    groups: NO_GROUPS,
  });
  const [state, setState] = React.useState<PagesList["state"]>("loading");
  const [generation, setGeneration] = React.useState(0);
  const [newPageCollection, setNewPageCollection] = React.useState<
    string | undefined
  >(undefined);
  const reading = React.useRef(new Set<AbortController>());
  // Which first answer the groups on screen came from, counted: a group's
  // read started under an earlier one (a "Show more" pressed while the list
  // reads again after a rename) is dropped, since its cursor is that answer's.
  const shownAnswer = React.useRef(0);
  const abandon = React.useCallback(() => {
    for (const controller of reading.current) controller.abort();
    reading.current.clear();
  }, []);

  /** One read of the search, across every collection or of one. */
  const ask = React.useCallback(
    (scope: { collection?: string; before?: string }) => {
      const controller = new AbortController();
      reading.current.add(controller);
      const answer = readPluginRoute<PagesSearchResponse>({
        plugin: PAGE_BUILDER_PLUGIN_NAME,
        path: pagesSearchPath({
          q: query.trim(),
          limit: PAGES_SEARCH_LIMIT_MAX,
          // Each collection's pages together, the plugin's own Pages first,
          // as the panel groups them.
          order: "collection",
          ...scope,
        }),
        signal: controller.signal,
      }).finally(() => reading.current.delete(controller));
      return { signal: controller.signal, answer };
    },
    [query]
  );

  const setGroup = React.useCallback(
    (collection: string, change: (group: PagesGroup) => PagesGroup) =>
      setShown(earlier => ({
        ...earlier,
        groups: earlier.groups.map(group =>
          group.collection === collection ? change(group) : group
        ),
      })),
    []
  );

  const readGroup = React.useCallback(
    (collection: string, before: string | undefined) => {
      setGroup(collection, group => ({ ...group, state: "loading" }));
      const under = shownAnswer.current;
      const { signal, answer } = ask({
        collection,
        ...(before === undefined ? {} : { before }),
      });
      const stale = () => signal.aborted || shownAnswer.current !== under;
      const failed = () =>
        setGroup(collection, group => ({ ...group, state: "failed" }));
      answer
        .then(body => {
          if (stale()) return;
          if (!isListAnswer(body)) {
            failed();
            return;
          }
          // The count stays the first answer's: a later page counts every
          // row behind its cursor, the ones withheld from this author too.
          setGroup(collection, group => ({
            ...group,
            items: [
              ...group.items,
              ...body.items.filter(item => item.collection === collection),
            ],
            next: body.meta.hasNext ? body.meta.nextBefore : undefined,
            state: "ready",
          }));
        })
        .catch(() => {
          if (!stale()) failed();
        });
    },
    [ask, setGroup]
  );

  // Rows for another search are retired the moment the search changes, not
  // when the new answer lands: until then they would be acted on under it.
  // Retired while drawing (below), so typing changes no state: clearing them
  // from this effect on every key left an update waiting after each key's
  // drawing, and keys typed faster than React gets a turn between them piled
  // those up until React refused the next key's update as a runaway loop
  // ("Maximum update depth exceeded"), and the search lost that key. They go
  // from state here, once the pause is over and this search's read starts.
  React.useEffect(() => {
    const timer = setTimeout(() => {
      abandon();
      setShown(earlier =>
        earlier.query === query ? earlier : { query, groups: NO_GROUPS }
      );
      setState("loading");
      const { signal, answer } = ask({});
      answer
        .then(body => {
          if (signal.aborted) return;
          // An answer that is not the list the contract promises is a
          // failure, not an empty site.
          if (!isListAnswer(body)) {
            setState("failed");
            return;
          }
          const read = groupsOfAnswer(body);
          shownAnswer.current += 1;
          setShown({ query, groups: read });
          setState("ready");
          // The plugin's own Pages, named whatever the search: kept from the
          // first answer, so the button never moves as the author types.
          const pages = read.find(group => group.primary)?.collection;
          if (pages !== undefined) {
            setNewPageCollection(earlier => earlier ?? pages);
          }
          for (const group of read) {
            if (group.items.length === 0 && group.next !== undefined) {
              readGroup(group.collection, group.next);
            }
          }
        })
        .catch(() => {
          if (!signal.aborted) setState("failed");
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      abandon();
    };
  }, [ask, abandon, readGroup, generation, query]);

  // What is on screen belongs to this search, or nothing does yet.
  const current = shown.query === query;
  const groups = current ? shown.groups : NO_GROUPS;
  const items = React.useMemo(
    () => groups.flatMap(group => group.items),
    [groups]
  );
  return {
    groups,
    items,
    newPageCollection,
    state: current ? state : "loading",
    loadMore: collection =>
      readGroup(
        collection,
        groups.find(group => group.collection === collection)?.next
      ),
    reload: () => setGeneration(count => count + 1),
  };
}

/** What a row's menu can do. */
interface RowActions {
  open: (page: PageItem) => void;
  /**
   * Renames the page; answers the words a refused title was refused with,
   * for the field to say, or undefined.
   */
  rename: (page: PageItem, title: string) => Promise<string | undefined>;
  duplicate: (page: PageItem) => Promise<void>;
  settings: (page: PageItem) => void;
  remove: (page: PageItem) => void;
  /** Asks to set the page as the homepage. */
  setHome: (page: PageItem) => void;
}

/** What the panel knows about the site's homepage. */
interface HomeFacts {
  /** The homepage, by collection and id, or null while there is none. */
  readonly page: PageReference | null;
  /** Its title, for the question that replaces it. */
  readonly title: string | null;
  /** Whether an author may set the homepage here. */
  readonly settable: boolean;
  /** The collection the homepage is chosen from, once read. */
  readonly pages: string | null;
}

/** The panel's reading of the homepage read: nothing until it answers. */
function homeFacts(home: HomePageState): HomeFacts {
  if (home.state !== "ready") {
    return { page: null, title: null, settable: false, pages: null };
  }
  const page = home.page;
  return {
    page: page === null ? null : { collection: page.collection, id: page.id },
    title: page === null ? null : page.title.trim() || "Untitled",
    settable: home.mode === "pages",
    pages: home.pages,
  };
}

/** Whether `page` is the homepage. */
function isHome(page: PageReference, home: HomeFacts): boolean {
  return (
    home.page !== null &&
    page.collection === home.page.collection &&
    page.id === home.page.id
  );
}

/** The document action that deletes the open page. */
const DELETE_ACTION = "delete";

/** The panel's actions, each reporting a refusal in plain words. */
function useActions({
  current,
  list,
  onOpenSettings,
  report,
}: {
  current: PageReference | null;
  list: PagesList;
  onOpenSettings: () => void;
  report: (problem: string | null) => void;
}): Omit<RowActions, "remove" | "setHome"> & {
  remove: (page: PageItem) => Promise<void>;
  setHome: (page: PageItem) => Promise<void>;
} {
  // The open page's own actions, which its Delete runs through.
  const documentActions = useDocumentActions();
  // The route's own reason where it refuses, as the other actions report.
  const setHomePage = useSetHomePage(error =>
    report(`Couldn't set the homepage. ${apiErrorMessage(error, "")}`.trim())
  );
  const attempt = async (what: string, work: () => Promise<void>) => {
    report(null);
    try {
      await work();
    } catch (error) {
      // The route's own reason where it gives one (a validation issue's
      // words), not only the envelope's generic message.
      report(`Couldn't ${what}. ${apiErrorMessage(error, "")}`.trim());
    }
  };
  return {
    open: page => openPage(page),
    settings: page =>
      isCurrent(page, current) ? onOpenSettings() : openPage(page, true),
    rename: async (page, title) => {
      report(null);
      try {
        await renamePage(page, title);
        list.reload();
        return undefined;
      } catch (error) {
        // A refused title is said on the field being typed in; anything
        // else, as the other actions report it.
        const onTitle = validationIssues(error).find(
          issue => issue.path === "title"
        )?.message;
        if (onTitle !== undefined) return onTitle;
        report(
          `Couldn't rename "${page.title}". ${apiErrorMessage(error, "")}`.trim()
        );
        return undefined;
      }
    },
    duplicate: page =>
      attempt(`duplicate "${page.title}"`, async () => {
        openPage(await duplicatePage(page));
      }),
    // The open page is deleted as the editor's own Delete deletes it, with
    // its permission, holds and plugin overrides, and the editor then leaves
    // for the list; any other page by its row.
    remove: page =>
      isCurrent(page, current) && documentActions !== null
        ? attempt(`delete "${page.title}"`, async () => {
            const outcome = await documentActions.run(DELETE_ACTION);
            if (!outcome.ok && outcome.reason !== "cancelled") {
              throw new Error(outcome.message);
            }
          })
        : attempt(`delete "${page.title}"`, async () => {
            await deletePage(page);
            list.reload();
          }),
    setHome: page =>
      attempt(`set "${page.title}" as the homepage`, async () => {
        // Undefined is a refusal, reported as the write fails.
        if ((await setHomePage(page.id)) !== undefined) {
          toast.success(HOME_PAGE_CHOSEN);
        }
      }),
  };
}

/**
 * The page on screen's title, as its form holds it now: what the question
 * about its unsaved work names it by. Its row's title where the form has no
 * text title, and a plain "this page" where neither is known.
 */
function useOnScreenTitle(
  list: PagesList,
  current: PageReference | null
): string {
  const typed = useDocumentField(PAGE_TITLE_FIELD)?.value;
  if (typeof typed === "string" && typed.trim() !== "") return typed.trim();
  const listed = list.items.find(item => isCurrent(item, current))?.title;
  return listed === undefined || listed === "" ? "this page" : listed;
}

/** The field a page's title is held in on its form. */
const PAGE_TITLE_FIELD = "title";

/** Whether this row is the page being edited. */
function isCurrent(
  page: PageReference,
  current: PageReference | null
): boolean {
  return (
    current !== null &&
    page.collection === current.collection &&
    page.id === current.id
  );
}

/**
 * Opens a page in the editor, where the admin's guard asks first if work
 * would be lost. With `settings`, it opens with its Settings dialog up.
 */
function openPage(
  page: Pick<PageItem, "collection" | "id" | "field">,
  settings = false
): void {
  const address = builderAddress(
    { kind: "collection", slug: page.collection, documentId: page.id },
    page.field
  );
  if ("href" in address) {
    navigateTo(settings ? `${address.href}&settings=1` : address.href);
  }
}

/** The list itself: a group per page collection, or what it says when it has none. */
function PageGroups({
  list,
  query,
  folds,
  ...rowProps
}: {
  list: PagesList;
  query: string;
  folds: ReturnType<typeof useGroupFolds>;
} & Omit<
  React.ComponentProps<typeof PageGroup>,
  "group" | "open" | "onToggle" | "onMore"
>): React.JSX.Element | null {
  if (list.state === "failed") {
    return (
      <div className="nx-pb-pages__failed">
        <p>Couldn&rsquo;t load the pages.</p>
        <Button type="button" size="sm" variant="outline" onClick={list.reload}>
          Retry
        </Button>
      </div>
    );
  }
  if (list.state === "loading" && list.groups.length === 0) return null;
  const searching = query.trim() !== "";
  // A group shows while it has pages this author can open (or, searching,
  // ones that match). With no search, the site's Pages shows however empty,
  // under New page; another collection with none draws nothing, since its
  // entries are made in Content and an empty group is only noise.
  const shown = list.groups.filter(
    group =>
      group.total > 0 || group.items.length > 0 || (group.primary && !searching)
  );
  if (shown.length === 0 && list.state === "ready") {
    return searching ? (
      <p className="nx-pb-pages__empty">{`No pages match "${query.trim()}".`}</p>
    ) : (
      <PagesEmpty onNewPage={rowProps.onNewPage} />
    );
  }
  return (
    <>
      {shown.map(group => {
        const key = foldKeyOf(group);
        const open = !folds.folded.has(key);
        return (
          <PageGroup
            key={group.collection}
            group={group}
            open={open}
            onToggle={() => folds.onFold(key, open)}
            onMore={() => list.loadMore(group.collection)}
            {...rowProps}
          />
        );
      })}
    </>
  );
}

/**
 * One collection's group: its heading with its own count, folding as the
 * panel's other groups do; another collection's link to its list in
 * Content, where its entries are made; and its rows, with "Show more" while
 * it has more.
 */
function PageGroup({
  group,
  open,
  onToggle,
  onMore,
  current,
  unsavedWork,
  liveStatus,
  home,
  actions,
  onNewPage,
}: {
  group: PagesGroup;
  open: boolean;
  onToggle: () => void;
  onMore: () => void;
  current: PageReference | null;
  unsavedWork: boolean;
  liveStatus: LiveStatus;
  home: HomeFacts;
  actions: RowActions;
  /** New page, for the empty Pages group's button; absent, no button. */
  onNewPage: (() => void) | undefined;
}): React.JSX.Element {
  const items = group.primary ? homeFirst(group.items, home) : group.items;
  const noun = lowerLabel(group.label);
  return (
    <section aria-label={group.label} className="nx-pb-pages__group">
      <div className="nx-pb-pages__group-head">
        <GroupToggle
          heading={group.label}
          count={group.total}
          open={open}
          onToggle={onToggle}
        />
        {group.primary ? null : (
          <ContentLink collection={group.collection} noun={noun} />
        )}
      </div>
      {open ? (
        <>
          {group.primary && items.length === 0 && group.next === undefined ? (
            <PagesEmpty onNewPage={onNewPage} />
          ) : null}
          {items.length === 0 ? null : (
            <ul className="nx-pb-pages__list">
              {items.map(page => (
                <PageRow
                  key={`${page.collection}:${page.id}`}
                  page={page}
                  editing={isCurrent(page, current)}
                  unsavedWork={unsavedWork}
                  liveStatus={liveStatus}
                  home={isHome(page, home)}
                  // The homepage is chosen among the Pages collection's own
                  // pages: another collection's entry listed here is not one.
                  homeSettable={home.settable && page.collection === home.pages}
                  actions={actions}
                />
              ))}
            </ul>
          )}
          <GroupMore group={group} noun={noun} onMore={onMore} />
        </>
      ) : null}
    </section>
  );
}

/** A group's "Show more" while it has more, or why its next rows did not come. */
function GroupMore({
  group,
  noun,
  onMore,
}: {
  group: PagesGroup;
  noun: string;
  onMore: () => void;
}): React.JSX.Element | null {
  if (group.state === "failed") {
    return (
      <div className="nx-pb-pages__failed">
        <p>{`Couldn’t load the ${noun}.`}</p>
        <Button type="button" size="sm" variant="outline" onClick={onMore}>
          Retry
        </Button>
      </div>
    );
  }
  if (group.next === undefined) return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="nx-pb-pages__more"
      onClick={onMore}
      disabled={group.state === "loading"}
    >
      {`Show more ${noun}`}
    </Button>
  );
}

/**
 * The link from another collection's group to its list in Content, where a
 * new entry is made with every field it needs: a post needs more than the
 * title "New page" asks for. A real link, so it opens in a new tab like any;
 * a plain click moves within the admin, where unsaved work asks first.
 */
function ContentLink({
  collection,
  noun,
}: {
  collection: string;
  noun: string;
}): React.JSX.Element {
  const href = collectionListPath(collection);
  return (
    <a
      href={href}
      className="nx-pb-pages__content-link"
      {...navigateWithin(href, navigateTo)}
    >
      {`Make new ${noun} in Content`}
      <ArrowUpRight aria-hidden="true" className="nx-pb-pages__content-icon" />
    </a>
  );
}

/**
 * A collection's name as it reads inside a sentence: each word lower-cased,
 * except one that is capitalised past its first letter (an acronym such as
 * "FAQs"), which keeps its case.
 */
function lowerLabel(label: string): string {
  return label
    .split(" ")
    .map(word =>
      /\p{Lu}/u.test(word.slice(1)) ? word : word.toLocaleLowerCase()
    )
    .join(" ");
}

/**
 * The pages with the homepage first, as site builders pin it, and the rest in
 * the order the route answered them.
 */
function homeFirst(
  items: readonly PageItem[],
  home: HomeFacts
): readonly PageItem[] {
  const at = items.findIndex(item => isHome(item, home));
  if (at <= 0) return items;
  const page = items[at];
  return page === undefined
    ? items
    : [page, ...items.slice(0, at), ...items.slice(at + 1)];
}

/** A chip in the admin's own status style: a dot and a word, no colour block. */
function Chip({ children }: { children: string }): React.JSX.Element {
  return (
    <span className="nx-pb-pages__chip">
      <span aria-hidden="true" className="nx-pb-pages__chip-dot" />
      {children}
    </span>
  );
}

/** One page: its title, what sets it apart, and its menu. */
function PageRow({
  page,
  editing,
  unsavedWork,
  liveStatus,
  home,
  homeSettable,
  actions,
}: {
  page: PageItem;
  editing: boolean;
  /** Whether the editor holds unsaved work, which only this page's row has. */
  unsavedWork: boolean;
  /** The editor's own status for the page being edited. */
  liveStatus: LiveStatus;
  /** Whether this page is the homepage. */
  home: boolean;
  /** Whether an author may set the homepage on this site. */
  homeSettable: boolean;
  actions: RowActions;
}): React.JSX.Element {
  const [renaming, setRenaming] = React.useState(false);
  const title = page.title.trim() === "" ? "Untitled" : page.title;
  return (
    // The raised surface on the panel's muted one, as Add marks its current
    // tile, so the page being edited stands out in light and dark.
    <li
      className={
        editing
          ? "nx-pb-pages__row nx-pb-pages__row--editing"
          : "nx-pb-pages__row"
      }
    >
      {/* The homepage's house in place of the page icon, named for a
          screen reader, which hears it before the title. */}
      {home ? (
        <House
          role="img"
          aria-label={HOMEPAGE_BADGE}
          className="nx-pb-pages__row-icon"
        />
      ) : (
        <FileText aria-hidden="true" className="nx-pb-pages__row-icon" />
      )}
      {renaming ? (
        <RenameField
          title={page.title}
          limited
          onDone={async next => {
            if (next === null || next === page.title) {
              setRenaming(false);
              return undefined;
            }
            // Open until the rename is taken, so a refusal is said on it.
            const refused = await actions.rename(page, next);
            if (refused === undefined) setRenaming(false);
            return refused;
          }}
        />
      ) : (
        <button
          type="button"
          className="nx-pb-pages__row-open"
          // In the title's own writing direction, so an Urdu title reads
          // right to left in a left-to-right list, its start kept in view.
          dir="auto"
          onClick={() => {
            if (!editing) actions.open(page);
          }}
          aria-current={editing ? "page" : undefined}
        >
          {title}
        </button>
      )}
      {/* Plain words, not a chip: being edited is where the author is, not
          a state of the page beside its status. */}
      {editing ? (
        <span className="nx-pb-pages__row-editing">Editing</span>
      ) : null}
      {page.state === undefined ? null : <Chip>{STATE_WORDS[page.state]}</Chip>}
      <RowMenu
        page={page}
        editing={editing}
        unsavedHere={editing && unsavedWork}
        liveStatus={editing ? liveStatus : null}
        home={home}
        homeSettable={homeSettable}
        actions={actions}
        onRename={() => (editing ? actions.settings(page) : setRenaming(true))}
      />
    </li>
  );
}

/** The editor's status for the document it has open, or null when it has none. */
type LiveStatus = ReturnType<typeof useDocumentStatus>;

/** A row's ⋯ menu, shown when the row is hovered or holds focus. */
function RowMenu({
  page,
  editing,
  unsavedHere,
  liveStatus,
  home,
  homeSettable,
  actions,
  onRename,
}: {
  page: PageItem;
  editing: boolean;
  /** Whether this is the page being edited, with work not yet saved. */
  unsavedHere: boolean;
  /** The editor's status for this page, when it is the one being edited. */
  liveStatus: LiveStatus;
  /** Whether this page is the homepage. */
  home: boolean;
  /** Whether an author may set the homepage on this site. */
  homeSettable: boolean;
  actions: RowActions;
  onRename: () => void;
}): React.JSX.Element {
  // A copy is made from the stored page: a never-published draft as it is,
  // and a published page as published, so newer unpublished changes are left
  // behind; and never from the editor's unsaved work. Said under Duplicate,
  // so the author knows what the copy holds.
  // The page being edited reads the editor's status, which follows a save
  // made since the list was read; every other row reads the list.
  const copiesPublished =
    liveStatus !== null
      ? liveStatus.status === "published" && liveStatus.hasWorkingDraft
      : page.status !== "draft" &&
        (page.state === "changed" || page.pendingChange === true);
  const copyNote = copiesPublished
    ? "Copies the published version, without your unpublished changes."
    : unsavedHere
      ? "Copies the last saved version, without your unsaved changes."
      : null;
  // Rename starts once the menu has CLOSED. Started while it closes, the
  // menu's focus return pulls focus out of the new field, whose blur then
  // ends the rename before anything was typed.
  const renameAfterClose = React.useRef(false);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`More for ${page.title || "Untitled"}`}
          className="nx-pb-pages__row-menu"
        >
          <MoreHorizontal
            aria-hidden="true"
            className="nx-pb-pages__row-menu-icon"
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        // The menu opens outside the panel, so it carries the builder's
        // tokens the noted items' second lines are drawn with.
        className="nx-builder-tokens"
        onCloseAutoFocus={event => {
          if (!renameAfterClose.current) return;
          renameAfterClose.current = false;
          event.preventDefault();
          onRename();
        }}
      >
        {editing ? null : (
          <DropdownMenuItem onSelect={() => actions.open(page)}>
            Open
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={() => {
            renameAfterClose.current = true;
          }}
        >
          Rename
        </DropdownMenuItem>
        {copyNote !== null ? (
          <NotedItem
            note={copyNote}
            onSelect={() => void actions.duplicate(page)}
          >
            Duplicate
          </NotedItem>
        ) : (
          <DropdownMenuItem onSelect={() => void actions.duplicate(page)}>
            Duplicate
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => actions.settings(page)}>
          Settings
        </DropdownMenuItem>
        <SetHomepageItem
          page={page}
          home={home}
          settable={homeSettable}
          onSelect={() => actions.setHome(page)}
        />
        <DropdownMenuSeparator />
        {/* Not the homepage: `/` would be left with nothing to serve, so
            another page is set first. The page being edited only through
            the editor's own Delete, which leaves for the list once it is
            done. */}
        <DeleteItem
          home={home}
          editing={editing}
          onSelect={() => actions.remove(page)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Why a page's Delete is unavailable, or null where it may be chosen. */
function deleteHold(
  home: boolean,
  editing: boolean,
  openDelete: DocumentAction | undefined
): string | null {
  if (home) return HOME_PAGE_DELETE_HINT;
  // The open page is deleted through the editor's own Delete, held for the
  // reason it is held; where the editor offers none, from another page's
  // list, as before.
  if (editing) {
    return openDelete === undefined
      ? "Open another page to delete this one."
      : (openDelete.disabledReason ?? null);
  }
  return null;
}

/** A page's Delete…, unavailable with its reason where it can't be chosen. */
function DeleteItem({
  home,
  editing,
  onSelect,
}: {
  home: boolean;
  editing: boolean;
  onSelect: () => void;
}): React.JSX.Element {
  const openDelete = useDocumentActions()?.actions.find(
    action => action.id === DELETE_ACTION
  );
  const hold = deleteHold(home, editing, openDelete);
  return hold === null ? (
    <DropdownMenuItem variant="destructive" onSelect={onSelect}>
      Delete…
    </DropdownMenuItem>
  ) : (
    <NotedItem unavailable note={hold} variant="destructive">
      Delete…
    </NotedItem>
  );
}

/**
 * "Set as homepage…" on a page's menu: none on the homepage itself or on a
 * site whose code serves `/`, and unavailable, saying why, on a page that has
 * never been published, since only a published page can be the homepage.
 */
function SetHomepageItem({
  page,
  home,
  settable,
  onSelect,
}: {
  page: PageItem;
  home: boolean;
  settable: boolean;
  onSelect: () => void;
}): React.JSX.Element | null {
  if (home || !settable) return null;
  if (page.status === "draft") {
    return (
      <NotedItem unavailable note={HOME_PAGE_PUBLISH_FIRST_HINT}>
        {SET_AS_HOMEPAGE}
      </NotedItem>
    );
  }
  return (
    <DropdownMenuItem onSelect={onSelect}>{SET_AS_HOMEPAGE}</DropdownMenuItem>
  );
}

/**
 * Setting a page as the homepage asks first, naming the page and the
 * homepage it replaces.
 */
function SetHomepageDialog({
  page,
  currentTitle,
  onCancel,
  onConfirm,
}: {
  page: PageItem | null;
  currentTitle: string | null;
  onCancel: () => void;
  onConfirm: (page: PageItem) => void;
}): React.JSX.Element {
  return (
    <AlertDialog
      open={page !== null}
      onOpenChange={open => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {setHomepageTitle(page?.title.trim() || "Untitled")}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {setHomepageText(currentTitle)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              if (page !== null) onConfirm(page);
            }}
          >
            {SET_HOMEPAGE_ACTION}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * A menu item with a note under it: why it can't be used on this page, or
 * what it will do. The note is a muted second line for a pointer user, and the
 * item's description for a keyboard or screen reader user.
 *
 * An unavailable item stays in the arrow-key order, where a `disabled` one is
 * skipped without a word; choosing it does nothing and leaves the menu open.
 */
function NotedItem({
  note,
  unavailable = false,
  variant,
  onSelect,
  children,
}: {
  note: string;
  unavailable?: boolean;
  /** A destructive item keeps its red, as the menu draws it, while highlighted. */
  variant?: React.ComponentProps<typeof DropdownMenuItem>["variant"];
  onSelect?: () => void;
  children: React.ReactNode;
}): React.JSX.Element {
  const noteId = React.useId();
  return (
    <>
      <DropdownMenuItem
        {...(unavailable ? { "aria-disabled": "true" as const } : {})}
        aria-describedby={noteId}
        variant={variant}
        className="nx-pb-pages__noted-item"
        onSelect={event => {
          if (unavailable) event.preventDefault();
          else onSelect?.();
        }}
      >
        <span className="nx-pb-pages__noted-body">
          <span
            className={
              unavailable ? "nx-pb-pages__noted-label--unavailable" : undefined
            }
          >
            {children}
          </span>
          {/* Seen, not read: assistive technology hears the description, so
              the item's name stays the action alone. */}
          <span aria-hidden="true" className="nx-pb-pages__noted-note">
            {note}
          </span>
        </span>
      </DropdownMenuItem>
      {/* Hidden, yet still read as the item's description. */}
      <span id={noteId} hidden>
        {note}
      </span>
    </>
  );
}

/**
 * "New page": opens the New page dialog, which asks for a title and makes
 * the page only when its button is pressed.
 */
function NewPageButton({
  collection,
  onOpen,
}: {
  collection: string | undefined;
  onOpen: (collection: string) => void;
}): React.JSX.Element | null {
  if (collection === undefined) return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={() => onOpen(collection)}
    >
      <Plus aria-hidden="true" className="nx-pb-pages__new-icon" />
      New page
    </Button>
  );
}

/** The questions a row's actions ask first: set as homepage, and delete. */
function RowQuestions({
  homing,
  deleting,
  homeTitle,
  onHoming,
  onDeleting,
  act,
}: {
  homing: PageItem | null;
  deleting: PageItem | null;
  homeTitle: string | null;
  onHoming: (page: PageItem | null) => void;
  onDeleting: (page: PageItem | null) => void;
  act: {
    setHome: (page: PageItem) => Promise<void>;
    remove: (page: PageItem) => Promise<void>;
  };
}): React.JSX.Element {
  return (
    <>
      <SetHomepageDialog
        page={homing}
        currentTitle={homeTitle}
        onCancel={() => onHoming(null)}
        onConfirm={page => {
          onHoming(null);
          void act.setHome(page);
        }}
      />
      <DeletePageDialog
        title={deleting === null ? null : deleting.title}
        onCancel={() => onDeleting(null)}
        onConfirm={() => {
          onDeleting(null);
          if (deleting !== null) void act.remove(deleting);
        }}
      />
    </>
  );
}
