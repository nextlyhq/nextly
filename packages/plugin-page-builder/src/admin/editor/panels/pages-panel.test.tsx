// @vitest-environment jsdom
/**
 * The Pages panel: its list (groups, chips, the page being edited, search,
 * more pages, a failed read), and each row action, through the routes it
 * reads and the client it writes with, ending where an author would land.
 */
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  PageItem,
  PageReference,
  PagesSearchCollection,
} from "../../../pages-search-contract";

interface Read {
  plugin: string;
  path: string;
  signal: AbortSignal;
}

const navigateTo = vi.fn<(href: string) => void>();
const reads: Read[] = [];
let answer: (read: Read) => Promise<unknown> = async () => listing([]);
let identity: {
  kind: "collection";
  slug: string;
  documentId?: string;
} | null = null;

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  // The SDK's reading of an error: its message, or the fallback.
  apiErrorMessage: (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback,
  navigateTo: (href: string) => navigateTo(href),
  // A refusal's issues, as the SDK reads them off the error.
  validationIssues: (error: unknown) =>
    (error as { issues?: { path: string; message: string }[] }).issues ?? [],
  readPluginRoute: (read: Read) => {
    reads.push(read);
    return answer(read);
  },
  useDocumentIdentity: () => identity,
  // The open page's own actions, which its Delete runs through.
  useDocumentActions: () => documentActions,
  useDocumentStatus: () => liveStatus,
  useDocumentField: (path: string) =>
    path === "title" && formTitle !== undefined
      ? { value: formTitle, writable: true, set: () => true }
      : null,
  useCurrentUserId: () => userId,
  usePluginClientConfig: () => clientConfig,
  devicePreferenceStore: (key: string) => ({
    read: () => kept.get(key) ?? null,
    write: (value: string) => {
      kept.set(key, value);
    },
  }),
}));

/** The plugin's client config, as the site sets it. */
let clientConfig: Record<string, unknown> | undefined;

/** The page on screen's title as its form holds it, or undefined for none. */
let formTitle: string | undefined;

/** The author signed in, and what the preference store keeps, by key. */
let userId: string | null = "ada";
const kept = new Map<string, string>();

// The Collection templates group reads its own routes; tested on its own.
vi.mock("./collection-templates-group", () => ({
  TEMPLATES_GROUP: "collection-templates",
  CollectionTemplatesGroup: () => (
    <section
      aria-label="Collection templates"
      data-pages-group="collection-templates"
    >
      <button type="button" aria-label="Collection templates, 1" />
    </section>
  ),
}));

const client = {
  createPage:
    vi.fn<
      (request: { collection: string; title: string }) => Promise<PageItem>
    >(),
  duplicatePage: vi.fn<(page: PageReference) => Promise<PageItem>>(),
  renamePage:
    vi.fn<(page: PageReference, title: string) => Promise<PageItem>>(),
  deletePage: vi.fn<(page: PageReference) => Promise<PageReference>>(),
};
vi.mock("../../pages-client", () => ({
  createPage: (request: { collection: string; title: string }) =>
    client.createPage(request),
  duplicatePage: (page: PageReference) => client.duplicatePage(page),
  renamePage: (page: PageReference, title: string) =>
    client.renamePage(page, title),
  deletePage: (page: PageReference) => client.deletePage(page),
}));

/** The site's homepage as the panel reads it, and its set. */
let homeRead: unknown = {
  state: "ready",
  page: null,
  mode: "pages",
  pages: "pages",
};
const setHomePage = vi.fn<(id: string | null) => Promise<unknown>>();
vi.mock("../../home-page-client", () => ({
  useHomePage: () => homeRead,
  useSetHomePage: (onRefused: (error: Error) => void) => (id: string | null) =>
    setHomePage(id).catch((error: Error) => {
      onRefused(error);
      return undefined;
    }),
}));
const toastSuccess = vi.fn();
vi.mock("@nextlyhq/ui", async importOriginal => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    toast: { ...(real.toast as object), success: toastSuccess },
  };
});

/** The New page dialog: which collection it was opened for, and what it was told. */
const newPage = {
  opened: [] as string[],
  onScreen: undefined as { unsavedWork: boolean; title: string } | undefined,
};
vi.mock("../../new-page/new-page-dialog", () => ({
  useNewPageDialog: (onScreen: { unsavedWork: boolean; title: string }) => {
    newPage.onScreen = onScreen;
    return {
      open: (collection: string) => newPage.opened.push(collection),
      dialog: null,
    };
  },
}));

const { usePagesPanel } = await import("./pages-panel");

// What Radix's menu and dialog reach for and jsdom lacks.
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};

function item(
  id: string,
  title: string,
  extra: Partial<PageItem> = {}
): PageItem {
  return {
    id,
    collection: "pages",
    collectionLabel: "Pages",
    field: "content",
    title,
    ...extra,
  };
}

/**
 * Each page collection of a listing, as the search names them: the plugin's
 * own Pages first, always, then every other collection its rows hold, each
 * counting its rows, and the last going on where the answer does.
 */
function collectionsOf(
  items: readonly PageItem[],
  goesOn: boolean
): PagesSearchCollection[] {
  const slugs = [
    "pages",
    ...new Set(
      items.map(each => each.collection).filter(slug => slug !== "pages")
    ),
  ];
  return slugs.map((slug, at) => {
    const own = items.filter(each => each.collection === slug);
    const first = own[0];
    return {
      slug,
      label: first?.collectionLabel ?? "Page",
      ...(first?.collectionPluralLabel === undefined
        ? slug === "pages"
          ? { pluralLabel: "Pages" }
          : {}
        : { pluralLabel: first.collectionPluralLabel }),
      ...(slug === "pages" ? { primary: true as const } : {}),
      total: own.length,
      hasNext: goesOn && at === slugs.length - 1,
    };
  });
}

/** The search's answer, in the list envelope it uses, each collection named. */
function listing(
  items: PageItem[],
  nextBefore?: string,
  collections: PagesSearchCollection[] = collectionsOf(
    items,
    nextBefore !== undefined
  )
) {
  return {
    items,
    meta: {
      total: items.length,
      page: 1,
      limit: 20,
      totalPages: 1,
      hasNext: nextBefore !== undefined,
      hasPrev: false,
      ...(nextBefore === undefined ? {} : { nextBefore }),
      collections,
    },
  };
}

/** A post, an entry of the site's Posts collection. */
function post(id: string, title: string): PageItem {
  return item(id, title, {
    collection: "posts",
    collectionLabel: "Post",
    collectionPluralLabel: "Posts",
  });
}

/** The panel's folding group headings, as a screen reader names them, in order. */
function groupHeadings(): string[] {
  return screen
    .getAllByRole("button")
    .map(button => button.getAttribute("aria-label") ?? "")
    .filter(label => /^[^,]+, \d+$/.test(label));
}

/** One query parameter of a read, or null where it sent none. */
function param(read: Read | undefined, name: string): string | null {
  return new URL(read?.path ?? "/", "http://admin.test").searchParams.get(name);
}

/** A promise answered later, so a test decides the order answers land in. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(settle => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** Whether the document being edited is a page; a component's is not. */
let editingPage = true;

