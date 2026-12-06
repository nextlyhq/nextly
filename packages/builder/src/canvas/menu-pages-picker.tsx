"use client";

/**
 * A new Menu's first question, on the canvas: "Which pages should this menu
 * link to?", with the site's pages to tick, published first and each group
 * in the order the Pages panel shows them, then "Add links" and "Start
 * empty".
 *
 * The ticked pages become the menu's links, picked by reference so each
 * follows its page's title and address, as ONE step with the insert: one
 * undo takes the whole Menu away (`first-add.ts`). "Start empty", and
 * Escape, keep the Menu with no links, and nothing is saved as a sample:
 * the canvas then says "No links yet · Add link".
 *
 * The pages come from one answer of the host's `findSitePages`; where the
 * site has more, a search reads another answer, one per search.
 *
 * @module canvas/menu-pages-picker
 */
import { findNode, type BlockDocument } from "@nextlyhq/blocks-engine";
import { Button, Checkbox, Input } from "@nextlyhq/ui";
import { Search } from "lucide-react";
import * as React from "react";

import type {
  ContentServices,
  SitePage,
} from "../inspector/content/content-services";
import { addLinks, refKey } from "../inspector/content/menu-link-edits";
import { publishedFirst } from "../inspector/content/menu-pages";

import type { FirstAdd } from "./first-add";

/** The words the question uses, in one place. */
export const MENU_PAGES_WORDS = {
  question: "Which pages should this menu link to?",
  addLinks: "Add links",
  startEmpty: "Start empty",
  loading: "Finding your pages…",
  failed:
    "Your pages couldn't be listed. Start empty and add links in the panel.",
  none: "No pages yet. Start empty and add links once you have some.",
  noMatch: "No pages match.",
  search: "Search pages",
  draft: "Draft",
} as const;

/** How long typing pauses before the host is asked again. */
const SEARCH_PAUSE_MS = 150;

/** What the question reads from the host. */
export type MenuPagesPickerServices = Pick<ContentServices, "findSitePages">;

/** The site's pages as the question lists them. */
type Listing =
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | {
      readonly kind: "ready";
      readonly pages: readonly SitePage[];
      /** Whether the site has more pages than this answer holds. */
      readonly more: boolean;
    };

