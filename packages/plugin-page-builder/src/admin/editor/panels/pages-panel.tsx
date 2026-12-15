"use client";

/**
 * The editor's Pages panel: the site's pages, grouped by the collection they
 * belong to, with search, and the ways to open, add, duplicate, rename and
 * delete them without leaving the editor.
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
  useDocumentStatus,
  validationIssues,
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
import { FileText, House, MoreHorizontal, Plus, Search } from "lucide-react";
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
  type PagesSearchResponse,
} from "../../../pages-search-contract";
import {
  HEADER_FOOTER_IN_CODE_LINE,
  useHeaderFooterInCode,
} from "../../header-footer-in-code";
import {
  useHomePage,
  useSetHomePage,
  type HomePageState,
} from "../../home-page-client";
import { useNewPageDialog } from "../../new-page/new-page-dialog";
import { deletePage, duplicatePage, renamePage } from "../../pages-client";
import { SITE_HEADER_FOOTER_DOCS_HREF } from "../header-footer/double-header-notice";
import { HeaderFooterGroup } from "../header-footer/header-footer-group";
import { builderAddress } from "../mount/builder-address";
import { pagesFoldsStoreFor } from "../mount/editor-preference-stores";
import { useGroupFolds } from "../shared/group-folds";
import { RenameField } from "../shared/rename-field";
import { whenDrawn } from "../shared/when-drawn";

import {
  CollectionTemplatesGroup,
  TEMPLATES_GROUP,
} from "./collection-templates-group";

/** How long typing must pause before the list is searched. */
const SEARCH_DEBOUNCE_MS = 150;