/** Whether the editor holds unsaved work, as the editor tells the panel. */
let unsavedWork = false;
/** The editor's status for the page it has open. */
let liveStatus: { status: string; hasWorkingDraft: boolean } | null = null;
/** The editor's document actions, where a case gives the open page some. */
let documentActions: {
  actions: { id: string; label: string; disabledReason?: string }[];
  run: (id: string) => Promise<unknown>;
} | null = null;

/** The editor's mount of the panel, and what it asks of Settings. */
function Harness() {
  const mount = usePagesPanel(editingPage);
  return (
    <>
      <output aria-label="Settings request">
        {mount.settingsRequest?.count ?? "none"}
      </output>
      <button type="button" onClick={mount.revealTemplates}>
        Reveal templates
      </button>
      {mount.renderPagesPanel({ unsavedWork })}
    </>
  );
}

/** Mounts the panel and waits for its first list. */
async function mount(items: PageItem[]) {
  answer = async () => listing(items);
  render(<Harness />);
  if (items[0] !== undefined) {
    await screen.findByRole("button", { name: items[0].title });
  }
}

function row(title: string): HTMLElement {
  const name = screen.getByRole("button", { name: title });
  const li = name.closest("li");
  if (li === null) throw new Error(`No row for ${title}`);
  return li;
}

async function choose(title: string, action: string) {
  await userEvent.click(
    screen.getByRole("button", { name: `More for ${title}` })
  );
  await userEvent.click(await screen.findByRole("menuitem", { name: action }));
}

const settingsCount = () =>
  screen.getByRole("status", { name: "Settings request" }).textContent;

const address = (id: string, collection = "pages") =>
  `/admin/collections/${collection}/${id}/builder?field=content`;

beforeEach(() => {
  documentActions = null;
  homeRead = { state: "ready", page: null, mode: "pages", pages: "pages" };
  setHomePage.mockReset();
  toastSuccess.mockReset();
  userId = "ada";
  kept.clear();
  reads.length = 0;
  navigateTo.mockReset();
  for (const write of Object.values(client)) write.mockReset();
  identity = { kind: "collection", slug: "pages", documentId: "current" };
  formTitle = undefined;
  editingPage = true;
  unsavedWork = false;
  liveStatus = null;
  window.history.replaceState({}, "", "/");
});
afterEach(cleanup);

describe("headers and footers", () => {
  afterEach(() => {
    clientConfig = undefined;
  });

  it("are not in the Pages panel: no group and no line about them", async () => {
    // Headers and footers are components, listed in Components.
    await mount([item("a", "Home")]);
    expect(
      screen.queryByRole("region", { name: "Header & footer" })
    ).toBeNull();
    expect(screen.queryByText(/header|footer/i)).toBeNull();
  });

  it("are not in the Pages panel on a site that draws its own in code", async () => {
    clientConfig = { siteHeaderFooter: "code" };
    await mount([item("a", "Home")]);
    expect(
      screen.queryByRole("region", { name: "Header & footer" })
    ).toBeNull();
    expect(screen.queryByText(/header|footer/i)).toBeNull();
  });

  it("are not offered to be shown from the panel's mount", () => {
    const { result } = renderHook(() => usePagesPanel(true));
    expect(result.current).not.toHaveProperty("revealSets");
  });
});

describe("the page being edited", () => {
  it("is one object while it names the same page", () => {
    const { result, rerender } = renderHook(() => usePagesPanel(true));
    const first = result.current.currentPage;
    expect(first).toEqual({ collection: "pages", id: "current" });
    // A new identity object naming the same page, as a host may give each
    // render.
    identity = { kind: "collection", slug: "pages", documentId: "current" };
    rerender();
    expect(result.current.currentPage).toBe(first);
    identity = { kind: "collection", slug: "pages", documentId: "other" };
    rerender();
    expect(result.current.currentPage).toEqual({
      collection: "pages",
      id: "other",
    });
  });
});