/** One answer of the site's pages for `search`, asked once per search. */
function useListing(
  services: MenuPagesPickerServices | undefined,
  search: string
): Listing {
  const find = services?.findSitePages;
  const [listing, setListing] = React.useState<Listing>({ kind: "loading" });
  React.useEffect(() => {
    if (find === undefined) {
      setListing({ kind: "failed" });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(
      () => {
        find({
          ...(search.trim() === "" ? {} : { search: search.trim() }),
          signal: controller.signal,
        }).then(
          answer => {
            if (controller.signal.aborted) return;
            setListing({
              kind: "ready",
              pages: publishedFirst(answer.pages),
              more: answer.next !== undefined,
            });
          },
          () => {
            if (!controller.signal.aborted) setListing({ kind: "failed" });
          }
        );
      },
      search === "" ? 0 : SEARCH_PAUSE_MS
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [find, search]);
  return listing;
}

export interface MenuPagesPickerProps {
  /** The Menu just added. */
  readonly firstAdd: FirstAdd;
  /** The document it is in, for the pick's write. */
  readonly document: BlockDocument;
  readonly services?: MenuPagesPickerServices | undefined;
  readonly onDone?: () => void;
}

/** The question, the pages to tick, "Add links" and "Start empty". */
export function MenuPagesPicker({
  firstAdd,
  document,
  services,
  onDone,
}: MenuPagesPickerProps): React.JSX.Element {
  const [search, setSearch] = React.useState("");
  const listing = useListing(services, search);
  // Ticked pages, in the order ticked, kept across searches.
  const [ticked, setTicked] = React.useState<readonly SitePage[]>([]);
  const titleId = React.useId();
  const searchedOnce = React.useRef(false);
  if (listing.kind === "ready" && listing.more) searchedOnce.current = true;

  const tickedKeys = new Set(
    ticked.map(page => refKey(page.collection, page.id))
  );
  const toggle = (page: SitePage, on: boolean): void => {
    const key = refKey(page.collection, page.id);
    setTicked(current =>
      on
        ? [
            ...current.filter(each => refKey(each.collection, each.id) !== key),
            page,
          ]
        : current.filter(each => refKey(each.collection, each.id) !== key)
    );
  };

  const startEmpty = (): void => {
    firstAdd.skip();
    onDone?.();
  };
  const addTicked = (): void => {
    const node = findNode(document.nodes, firstAdd.nodeId);
    if (node === undefined || ticked.length === 0) return;
    // The pages in the order the question lists them, as an author reads
    // down the list ticking, not in the order the ticks were made.
    const order = listing.kind === "ready" ? listing.pages : [];
    const at = (page: SitePage) => {
      const index = order.findIndex(
        each => each.collection === page.collection && each.id === page.id
      );
      return index === -1 ? order.length : index;
    };
    const links = addLinks(
      [],
      [...ticked]
        .sort((a, b) => at(a) - at(b))
        .map(page => ({ entryCollection: page.collection, entryId: page.id }))
    );
    firstAdd.choose([
      {
        kind: "update",
        id: node.id,
        patch: { props: { ...node.props, links } },
      },
    ]);
    onDone?.();
  };

  return (
    <div
      className="nx-first-add__body nx-menu-pages"
      role="group"
      aria-labelledby={titleId}
      aria-busy={listing.kind === "loading"}
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        startEmpty();
      }}
    >
      <p className="nx-first-add__title" id={titleId}>
        {MENU_PAGES_WORDS.question}
      </p>
      {searchedOnce.current ? (
        <div className="nx-vars__search nx-menu-pages__search">
          <Search aria-hidden="true" size={16} />
          <Input
            type="search"
            aria-label={MENU_PAGES_WORDS.search}
            placeholder={MENU_PAGES_WORDS.search}
            value={search}
            onChange={event => setSearch(event.target.value)}
          />
        </div>
      ) : null}
      <PageList
        listing={listing}
        searching={search.trim() !== ""}
        ticked={tickedKeys}
        onToggle={toggle}
      />
      <div className="nx-list-picker__actions">
        <Button
          type="button"
          size="sm"
          disabled={ticked.length === 0}
          onClick={addTicked}
        >
          {MENU_PAGES_WORDS.addLinks}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="nx-first-add__skip"
          // Where focus lands while there is no page to tick yet.
          tabIndex={0}
          onClick={startEmpty}
        >
          {MENU_PAGES_WORDS.startEmpty}
        </Button>
      </div>
    </div>
  );
}

/** The pages to tick, or what stands in their place. */
function PageList({
  listing,
  searching,
  ticked,
  onToggle,
}: {
  listing: Listing;
  searching: boolean;
  ticked: ReadonlySet<string>;
  onToggle: (page: SitePage, on: boolean) => void;
}): React.JSX.Element {
  if (listing.kind === "loading") {
    return (
      <p className="nx-list-picker__note" role="status">
        {MENU_PAGES_WORDS.loading}
      </p>
    );
  }
  if (listing.kind === "failed") {
    return (
      <p className="nx-list-picker__note" role="status">
        {MENU_PAGES_WORDS.failed}
      </p>
    );
  }
  if (listing.pages.length === 0) {
    return (
      <p className="nx-list-picker__note" role="status">
        {searching ? MENU_PAGES_WORDS.noMatch : MENU_PAGES_WORDS.none}
      </p>
    );
  }
  return (
    <ul className="nx-menu-pages__list" aria-label="Pages">
      {listing.pages.map((page, index) => {
        const key = refKey(page.collection, page.id);
        const id = `nx-menu-page-${String(index)}-${page.id}`;
        return (
          <li key={key} className="nx-menu-pages__page">
            <Checkbox
              id={id}
              // The first page takes focus when the question opens.
              tabIndex={0}
              checked={ticked.has(key)}
              onCheckedChange={on => onToggle(page, on === true)}
            />
            <label htmlFor={id} className="nx-menu-pages__words">
              <span className="nx-menu-pages__title">{page.title}</span>
              {page.path === undefined ? null : (
                <span className="nx-menu-pages__path">{page.path}</span>
              )}
              {page.published ? null : (
                <span className="nx-menu-pages__draft">
                  {MENU_PAGES_WORDS.draft}
                </span>
              )}
            </label>
          </li>
        );
      })}
    </ul>
  );
}