/** The Pages group's key in the panel's fold memory. */
const PAGES_GROUP = "pages";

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
   * Asks the panel to show its Header & footer sets: the group unfolded and
   * brought into view, as "Manage headers & footers" leads there.
   */
  revealSets: () => void;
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
  editingPage: boolean,
  /** The header & footer set whose own screen this is, by id, if it is one. */
  currentSetId?: string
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
  // Each request to show the sets, counted; the last one met is kept here,
  // so a panel opened again later does not take an old request as new.
  const [revealRequest, setRevealRequest] = React.useState(0);
  const revealsMet = React.useRef(0);
  const revealSets = React.useCallback(
    () => setRevealRequest(count => count + 1),
    []
  );
  // The same, for Collection templates.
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
    revealSets,
    revealTemplates,
    renderPagesPanel: ({ unsavedWork }) => (
      <PagesPanel
        current={currentPage}
        unsavedWork={unsavedWork}
        onOpenSettings={openSettings}
        reveals={{
          sets: { count: revealRequest, met: revealsMet },
          templates: { count: templatesRequest, met: templatesMet },
        }}
        {...(currentSetId === undefined ? {} : { currentSetId })}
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
 * The panel's two reveals: the Header & footer sets ("Manage headers &
 * footers"), scrolled into view after the unfold is drawn; and Collection
 * templates (the command search's "Go to"), scrolled to and its heading
 * focused once drawn, which is once its read lands, so a keyboard author
 * lands on it. Answers the sets' element, which the sets are drawn in.
 */
function usePanelReveals(
  reveals: PagesPanelProps["reveals"],
  folds: ReturnType<typeof useGroupFolds>
): React.RefObject<HTMLDivElement | null> {
  const setsRef = React.useRef<HTMLDivElement>(null);
  useRevealGroup(reveals?.sets, folds, SETS_GROUP, () => {
    requestAnimationFrame(() =>
      setsRef.current?.scrollIntoView({ block: "start" })
    );
  });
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
  return setsRef;
}

/** The Header & footer group's key in the panel's fold memory. */
const SETS_GROUP = "header-footer";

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
  /** Requests to show the Header & footer sets, and the last one met. */
  reveals?: {
    readonly sets?: RevealRequest;
    /** Requests to show Collection templates, and the last one met. */
    readonly templates?: RevealRequest;
  };
  /** The header & footer set whose own screen this is, by id, if any. */
  currentSetId?: string;
}

function PagesPanel({
  current,
  unsavedWork,
  onOpenSettings,
  reveals,
  currentSetId,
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
  const pagesOpen = !folds.folded.has(PAGES_GROUP);
  const setsRef = usePanelReveals(reveals, folds);
  // What the document open here is called: said by the New page dialog, and
  // by Back on a set's own screen opened from here.
  const onScreenTitle = useOnScreenTitle(list, current);
  const newPage = useNewPageDialog({ unsavedWork, title: onScreenTitle });

  return (
    // In the builder's panel text; the surface is the panel region's own.
    // The panel scrolls as one, so every group stays reachable however long
    // the one above it is.
    <div className="nx-pb-pages">
      <HeaderFooterInCodeLine />
      <section aria-label="Pages" className="nx-pb-pages__group">
        <div className="nx-pb-pages__group-head">
          <GroupToggle
            heading="Pages"
            count={list.items.length}
            open={pagesOpen}
            onToggle={() => folds.onFold(PAGES_GROUP, pagesOpen)}
          />
          <NewPageButton
            // The page being edited's own collection, else the first one the
            // unfiltered list showed: never whatever a search happens to rank
            // first, which would move where a new page goes as the author types.
            collection={current?.collection ?? list.firstCollection}
            onOpen={newPage.open}
          />
        </div>
        {pagesOpen ? (
          <PagesGroupBody
            query={query}
            onQuery={setQuery}
            problem={problem}
            list={list}
            current={current}
            unsavedWork={unsavedWork}
            liveStatus={liveStatus}
            home={home}
            actions={{ ...act, remove: setDeleting, setHome: setHoming }}
          />
        ) : null}
      </section>
      <HeaderFooterSets
        setsRef={setsRef}
        folds={folds}
        currentPageId={current?.id ?? null}
        here={onScreenTitle}
        {...(currentSetId === undefined ? {} : { currentSetId })}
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

/** The Pages group's body while it is open: search, a refusal, the list. */
function PagesGroupBody({
  query,
  onQuery,
  problem,
  ...listProps
}: {
  query: string;
  onQuery: (query: string) => void;
  problem: string | null;
} & Omit<React.ComponentProps<typeof PageList>, "query">): React.JSX.Element {
  return (
    <>
      <label className="nx-pb-pages__search">
        <span className="nx-sr-only">Search pages</span>
        <Search aria-hidden="true" className="nx-pb-pages__search-icon" />
        <Input
          value={query}
          onChange={event => onQuery(event.target.value)}
          placeholder="Search pages"
          className="nx-pb-pages__search-input"
        />
      </label>
      {problem === null ? null : (
        <p role="alert" className="nx-pb-pages__problem">
          {problem}
        </p>
      )}
      <PageList query={query} {...listProps} />
    </>
  );
}

/** Where the list stands, and the ways to change it. */
interface PagesList {
  items: readonly PageItem[];
  /** The collection of the first page the unfiltered list showed. */
  firstCollection: string | undefined;
  state: "loading" | "ready" | "failed";
  hasMore: boolean;
  loadMore: () => void;
  reload: () => void;
}

/**
 * The pages for a search, read in pages of the route's largest size. A newer
 * search abandons the read before it, so an answer never lands under a search
 * it was not for.
 */
function usePagesList(query: string): PagesList {
  const [items, setItems] = React.useState<readonly PageItem[]>([]);
  const [state, setState] = React.useState<PagesList["state"]>("loading");
  const [next, setNext] = React.useState<string | undefined>(undefined);
  const [generation, setGeneration] = React.useState(0);
  const [firstCollection, setFirstCollection] = React.useState<
    string | undefined
  >(undefined);
  const reading = React.useRef<AbortController | null>(null);

  const read = React.useCallback(
    (before: string | undefined, append: boolean) => {
      reading.current?.abort();
      const controller = new AbortController();
      reading.current = controller;
      setState("loading");
      readPluginRoute<PagesSearchResponse>({
        plugin: PAGE_BUILDER_PLUGIN_NAME,
        path: pagesSearchPath({
          q: query.trim(),
          limit: PAGES_SEARCH_LIMIT_MAX,
          // Each collection's pages together, the plugin's own Pages first,
          // as the panel groups them.
          order: "collection",
          ...(before === undefined ? {} : { before }),
        }),
        signal: controller.signal,
      })
        .then(body => {
          if (controller.signal.aborted) return;
          // An answer that is not the list the contract promises is a
          // failure, not an empty site.
          if (body === undefined || !Array.isArray(body.items)) {
            setState("failed");
            return;
          }
          setItems(earlier =>
            append ? [...earlier, ...body.items] : body.items
          );
          setNext(body.meta.nextBefore ?? undefined);
          setState("ready");
          // Only an unfiltered answer names the site's first page collection.
          if (query.trim() === "" && body.items[0] !== undefined) {
            setFirstCollection(earlier => earlier ?? body.items[0]?.collection);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) setState("failed");
        });
    },
    [query]
  );

  // Rows for another search are retired the moment the search changes, not
  // when the new answer lands: until then they would be acted on under it.
  const shownFor = React.useRef(query);
  React.useEffect(() => {
    if (shownFor.current !== query) {
      shownFor.current = query;
      setItems([]);
      setNext(undefined);
      setState("loading");
    }
    const timer = setTimeout(() => read(undefined, false), SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      reading.current?.abort();
    };
  }, [read, generation, query]);

  return {
    items,
    firstCollection,
    state,
    hasMore: next !== undefined,
    loadMore: () => read(next, true),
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
    remove: page =>
      attempt(`delete "${page.title}"`, async () => {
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

/** The list itself: its groups, or what it says when it has none. */
function PageList({
  list,
  query,
  current,
  unsavedWork,
  liveStatus,
  home,
  actions,
}: {
  list: PagesList;
  query: string;
  current: PageReference | null;
  unsavedWork: boolean;
  liveStatus: LiveStatus;
  home: HomeFacts;
  actions: RowActions;
}): React.JSX.Element {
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
  // Empty AND nothing more: an empty first page can still have pages after
  // it (rows the author may not open, skipped), reached with Show more.
  if (list.state === "ready" && list.items.length === 0 && !list.hasMore) {
    return (
      <p className="nx-pb-pages__empty">
        {query.trim() === ""
          ? "No pages yet."
          : `No pages match "${query.trim()}".`}
      </p>
    );
  }
  const groups = groupsOf(homeFirst(list.items, home));
  return (
    <div className="nx-pb-pages__collections">
      {groups.map(group => (
        <section
          key={group.collection}
          aria-label={group.label}
          className="nx-pb-pages__collection"
        >
          {groups.length > 1 ? (
            <h3 className="nx-pb-pages__collection-title">
              {group.label}
              {/* Why a collection other than Pages is listed at all: an
                  author who knows Posts as blog entries finds them here. */}
              {group.collection === list.firstCollection ? null : (
                <span className="nx-pb-pages__collection-note">
                  {" "}
                  · uses the Page Builder
                </span>
              )}
            </h3>
          ) : null}
          <ul className="nx-pb-pages__list">
            {group.items.map(page => (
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
        </section>
      ))}
      {list.hasMore ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={list.loadMore}
          disabled={list.state === "loading"}
        >
          Show more pages
        </Button>
      ) : null}
    </div>
  );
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

/** The pages by collection, in the order the route answered them. */
function groupsOf(
  items: readonly PageItem[]
): { collection: string; label: string; items: PageItem[] }[] {
  const groups = new Map<
    string,
    { collection: string; label: string; items: PageItem[] }
  >();
  for (const item of items) {
    const group = groups.get(item.collection) ?? {
      collection: item.collection,
      // Plural over a group of them: "Pages", not "Page".
      label: item.collectionPluralLabel ?? item.collectionLabel,
      items: [],
    };
    group.items.push(item);
    groups.set(item.collection, group);
  }
  return [...groups.values()];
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
            another page is set first. Not the page being edited: deleting it
            under the editor would either leave the author on a page that no
            longer exists or, when its unsaved work asks first, delete a page
            they chose to keep. */}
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
function deleteHold(home: boolean, editing: boolean): string | null {
  if (home) return HOME_PAGE_DELETE_HINT;
  if (editing) return "Open another page to delete this one.";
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
  const hold = deleteHold(home, editing);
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
        page={deleting}
        onCancel={() => onDeleting(null)}
        onConfirm={page => {
          onDeleting(null);
          void act.remove(page);
        }}
      />
    </>
  );
}

/** Deleting asks first, naming the page. */
function DeletePageDialog({
  page,
  onCancel,
  onConfirm,
}: {
  page: PageItem | null;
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
            Delete “{page?.title || "Untitled"}”?
          </AlertDialogTitle>
          <AlertDialogDescription>
            The page and its content are deleted. This can&rsquo;t be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          {/* The dialog's own destructive action, whose colours are the pair
              the admin keeps readable for deletes. */}
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              if (page !== null) onConfirm(page);
            }}
          >
            Delete page
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * The Header & footer group, in its place for a reveal to scroll to. None on a
 * site that draws its own in code: its sets would change nothing it shows.
 * They are kept, not removed.
 */
function HeaderFooterSets({
  setsRef,
  ...group
}: {
  setsRef: React.RefObject<HTMLDivElement | null>;
} & React.ComponentProps<typeof HeaderFooterGroup>): React.JSX.Element | null {
  if (useHeaderFooterInCode()) return null;
  return (
    <div ref={setsRef}>
      <HeaderFooterGroup {...group} />
    </div>
  );
}

/**
 * The line at the top of the Pages panel on a site that draws its header and
 * footer in code, saying why there is no Header & footer group, with the docs.
 * Nothing on any other site.
 */
function HeaderFooterInCodeLine(): React.JSX.Element | null {
  if (!useHeaderFooterInCode()) return null;
  return (
    <p className="nx-inspector__note" data-pages-note="header-footer-in-code">
      {HEADER_FOOTER_IN_CODE_LINE}{" "}
      <a
        href={SITE_HEADER_FOOTER_DOCS_HREF}
        target="_blank"
        rel="noreferrer"
        className="nx-pb-pages__note-link"
        // The visible word first, so a voice user can say what they see.
        aria-label="Details about a site that draws its header and footer in code (opens in a new tab)"
      >
        Details
      </a>
    </p>
  );
}