describe("the list", () => {
  it("heads a group with the collection's plural name when it has one", async () => {
    await mount([
      item("a", "Home"),
      item("b", "Spring launch", {
        collection: "landing",
        collectionLabel: "Landing page",
        collectionPluralLabel: "Landing pages",
      }),
    ]);
    expect(screen.getByRole("region", { name: "Landing pages" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Landing pages, 1" })
    ).toBeTruthy();
  });

  it("asks for each collection's pages together, as it groups them", async () => {
    await mount([item("a", "Home")]);
    expect(param(reads[0], "order")).toBe("collection");
  });

  it("lists each collection's rows in its own group, and only there", async () => {
    await mount([item("a", "Home"), post("b", "Blog post")]);
    const pages = screen.getByRole("region", { name: "Pages" });
    const posts = screen.getByRole("region", { name: "Posts" });
    expect(within(pages).getByRole("button", { name: "Home" })).toBeTruthy();
    expect(
      within(pages).queryByRole("button", { name: "Blog post" })
    ).toBeNull();
    expect(
      within(posts).getByRole("button", { name: "Blog post" })
    ).toBeTruthy();
    expect(within(posts).queryByRole("button", { name: "Home" })).toBeNull();
  });

  it("gives the site's Pages a group of their own, even with no other collection", async () => {
    await mount([item("a", "Home"), item("c", "About")]);
    expect(groupHeadings()).toEqual(["Pages, 2", "Collection templates, 1"]);
  });

  it("shows a chip only where a page is not plainly published", async () => {
    await mount([
      item("a", "Home", { status: "published" }),
      item("b", "Pricing", { status: "draft", state: "draft" }),
      item("c", "About", { status: "published", state: "changed" }),
      item("d", "Launch", { status: "published", state: "scheduled" }),
    ]);
    // A published page with nothing waiting reads as its title alone.
    expect(row("Home").textContent).toBe("Home");
    expect(row("Pricing").textContent).toBe("PricingDraft");
    expect(row("About").textContent).toBe("AboutChanged");
    expect(row("Launch").textContent).toBe("LaunchScheduled");
  });

  it("marks the page being edited, and only that one", async () => {
    identity = { kind: "collection", slug: "pages", documentId: "1" };
    // The same id in another collection is a different page.
    await mount([
      item("1", "Home"),
      item("1", "Blog post", { collection: "posts", collectionLabel: "Posts" }),
    ]);
    const home = screen.getByRole("button", { name: "Home" });
    expect(home.getAttribute("aria-current")).toBe("page");
    const editing = within(row("Home")).getByText("Editing");
    // Plain words, not a status: no dot, so the row does not read as two states.
    expect(editing.querySelector('[aria-hidden="true"]')).toBeNull();
    const post = screen.getByRole("button", { name: "Blog post" });
    expect(post.getAttribute("aria-current")).toBeNull();
    expect(within(row("Blog post")).queryByText("Editing")).toBeNull();

    // Choosing the page already open goes nowhere.
    await userEvent.click(home);
    expect(navigateTo).not.toHaveBeenCalled();
  });

  it("keeps each title in its own writing direction, an Urdu title among English ones", async () => {
    await mount([item("a", "Home"), item("b", "ہمارے بارے میں")]);
    // `auto`: each title takes the direction of its own first letters, so
    // an Urdu title reads right to left inside the left-to-right list.
    for (const title of ["Home", "ہمارے بارے میں"]) {
      expect(
        screen.getByRole("button", { name: title }).getAttribute("dir")
      ).toBe("auto");
    }
  });

  it("searches once typing pauses, and a newer search's answer wins", async () => {
    await mount([item("a", "Home")]);
    const answers = new Map<string, ReturnType<typeof deferred<unknown>>>();
    answer = read => {
      const wait = deferred<unknown>();
      answers.set(param(read, "q") ?? "", wait);
      return wait.promise;
    };
    const search = screen.getByRole("textbox", { name: "Search pages" });

    await userEvent.type(search, "pri");
    await waitFor(() => expect(answers.has("pri")).toBe(true));
    // The keystrokes in between were never searched.
    expect(reads.map(read => param(read, "q"))).toEqual([null, "pri"]);

    await userEvent.type(search, "x");
    await waitFor(() => expect(answers.has("prix")).toBe(true));
    expect(reads[1]?.signal.aborted).toBe(true);

    answers.get("prix")?.resolve(listing([item("p", "Prix fixe")]));
    await screen.findByRole("button", { name: "Prix fixe" });
    // The abandoned search answers late, and is not shown.
    answers.get("pri")?.resolve(listing([item("q", "Pricing")]));
    await new Promise(settle => setTimeout(settle, 20));
    expect(screen.queryByRole("button", { name: "Pricing" })).toBeNull();
    expect(screen.getByRole("button", { name: "Prix fixe" })).toBeTruthy();
  });

  it("retires the last search's rows the moment the search changes", async () => {
    await mount([item("a", "Home"), item("b", "About")]);
    // The next answer never lands, so what shows is only what typing left.
    answer = () => new Promise(() => {});
    await userEvent.type(
      screen.getByRole("textbox", { name: "Search pages" }),
      "x"
    );
    expect(screen.queryByRole("button", { name: "Home" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More for About" })).toBeNull();
  });

  it("reads a group's own rows at once when the first answer had none of them, and offers more rather than saying none", async () => {
    // Every row withheld from the first answer: Pages has more, none here.
    answer = async read =>
      param(read, "collection") === "pages"
        ? listing([], "cursor-2", [
            {
              slug: "pages",
              label: "Page",
              pluralLabel: "Pages",
              primary: true,
              total: 1,
              hasNext: true,
            },
          ])
        : listing([], "cursor-1", [
            {
              slug: "pages",
              label: "Page",
              pluralLabel: "Pages",
              primary: true,
              total: 1,
              hasNext: true,
            },
          ]);
    render(<Harness />);
    await screen.findByRole("button", { name: "Show more pages" });
    // Its own read, from where the first answer stopped.
    expect(param(reads[1], "collection")).toBe("pages");
    expect(param(reads[1], "before")).toBe("cursor-1");
    expect(screen.queryByText("No pages yet.")).toBeNull();
  });

  it("marks no row as being edited in a component's editor", async () => {
    editingPage = false;
    await mount([item("current", "Home")]);
    expect(within(row("Home")).queryByText("Editing")).toBeNull();
  });

  it("shows more of one group from where the last answer stopped, reading only that collection", async () => {
    answer = async read =>
      param(read, "before") === "cursor-1"
        ? listing([item("b", "Pricing")])
        : listing([item("a", "Home"), post("p", "Blog post")], "cursor-1", [
            {
              slug: "pages",
              label: "Page",
              pluralLabel: "Pages",
              primary: true,
              total: 2,
              hasNext: true,
            },
            {
              slug: "posts",
              label: "Post",
              pluralLabel: "Posts",
              total: 1,
              hasNext: false,
            },
          ]);
    render(<Harness />);
    await screen.findByRole("button", { name: "Home" });
    // Posts has all its rows: only Pages offers more.
    expect(
      screen.queryByRole("button", { name: "Show more posts" })
    ).toBeNull();

    await userEvent.click(
      screen.getByRole("button", { name: "Show more pages" })
    );
    await screen.findByRole("button", { name: "Pricing" });
    expect(param(reads.at(-1), "before")).toBe("cursor-1");
    expect(param(reads.at(-1), "collection")).toBe("pages");
    expect(screen.getByRole("button", { name: "Home" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Blog post" })).toBeTruthy();
    // The count is the first answer's, whatever a later page counts.
    expect(screen.getByRole("button", { name: "Pages, 2" })).toBeTruthy();
    // The last answer named no further page.
    expect(
      screen.queryByRole("button", { name: "Show more pages" })
    ).toBeNull();
  });

  it("says when the pages could not be read, and Retry reads again", async () => {
    answer = async () => {
      throw new Error("offline");
    };
    render(<Harness />);
    await screen.findByText("Couldn’t load the pages.");

    answer = async () => listing([item("a", "Home")]);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("button", { name: "Home" });
    expect(reads).toHaveLength(2);
  });
});

describe("New page, and posts made in Content", () => {
  it("offers New page and no New post, and the Posts group opens the posts' list in Content", async () => {
    await mount([item("a", "Home"), post("b", "Blog post")]);
    expect(screen.getByRole("button", { name: "New page" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /new post/i })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /post/i })).toBeNull();

    const posts = screen.getByRole("region", { name: "Posts" });
    const link = within(posts).getByRole("link", {
      name: "Make new posts in Content",
    });
    // A real link to the list, so it also opens in a new tab.
    expect(link.getAttribute("href")).toBe("/admin/collections/posts");
    await userEvent.click(link);
    // A plain click moves within the admin, where unsaved work asks first.
    expect(navigateTo).toHaveBeenCalledWith("/admin/collections/posts");
    // The Pages group has New page above it, and no link to Content.
    const pages = screen.getByRole("region", { name: "Pages" });
    expect(within(pages).queryByRole("link")).toBeNull();
  });

  it("leaves a modified click on the link to the browser", async () => {
    await mount([item("a", "Home"), post("b", "Blog post")]);
    const link = screen.getByRole("link", {
      name: "Make new posts in Content",
    });
    fireEvent.click(link, { metaKey: true });
    expect(navigateTo).not.toHaveBeenCalled();
  });

  it("keeps a collection's name as written inside the link where it is an acronym", async () => {
    await mount([
      item("a", "Home"),
      item("f", "Returns", {
        collection: "faqs",
        collectionLabel: "FAQ",
        collectionPluralLabel: "FAQs",
      }),
      item("l", "Spring launch", {
        collection: "landing",
        collectionLabel: "Landing Page",
        collectionPluralLabel: "Landing Pages",
      }),
    ]);
    expect(
      screen.getByRole("link", { name: "Make new FAQs in Content" })
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Make new landing pages in Content" })
    ).toBeTruthy();
  });
});

describe("each group's own count", () => {
  it("counts Pages, Posts and Collection templates each on its own group, with no count for all of them", async () => {
    // A site with 3 pages, 5 posts and 1 collection template.
    await mount([
      item("a", "Home"),
      item("b", "About"),
      item("c", "Pricing"),
      ...["1", "2", "3", "4", "5"].map(n => post(`p${n}`, `Post ${n}`)),
    ]);
    expect(groupHeadings()).toEqual([
      "Pages, 3",
      "Posts, 5",
      "Collection templates, 1",
    ]);
    // Each count on its own group's heading.
    expect(
      within(screen.getByRole("region", { name: "Pages" })).getByRole(
        "button",
        { name: "Pages, 3" }
      )
    ).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "Posts" })).getByRole(
        "button",
        { name: "Posts, 5" }
      )
    ).toBeTruthy();
    // Never one count for all of them.
    expect(screen.queryByText("8")).toBeNull();
    expect(screen.queryByText("9")).toBeNull();
  });

  it("counts a group by the search's count, not by the rows shown so far", async () => {
    // 25 pages, of which an answer holds 20: the count is 25.
    const twenty = Array.from({ length: 20 }, (_, at) =>
      item(`g${String(at)}`, `Page ${String(at)}`)
    );
    answer = async () =>
      listing(twenty, "cursor-1", [
        {
          slug: "pages",
          label: "Page",
          pluralLabel: "Pages",
          primary: true,
          total: 25,
          hasNext: true,
        },
      ]);
    render(<Harness />);
    await screen.findByRole("button", { name: "Page 0" });
    expect(screen.getByRole("button", { name: "Pages, 25" })).toBeTruthy();
  });

  it("leaves out another collection with no entries, and keeps the site's Pages however empty", async () => {
    // Posts with no entries at all, and Pages with none either.
    answer = async () =>
      listing([], undefined, [
        {
          slug: "pages",
          label: "Page",
          pluralLabel: "Pages",
          primary: true,
          total: 0,
          hasNext: false,
        },
        {
          slug: "posts",
          label: "Post",
          pluralLabel: "Posts",
          total: 0,
          hasNext: false,
        },
      ]);
    newPage.opened.length = 0;
    render(<Harness />);
    await screen.findByText("No pages yet.");
    // Only groups with something in them, as the agreed design draws them;
    // Pages stays, with New page above it.
    expect(groupHeadings()).toEqual(["Pages, 0", "Collection templates, 1"]);
    expect(screen.queryByRole("region", { name: "Posts" })).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    // The empty group teaches its first step with the same New page.
    const empty = document.querySelector<HTMLElement>('[data-empty="pages"]');
    expect(empty).not.toBeNull();
    await userEvent.click(
      within(empty as HTMLElement).getByRole("button", { name: "New page" })
    );
    expect(newPage.opened).toEqual(["pages"]);
    expect(screen.getAllByRole("button", { name: "New page" })).toHaveLength(2);
  });

  it("leaves out a collection whose entries this author may not open", async () => {
    // The search counts only the posts this author may open: here none of
    // them, so Posts is named with a count of 0 and draws no group. (A
    // collection core refuses outright is not named at all.)
    answer = async () =>
      listing([item("a", "Home")], undefined, [
        ...collectionsOf([item("a", "Home")], false),
        {
          slug: "posts",
          label: "Post",
          pluralLabel: "Posts",
          total: 0,
          hasNext: false,
        },
      ]);
    render(<Harness />);
    await screen.findByRole("button", { name: "Home" });
    expect(screen.queryByRole("region", { name: "Posts" })).toBeNull();
    expect(
      screen.queryByRole("link", { name: "Make new posts in Content" })
    ).toBeNull();
    expect(groupHeadings()).toEqual(["Pages, 1", "Collection templates, 1"]);
  });

  it("leaves out a collection a search matched none of", async () => {
    answer = async read =>
      param(read, "q") === null
        ? listing([item("a", "Home"), post("p", "Blog post")])
        : listing([item("a", "Home")], undefined, [
            ...collectionsOf([item("a", "Home")], false),
            {
              slug: "posts",
              label: "Post",
              pluralLabel: "Posts",
              total: 0,
              hasNext: false,
            },
          ]);
    render(<Harness />);
    await screen.findByRole("button", { name: "Blog post" });
    expect(screen.getByRole("button", { name: "Posts, 1" })).toBeTruthy();

    await userEvent.type(
      screen.getByRole("textbox", { name: "Search pages" }),
      "ho"
    );
    await waitFor(() => expect(param(reads.at(-1), "q")).toBe("ho"));
    await screen.findByRole("button", { name: "Home" });
    expect(screen.queryByRole("region", { name: "Posts" })).toBeNull();
    expect(groupHeadings()).toEqual(["Pages, 1", "Collection templates, 1"]);
  });
});

describe("a group's own reads", () => {
  /** The first answer: Home, and Pages going on from cursor-1. */
  const firstAnswer = () =>
    listing([item("a", "Home")], "cursor-1", [
      {
        slug: "pages",
        label: "Page",
        pluralLabel: "Pages",
        primary: true,
        total: 2,
        hasNext: true,
      },
    ]);

  it("abandons a group's read when the search changes, and shows nothing it answers late", async () => {
    const late = deferred<unknown>();
    answer = async read =>
      param(read, "collection") === "pages" ? late.promise : firstAnswer();
    render(<Harness />);
    await screen.findByRole("button", { name: "Home" });
    await userEvent.click(
      screen.getByRole("button", { name: "Show more pages" })
    );
    const groupRead = reads.at(-1);
    expect(param(groupRead, "collection")).toBe("pages");

    await userEvent.type(
      screen.getByRole("textbox", { name: "Search pages" }),
      "h"
    );
    await waitFor(() => expect(groupRead?.signal.aborted).toBe(true));
    await screen.findByRole("button", { name: "Home" });
    late.resolve(listing([item("b", "Late")]));
    await new Promise(settle => setTimeout(settle, 20));
    expect(screen.queryByRole("button", { name: "Late" })).toBeNull();
  });

  it("says when a group's next rows could not be read, and Retry reads them again", async () => {
    let fail = true;
    answer = async read => {
      if (param(read, "collection") !== "pages") return firstAnswer();
      if (fail) throw new Error("offline");
      return listing([item("b", "Pricing")]);
    };
    render(<Harness />);
    await screen.findByRole("button", { name: "Home" });
    await userEvent.click(
      screen.getByRole("button", { name: "Show more pages" })
    );
    await screen.findByText("Couldn’t load the pages.");
    // Home stays: only the group's next rows failed.
    expect(screen.getByRole("button", { name: "Home" })).toBeTruthy();

    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("button", { name: "Pricing" });
    expect(param(reads.at(-1), "before")).toBe("cursor-1");
    expect(screen.queryByText("Couldn’t load the pages.")).toBeNull();
  });

  it("drops a group's read started while the list reads again", async () => {
    // "Show more" pressed while the list reads again after a rename: its
    // rows are from the old answer's cursor and never join the new list.
    const late = deferred<unknown>();
    const again = deferred<unknown>();
    let listReads = 0;
    answer = async read => {
      if (param(read, "collection") === "pages") return late.promise;
      listReads += 1;
      return listReads === 1 ? firstAnswer() : again.promise;
    };
    render(<Harness />);
    await screen.findByRole("button", { name: "Home" });
    client.renamePage.mockResolvedValue(item("a", "Home page"));
    await choose("Home", "Rename");
    const field = screen.getByRole("textbox", { name: "Page title" });
    await userEvent.clear(field);
    await userEvent.type(field, "Home page{Enter}");
    // The list's read again is on its way, and Show more is pressed.
    await waitFor(() => expect(listReads).toBe(2));
    await userEvent.click(
      screen.getByRole("button", { name: "Show more pages" })
    );
    const groupRead = reads.at(-1);
    expect(param(groupRead, "collection")).toBe("pages");

    again.resolve(firstAnswer());
    await screen.findByRole("button", { name: "Home" });
    late.resolve(listing([item("z", "Stale row")]));
    await new Promise(settle => setTimeout(settle, 20));
    expect(screen.queryByRole("button", { name: "Stale row" })).toBeNull();
    // The new list's own Show more is still there to press.
    expect(
      screen.getByRole("button", { name: "Show more pages" })
    ).toBeTruthy();
  });
});

describe("the panel's groups", () => {
  it("shows Pages, then Collection templates, and no Header & footer group", async () => {
    await mount([item("a", "Home")]);
    // The groups' folding headings, in the order they are drawn.
    const headings = screen
      .getAllByRole("button")
      .map(button => button.getAttribute("aria-label") ?? "")
      .filter(label =>
        /^(Pages|Header & footer|Collection templates), \d+$/.test(label)
      );
    expect(headings).toEqual(["Pages, 1", "Collection templates, 1"]);
  });

  it("shows the site's pages, its posts and its collection templates, and nothing about headers and footers", async () => {
    await mount([item("a", "Home"), post("b", "Blog post")]);
    // The pages and the posts, each in its collection's group.
    expect(groupHeadings()).toEqual([
      "Pages, 1",
      "Posts, 1",
      "Collection templates, 1",
    ]);
    expect(screen.getByRole("button", { name: "Home" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Blog post" })).toBeTruthy();
    // The collection templates, in a group of their own.
    expect(
      screen.getByRole("region", { name: "Collection templates" })
    ).toBeTruthy();
    // Headers and footers are components: not a group, a row or a line here.
    expect(screen.queryByText(/header|footer/i)).toBeNull();
    expect(screen.queryByRole("region", { name: /header|footer/i })).toBeNull();
  });

  it("keeps the Pages group folded for the author who folded it, and only them", async () => {
    await mount([item("a", "Home")]);
    await userEvent.click(screen.getByRole("button", { name: "Pages, 1" }));
    expect(screen.queryByRole("button", { name: "Home" })).toBeNull();
    expect(
      JSON.parse(kept.get("nextly:page-builder:pages-folds:ada") ?? "[]")
    ).toEqual(["pages"]);
    cleanup();
    // Opened again by the same author: still folded.
    await mount([]);
    expect(
      (await screen.findByRole("button", { name: /^Pages, / })).getAttribute(
        "aria-expanded"
      )
    ).toBe("false");
    cleanup();
    // Another author of this browser: open.
    userId = "grace";
    await mount([item("a", "Home")]);
    expect(
      screen
        .getByRole("button", { name: "Pages, 1" })
        .getAttribute("aria-expanded")
    ).toBe("true");
  });
});

describe("showing Collection templates", () => {
  it("unfolds the group, brings it into view and focuses its heading", async () => {
    kept.set(
      "nextly:page-builder:pages-folds:ada",
      JSON.stringify(["collection-templates"])
    );
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    await mount([item("a", "Home")]);
    await userEvent.click(
      screen.getByRole("button", { name: "Reveal templates" })
    );
    await vi.waitFor(() =>
      expect(
        JSON.parse(kept.get("nextly:page-builder:pages-folds:ada") ?? "[]")
      ).toEqual([])
    );
    const group = screen.getByRole("region", { name: "Collection templates" });
    await vi.waitFor(() => expect(scrolled).toContain(group));
    expect(document.activeElement).toBe(
      within(group).getByRole("button", { name: "Collection templates, 1" })
    );
  });
});

describe("a row's actions", () => {
  it("opens another page, from its title and from Open", async () => {
    await mount([item("a", "Home"), item("b", "About")]);
    await userEvent.click(screen.getByRole("button", { name: "About" }));
    expect(navigateTo).toHaveBeenLastCalledWith(address("b"));

    await choose("Home", "Open");
    expect(navigateTo).toHaveBeenLastCalledWith(address("a"));
  });

  it("opens the New page dialog for the listed collection, and makes nothing itself", async () => {
    newPage.opened.length = 0;
    await mount([item("a", "Home")]);
    await userEvent.click(screen.getByRole("button", { name: "New page" }));
    expect(newPage.opened).toEqual(["pages"]);
    // No field takes its place: nothing is made by typing and leaving.
    expect(screen.queryByRole("textbox", { name: "Page title" })).toBeNull();
    expect(screen.getByRole("button", { name: "New page" })).toBeTruthy();
    expect(client.createPage).not.toHaveBeenCalled();
  });

  it("opens it for the site's Pages, whatever a search ranks first", async () => {
    newPage.opened.length = 0;
    identity = { kind: "collection", slug: "pages", documentId: "a" };
    await mount([item("a", "Home"), post("p", "Post")]);
    answer = async () => listing([post("p", "Post")]);
    await userEvent.type(
      screen.getByRole("textbox", { name: "Search pages" }),
      "post"
    );
    await screen.findByRole("button", { name: "Post" });
    await userEvent.click(screen.getByRole("button", { name: "New page" }));
    expect(newPage.opened).toEqual(["pages"]);
  });

  it("makes a page, not a post, with a post open", async () => {
    // A post open in the builder: what New page makes is still a page.
    newPage.opened.length = 0;
    identity = { kind: "collection", slug: "posts", documentId: "p" };
    await mount([post("p", "Blog post"), item("a", "Home")]);
    expect(row("Blog post").querySelector("[aria-current]")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "New page" }));
    expect(newPage.opened).toEqual(["pages"]);
  });

  it("tells the dialog about the page on screen's unsaved work, by the title its form holds now", async () => {
    identity = { kind: "collection", slug: "pages", documentId: "a" };
    unsavedWork = true;
    // Typed, not saved: the list still has the old title, or none at all
    // where the page is past the list's first rows.
    formTitle = "Home, renamed";
    await mount([item("b", "About")]);
    expect(newPage.onScreen).toEqual({
      unsavedWork: true,
      title: "Home, renamed",
    });
    cleanup();
    formTitle = undefined;
    await mount([item("a", "Home"), item("b", "About")]);
    expect(newPage.onScreen?.title).toBe("Home");
  });

  it("keeps New page when a search matches nothing", async () => {
    await mount([item("a", "Home")]);
    answer = async () => listing([]);
    await userEvent.type(
      screen.getByRole("textbox", { name: "Search pages" }),
      "zzz"
    );
    await screen.findByText('No pages match "zzz".');
    expect(screen.getByRole("button", { name: "New page" })).toBeTruthy();
  });

  it("duplicates a published page and opens the copy", async () => {
    const home = item("a", "Home", { status: "published" });
    await mount([home]);
    client.duplicatePage.mockResolvedValue(
      item("copy", "Copy of Home", { status: "draft" })
    );
    await choose("Home", "Duplicate");
    expect(client.duplicatePage).toHaveBeenCalledWith(home);
    await waitFor(() =>
      expect(navigateTo).toHaveBeenCalledWith(address("copy"))
    );
  });

  /** The menu's Duplicate for `page`, and what it is described by. */
  async function duplicateFor(page: PageItem) {
    await mount([page]);
    await userEvent.click(
      screen.getByRole("button", { name: `More for ${page.title}` })
    );
    const entry = await screen.findByRole("menuitem", { name: "Duplicate" });
    const id = entry.getAttribute("aria-describedby");
    return {
      entry,
      description:
        id === null ? undefined : document.getElementById(id)?.textContent,
    };
  }

  const COPIES_PUBLISHED =
    "Copies the published version, without your unpublished changes.";

  it("duplicates a page with unpublished changes, and says the copy is the published version", async () => {
    // The copy is made from the published page, not the changes on screen,
    // so the author is told before choosing it.
    const home = item("a", "Home", { status: "published", state: "changed" });
    client.duplicatePage.mockResolvedValue(
      item("copy", "Copy of Home", { status: "draft" })
    );
    const { entry, description } = await duplicateFor(home);
    expect(entry.getAttribute("aria-disabled")).toBeNull();
    expect(within(entry).getByText(COPIES_PUBLISHED)).toBeTruthy();
    expect(description).toBe(COPIES_PUBLISHED);
    await userEvent.click(entry);
    expect(client.duplicatePage).toHaveBeenCalledWith(home);
  });

  it("says the same for a scheduled page that also holds changes", async () => {
    // It shows "Scheduled", but a copy still takes the live content.
    const { entry, description } = await duplicateFor(
      item("a", "Home", {
        status: "published",
        state: "scheduled",
        pendingChange: true,
      })
    );
    expect(entry.getAttribute("aria-disabled")).toBeNull();
    expect(description).toBe(COPIES_PUBLISHED);
  });

  it("duplicates a never-published draft as it is, with no note", async () => {
    const draft = item("a", "Home", { status: "draft", state: "draft" });
    client.duplicatePage.mockResolvedValue(
      item("copy", "Copy of Home", { status: "draft" })
    );
    const { entry, description } = await duplicateFor(draft);
    expect(entry.getAttribute("aria-disabled")).toBeNull();
    expect(description).toBeUndefined();
    expect(entry.textContent).toBe("Duplicate");
    await userEvent.click(entry);
    expect(client.duplicatePage).toHaveBeenCalledWith(draft);
  });

  it("says Duplicate copies the last saved version of the page being edited with unsaved work", async () => {
    // The copy is made on the server from what is stored, never from the
    // editor's unsaved work, so the author is told before choosing it.
    identity = { kind: "collection", slug: "pages", documentId: "a" };
    unsavedWork = true;
    const home = item("a", "Home", { status: "draft", state: "draft" });
    const { entry, description } = await duplicateFor(home);
    expect(description).toBe(
      "Copies the last saved version, without your unsaved changes."
    );
    expect(entry.getAttribute("aria-disabled")).toBeNull();
  });

  it("reads the page being edited from the editor, which knows of a draft saved since the list was read", async () => {
    // The list read it as plainly published; a save since gave it changes.
    identity = { kind: "collection", slug: "pages", documentId: "a" };
    liveStatus = { status: "published", hasWorkingDraft: true };
    const { description } = await duplicateFor(
      item("a", "Home", { status: "published" })
    );
    expect(description).toBe(COPIES_PUBLISHED);
  });

  it("adds no note to another page's Duplicate while this one has unsaved work", async () => {
    identity = { kind: "collection", slug: "pages", documentId: "elsewhere" };
    unsavedWork = true;
    const { description } = await duplicateFor(
      item("a", "Home", { status: "draft", state: "draft" })
    );
    expect(description).toBeUndefined();
  });

  it("keeps an unavailable item in the arrow-key order, described by its reason", async () => {
    // A `disabled` item is skipped by the arrow keys, so a keyboard or screen
    // reader user would never learn why Delete is missing.
    identity = { kind: "collection", slug: "pages", documentId: "a" };
    await mount([item("a", "Home", { status: "published", state: "changed" })]);
    await userEvent.click(
      screen.getByRole("button", { name: "More for Home" })
    );
    await screen.findByRole("menu");
    const reached = new Set<Element>();
    for (let step = 0; step < 6; step += 1) {
      await userEvent.keyboard("{ArrowDown}");
      if (document.activeElement !== null) reached.add(document.activeElement);
    }
    expect(reached.has(screen.getByRole("menuitem", { name: "Delete…" }))).toBe(
      true
    );

    const described = (name: string) => {
      const entry = screen.getByRole("menuitem", { name });
      const id = entry.getAttribute("aria-describedby") ?? "";
      return document.getElementById(id)?.textContent;
    };
    expect(described("Delete…")).toBe("Open another page to delete this one.");
    expect(described("Duplicate")).toBe(COPIES_PUBLISHED);

    // Choosing it does nothing, and the menu stays open to say why.
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(client.deletePage).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("renames in place: Enter keeps the title, and the list reads again", async () => {
    const about = item("b", "About");
    await mount([item("a", "Home"), about]);
    client.renamePage.mockResolvedValue(item("b", "About us"));
    await choose("About", "Rename");
    const field = screen.getByRole("textbox", { name: "Page title" });
    expect((field as HTMLInputElement).value).toBe("About");

    const readsBefore = reads.length;
    await userEvent.clear(field);
    await userEvent.type(field, "About us{Enter}");
    expect(client.renamePage).toHaveBeenCalledWith(about, "About us");
    expect(client.renamePage).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(reads.length).toBe(readsBefore + 1));
  });

  it("renames in place: near 200 characters it counts what is left, and past it refuses on the field, keeping the text", async () => {
    await mount([item("a", "Home"), item("b", "About")]);
    await choose("About", "Rename");
    const field = screen.getByRole("textbox", { name: "Page title" });
    const left = () =>
      field.parentElement?.querySelector("[data-slot=title-characters-left]")
        ?.textContent;
    await userEvent.clear(field);
    await userEvent.paste("t".repeat(201));
    expect(left()).toBe("1 character over the limit");
    const problem = screen.getByRole("alert");
    expect(problem.textContent).toBe("Title must be 200 characters or less.");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect((field.getAttribute("aria-describedby") ?? "").split(" ")).toContain(
      problem.id
    );

    // Enter keeps nothing: the field stays, with all 201 characters.
    await userEvent.keyboard("{Enter}");
    expect(client.renamePage).not.toHaveBeenCalled();
    expect((field as HTMLInputElement).value).toHaveLength(201);

    await userEvent.type(field, "{Backspace}");
    expect(left()).toBe("0 characters left");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("renames in place: the count and the refusal wait for an input method's composition to end", async () => {
    await mount([item("a", "Home"), item("b", "About")]);
    await choose("About", "Rename");
    const field = screen.getByRole("textbox", { name: "Page title" });
    await userEvent.clear(field);
    await userEvent.paste("t".repeat(200));
    fireEvent.compositionStart(field);
    fireEvent.change(field, { target: { value: `${"t".repeat(200)}\u06A9` } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.compositionEnd(field);
    expect(screen.getByRole("alert").textContent).toBe(
      "Title must be 200 characters or less."
    );
  });

  it("renames in place: a title of spaces is refused on the field, not taken as no change", async () => {
    await mount([item("a", "Home"), item("b", "About")]);
    await choose("About", "Rename");
    const field = screen.getByRole("textbox", { name: "Page title" });
    await userEvent.clear(field);
    await userEvent.type(field, "   {Enter}");
    expect(screen.getByRole("alert").textContent).toBe(
      "Give the page a title."
    );
    expect(screen.getByRole("textbox", { name: "Page title" })).toBe(field);
    expect(client.renamePage).not.toHaveBeenCalled();
  });

  it("renames in place: the server's refusal of the title is said on the field, not elsewhere", async () => {
    await mount([item("a", "Home"), item("b", "About")]);
    client.renamePage.mockRejectedValue(
      Object.assign(new Error("Validation failed."), {
        issues: [
          {
            path: "title",
            message: "This title is too long to save. Shorten it.",
          },
        ],
      })
    );
    await choose("About", "Rename");
    const field = screen.getByRole("textbox", { name: "Page title" });
    await userEvent.clear(field);
    await userEvent.type(field, "About us{Enter}");
    const problem = await screen.findByRole("alert");
    expect(problem.textContent).toBe(
      "This title is too long to save. Shorten it."
    );
    expect(field.parentElement?.contains(problem)).toBe(true);
    expect(screen.queryByText(/Couldn't rename/)).toBeNull();
    // Leaving the field sends the refused title no second time.
    await userEvent.tab();
    expect(client.renamePage).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "Page title" })).toBeTruthy();
  });

  it("renames in place: while a rename is on its way, the field takes no more typing", async () => {
    const about = item("b", "About");
    await mount([item("a", "Home"), about]);
    let land: (page: PageItem) => void = () => {};
    client.renamePage.mockReturnValue(
      new Promise<PageItem>(resolve => {
        land = resolve;
      })
    );
    await choose("About", "Rename");
    const field = screen.getByRole("textbox", { name: "Page title" });
    await userEvent.clear(field);
    await userEvent.type(field, "About us{Enter}");
    expect(client.renamePage).toHaveBeenCalledWith(about, "About us");
    // Typed while it is on its way: not taken, so nothing typed is lost.
    await userEvent.type(field, " and more");
    expect((field as HTMLInputElement).value).toBe("About us");
    expect(field.getAttribute("aria-busy")).toBe("true");
    land(item("b", "About us"));
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "Page title" })).toBeNull()
    );
  });

  it("renames in place: Escape leaves the title as it was", async () => {
    await mount([item("a", "Home"), item("b", "About")]);
    await choose("About", "Rename");
    const field = screen.getByRole("textbox", { name: "Page title" });
    await userEvent.clear(field);
    await userEvent.type(field, "Something else{Escape}");
    expect(screen.queryByRole("textbox", { name: "Page title" })).toBeNull();
    expect(screen.getByRole("button", { name: "About" })).toBeTruthy();
    expect(client.renamePage).not.toHaveBeenCalled();
  });

  it("asks for Settings, rather than renaming, on the page being edited", async () => {
    identity = { kind: "collection", slug: "pages", documentId: "a" };
    await mount([item("a", "Home"), item("b", "About")]);
    expect(settingsCount()).toBe("none");
    await choose("Home", "Rename");
    expect(settingsCount()).toBe("1");
    expect(screen.queryByRole("textbox", { name: "Page title" })).toBeNull();
    expect(client.renamePage).not.toHaveBeenCalled();
    await choose("Home", "Rename");
    expect(settingsCount()).toBe("2");
  });

  it("opens another page's Settings at that page, and this page's here", async () => {
    identity = { kind: "collection", slug: "pages", documentId: "a" };
    await mount([item("a", "Home"), item("b", "About")]);
    await choose("About", "Settings");
    expect(navigateTo).toHaveBeenCalledWith(`${address("b")}&settings=1`);
    expect(settingsCount()).toBe("none");

    await choose("Home", "Settings");
    expect(settingsCount()).toBe("1");
    expect(navigateTo).toHaveBeenCalledTimes(1);
  });

  it("opens with Settings up when it arrived for them", async () => {
    window.history.replaceState({}, "", "/?field=content&settings=1");
    await mount([item("a", "Home")]);
    expect(settingsCount()).toBe("1");
  });

  it("deletes only once asked, naming the page", async () => {
    const about = item("b", "About");
    await mount([item("a", "Home"), about]);
    client.deletePage.mockResolvedValue(about);

    await choose("About", "Delete…");
    const confirm = await screen.findByRole("alertdialog", {
      name: "Delete “About”?",
    });
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Cancel" })
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(client.deletePage).not.toHaveBeenCalled();

    await choose("About", "Delete…");
    const readsBefore = reads.length;
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete page",
      })
    );
    expect(client.deletePage).toHaveBeenCalledWith(about);
    await waitFor(() => expect(reads.length).toBe(readsBefore + 1));
    expect(navigateTo).not.toHaveBeenCalled();
  });

  it("offers no Delete on the page being edited, and says why", async () => {
    // Deleting it under the editor would leave the author on a page that is
    // gone, or, when unsaved work asks first, delete one they chose to keep.
    identity = { kind: "collection", slug: "pages", documentId: "a" };
    await mount([item("a", "Home"), item("b", "About")]);
    await userEvent.click(
      screen.getByRole("button", { name: "More for Home" })
    );
    const remove = await screen.findByRole("menuitem", { name: "Delete…" });
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    expect(
      within(remove).getByText("Open another page to delete this one.")
    ).toBeTruthy();
    await userEvent.click(remove);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(client.deletePage).not.toHaveBeenCalled();
  });

  it("deletes the page being edited through the editor's own Delete, once asked", async () => {
    identity = { kind: "collection", slug: "pages", documentId: "a" };
    const run = vi.fn(() => Promise.resolve({ ok: true }));
    documentActions = { actions: [{ id: "delete", label: "Delete" }], run };
    await mount([item("a", "Home"), item("b", "About")]);

    await choose("Home", "Delete…");
    const confirm = await screen.findByRole("alertdialog", {
      name: "Delete “Home”?",
    });
    expect(run).not.toHaveBeenCalled();
    await userEvent.click(
      within(confirm).getByRole("button", { name: "Delete page" })
    );
    await waitFor(() => expect(run).toHaveBeenCalledWith("delete"));
    // The editor's Delete, with its holds and its way back to the list; not
    // the row's own delete.
    expect(client.deletePage).not.toHaveBeenCalled();
  });

  it("holds the page being edited's Delete for the editor's own reason", async () => {
    identity = { kind: "collection", slug: "pages", documentId: "a" };
    const run = vi.fn(() => Promise.resolve({ ok: true }));
    documentActions = {
      actions: [
        {
          id: "delete",
          label: "Delete",
          disabledReason: "This document is being edited elsewhere",
        },
      ],
      run,
    };
    await mount([item("a", "Home"), item("b", "About")]);
    await userEvent.click(
      screen.getByRole("button", { name: "More for Home" })
    );
    const remove = await screen.findByRole("menuitem", { name: "Delete…" });
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    expect(
      within(remove).getByText("This document is being edited elsewhere")
    ).toBeTruthy();
    await userEvent.click(remove);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it("says plainly when an action is refused", async () => {
    await mount([item("a", "Home"), item("b", "About")]);
    client.duplicatePage.mockRejectedValue(new Error("You can't add pages."));
    await choose("About", "Duplicate");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't duplicate \"About\". You can't add pages."
    );
    expect(navigateTo).not.toHaveBeenCalled();
  });
});

describe("the homepage in the Pages panel", () => {
  const homeIs = (id: string, title: string) => {
    homeRead = {
      state: "ready",
      mode: "pages",
      pages: "pages",
      page: {
        collection: "pages",
        id,
        title,
        slug: "home",
        status: "published",
      },
    };
  };

  it("pins the homepage first, with a house in place of the page icon", async () => {
    homeIs("h", "Home");
    await mount([
      item("a", "About", { status: "published" }),
      item("h", "Home", { status: "published" }),
    ]);
    const titles = screen
      .getAllByRole("listitem")
      .map(li => within(li).getAllByRole("button")[0]?.textContent);
    expect(titles.slice(0, 2)).toEqual(["Home", "About"]);
    expect(
      within(row("Home")).getByRole("img", { name: "Homepage" })
    ).toBeTruthy();
    expect(
      within(row("About")).queryByRole("img", { name: "Homepage" })
    ).toBeNull();
  });

  it("sets a published page as the homepage once asked, naming the one it replaces", async () => {
    homeIs("h", "Home");
    setHomePage.mockResolvedValue({ page: "a", previous: "h" });
    await mount([
      item("h", "Home", { status: "published" }),
      item("a", "About", { status: "published" }),
    ]);
    await choose("About", "Set as homepage…");
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByText('Set "About" as the homepage?')
    ).toBeTruthy();
    expect(
      within(dialog).getByText('This replaces the current homepage: "Home".')
    ).toBeTruthy();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Set homepage" })
    );
    await waitFor(() => expect(setHomePage).toHaveBeenCalledWith("a"));
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("Homepage updated.")
    );
  });

  it("sets nothing when the question is cancelled", async () => {
    await mount([item("a", "About", { status: "published" })]);
    await choose("About", "Set as homepage…");
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Cancel" })
    );
    expect(setHomePage).not.toHaveBeenCalled();
  });

  it("offers no Set as homepage on the homepage, and keeps its Delete unavailable, saying why", async () => {
    homeIs("h", "Home");
    await mount([item("h", "Home", { status: "published" })]);
    await userEvent.click(
      screen.getByRole("button", { name: "More for Home" })
    );
    await screen.findByRole("menu");
    expect(
      screen.queryByRole("menuitem", { name: "Set as homepage…" })
    ).toBeNull();
    const remove = screen.getByRole("menuitem", { name: "Delete…" });
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    const note = document.getElementById(
      remove.getAttribute("aria-describedby") ?? ""
    );
    expect(note?.textContent).toBe("Set another homepage first");
  });

  it("keeps Set as homepage unavailable on a draft, saying to publish it first", async () => {
    await mount([item("d", "Draft", { status: "draft", state: "draft" })]);
    await userEvent.click(
      screen.getByRole("button", { name: "More for Draft" })
    );
    const entry = await screen.findByRole("menuitem", {
      name: "Set as homepage…",
    });
    expect(entry.getAttribute("aria-disabled")).toBe("true");
    const note = document.getElementById(
      entry.getAttribute("aria-describedby") ?? ""
    );
    expect(note?.textContent).toBe("Publish this page first");
    await userEvent.click(entry);
    expect(setHomePage).not.toHaveBeenCalled();
  });

  it("offers Set as homepage only on the Pages collection's pages, not another collection's entries", async () => {
    await mount([
      item("a", "About", { status: "published" }),
      item("p", "Post", {
        collection: "posts",
        collectionLabel: "Posts",
        status: "published",
      }),
    ]);
    await userEvent.click(
      screen.getByRole("button", { name: "More for Post" })
    );
    await screen.findByRole("menu");
    expect(
      screen.queryByRole("menuitem", { name: "Set as homepage…" })
    ).toBeNull();
  });

  it("offers no homepage controls where the site's code serves /", async () => {
    homeRead = { state: "ready", page: null, mode: "code" };
    await mount([item("a", "About", { status: "published" })]);
    await userEvent.click(
      screen.getByRole("button", { name: "More for About" })
    );
    await screen.findByRole("menu");
    expect(
      screen.queryByRole("menuitem", { name: "Set as homepage…" })
    ).toBeNull();
  });
});

describe("typing in the search without a pause", () => {
  it("keeps every key typed faster than React can draw between keys", async () => {
    // Keys arriving faster than the scheduler gets a turn: each one is drawn
    // at once, and nothing the search schedules for later may pile up across
    // them. Work left waiting after each key's drawing counted, to React, as
    // an update nested in the one before; past fifty in a row it refused the
    // next key's update ("Maximum update depth exceeded") and the field put
    // the previous text back.
    await mount([item("a", "Home"), item("b", "About")]);
    const field = screen.getByRole("textbox", {
      name: "Search pages",
    }) as HTMLInputElement;
    const typed =
      "the summer sale of 2026, its products, every item in it, and the newsletter page";
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const reported: unknown[] = [];
    const consoleLines: string[] = [];
    const onError = (event: ErrorEvent) => {
      reported.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", onError);
    const actEnvironment = (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT;
    // Outside `act`, as a browser delivers keys: each event is handled and
    // drawn on its own, and nothing scheduled for later runs in between.
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = false;
    try {
      for (let at = 1; at <= typed.length; at += 1) {
        setValue?.call(field, typed.slice(0, at));
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } finally {
      (
        globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
      ).IS_REACT_ACT_ENVIRONMENT = actEnvironment;
      window.removeEventListener("error", onError);
      // Read before the spy is restored, which forgets its calls.
      consoleLines.push(
        ...errors.mock.calls.map(call => call.map(String).join(" "))
      );
      errors.mockRestore();
    }
    // A refused update reported anywhere fails this, the console included.
    expect(
      consoleLines.filter(line => /Maximum update depth|#185/.test(line))
    ).toEqual([]);
    expect(reported.map(String)).toEqual([]);
    expect(field.value).toBe(typed);
  });
});

describe("keys typed in and around the panel", () => {
  /**
   * A focusable stand-in for a place outside the panel: the canvas with a
   * block selected, or a part of a popup in the editor's overlay host that a
   * click left focus on without reaching its field.
   */
  function outside(slot?: string): HTMLElement {
    const place = document.createElement("div");
    place.tabIndex = 0;
    if (slot !== undefined) place.setAttribute("data-slot", slot);
    document.body.append(place);
    return place;
  }

  it("follows the Content link on Enter, and not on Space, so a phrase typed on it goes nowhere", async () => {
    await mount([item("a", "Home"), post("b", "Blog post")]);
    const link = screen.getByRole("link", {
      name: "Make new posts in Content",
    });
    link.focus();

    // Space is not how a link is followed: it scrolls the page.
    await userEvent.keyboard("Footer raised");
    expect(navigateTo).not.toHaveBeenCalled();

    // The control: Enter follows it, as the browser clicks a focused link.
    await userEvent.keyboard("{Enter}");
    expect(navigateTo).toHaveBeenCalledWith("/admin/collections/posts");
  });

  it("opens a page row, a real button, on Space or Enter only while the row has focus", async () => {
    await mount([item("a", "Home"), item("b", "About")]);
    try {
      for (const place of [outside(), outside("builder-overlay-host")]) {
        place.focus();
        await userEvent.keyboard(" {Enter}background");
      }
      expect(navigateTo).not.toHaveBeenCalled();

      const about = screen.getByRole("button", { name: "About" });
      about.focus();
      // Letters on the row are no way to open it.
      await userEvent.keyboard("background");
      expect(navigateTo).not.toHaveBeenCalled();
      // The control: Space and Enter activate a focused button, as standard.
      await userEvent.keyboard(" ");
      await userEvent.keyboard("{Enter}");
      expect(navigateTo.mock.calls).toEqual([[address("b")], [address("b")]]);
    } finally {
      for (const place of document.querySelectorAll("body > div[tabindex]")) {
        place.remove();
      }
    }
  });
});
