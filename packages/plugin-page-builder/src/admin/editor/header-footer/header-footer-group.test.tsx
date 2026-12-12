// @vitest-environment jsdom
/**
 * The Pages panel's "Header & footer" group, as an author meets it: a row
 * per set with its picture, name and note, the site default marked, "+ New
 * header & footer" last, folding, and hidden from an author who may not read
 * sets.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render as renderPlain,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LayoutChoicesResponse } from "../../../layout-choices-contract";
import type { LayoutPageCountsResponse } from "../../../layout-counts-contract";

interface RouteRead {
  plugin: string;
  path: string;
}
const routeReads: RouteRead[] = [];
const refetch = vi.fn();
let choices: { data?: unknown; error?: unknown } = {};
let counts: { data?: unknown; error?: unknown } = {};
let siteSettings: { data?: unknown; error?: unknown } = {};

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  usePluginRoute: (read: RouteRead) => {
    routeReads.push(read);
    const answer = read.path.startsWith("/layouts/counts")
      ? counts
      : read.path.startsWith("/site/settings")
        ? siteSettings
        : choices;
    return {
      data: answer.data,
      error: answer.error ?? null,
      pending: answer.data === undefined && answer.error === undefined,
      fetching: false,
      refetch,
    };
  },
}));

vi.mock("../../header-footer-pictures", () => ({
  useSetPictures: () => (picture: readonly { componentId: string }[]) => (
    <span data-testid="set-picture">
      {picture.map(region => region.componentId).join("+")}
    </span>
  ),
}));

const setWrites = vi.hoisted(() => ({
  renameLayout: vi.fn(async (id: string, title: string) => ({ id, title })),
  duplicateLayout: vi.fn(async (id: string) => ({
    id: `${id}-copy`,
    title: "Copy of Landing",
  })),
}));
vi.mock("../../layout-writes-client", () => setWrites);

const flows = vi.hoisted(() => ({
  makeDefault: vi.fn(),
  remove: vi.fn(),
  removeArgs: [] as Array<{
    entryId: string | null;
    published: boolean;
    leave: (action: "delete" | "unpublish", moved: readonly string[]) => void;
    afterStoppedMove?: (mayHaveMoved: readonly string[]) => void;
  }>,
}));
vi.mock("../../make-default-action", () => ({
  useMakeDefaultFlow: () => ({ start: flows.makeDefault, dialog: null }),
}));
vi.mock("../../RemoveLayoutAction", () => ({
  useRemoveLayout: (args: {
    entryId: string | null;
    published: boolean;
    leave: (action: "delete" | "unpublish", moved: readonly string[]) => void;
    afterStoppedMove?: (mayHaveMoved: readonly string[]) => void;
  }) => {
    flows.removeArgs.push(args);
    return { open: () => flows.remove(args.entryId), dialog: null };
  },
}));

const dropped = vi.hoisted(() => vi.fn());
vi.mock("../../page-layout", async importOriginal => ({
  ...(await importOriginal<typeof import("../../page-layout")>()),
  dropPageChoiceOf: dropped,
}));

const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@nextlyhq/ui", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/ui")>()),
  toast: toasts,
}));

Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};

const { HeaderFooterGroup } = await import("./header-footer-group");
const { setUnsavedPageChoice } = await import("../../page-layout");

/** The admin's query client, kept per test, so a test can see what it asks. */
let queryClient = new QueryClient();

/** Drawn inside the admin's query client, as the panel is. */
function render(ui: ReactNode) {
  const result = renderPlain(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>
  );
  return {
    ...result,
    rerender: (next: ReactNode) =>
      result.rerender(
        <QueryClientProvider client={queryClient}>{next}</QueryClientProvider>
      ),
  };
}

const set = (
  id: string,
  title: string,
  extra: Record<string, unknown> = {}
) => ({
  id,
  title,
  published: true,
  draftChangesNotLive: false,
  areasFilled: ["header"],
  regions: [{ area: "header", componentId: `h-${id}` }],
  ...extra,
});

function answer(items: ReturnType<typeof set>[], defaultLayout = "main") {
  choices = {
    data: {
      items,
      meta: {
        defaultLayout,
        defaultUnreadable: false,
        layoutsCollection: "layouts",
        canUpdateLayouts: rights.update,
        canCreateLayouts: rights.create,
        canDeleteAnyLayout: rights.delete,
        more: false,
        matched: items.map(item => item.id),
        regionComponents: {},
        regionDefinitions: {},
      },
    } as unknown as LayoutChoicesResponse,
  };
}

const folds = { folded: new Set<string>(), onFold: vi.fn() };
/** What the author may do to sets. */
const rights = {
  update: true,
  create: true,
  delete: true,
  chooseDefault: true,
};

beforeEach(() => {
  queryClient = new QueryClient();
  rights.update = true;
  rights.create = true;
  rights.delete = true;
  rights.chooseDefault = true;
  flows.makeDefault.mockClear();
  flows.remove.mockClear();
  flows.removeArgs.length = 0;
  siteSettings = {
    get data() {
      return {
        mayManageSite: true,
        mayChooseDefaultLayout: rights.chooseDefault,
      };
    },
  };
  setWrites.renameLayout.mockClear();
  setWrites.duplicateLayout.mockClear();
  toasts.success.mockClear();
  toasts.error.mockClear();
  routeReads.length = 0;
  refetch.mockClear();
  folds.folded = new Set();
  folds.onFold.mockClear();
  answer([
    set("main", "Main"),
    set("landing", "Landing"),
    set("promo", "Promo", { draftChangesNotLive: true }),
    set("campaign", "Campaign", { published: false }),
    set("big", "Big"),
  ]);
  counts = {
    data: {
      main: { pages: 11, floor: false },
      landing: { pages: 1, floor: false },
      promo: { pages: 4, floor: false },
      campaign: { pages: 0, floor: false },
      big: { pages: 200, floor: true },
    } satisfies LayoutPageCountsResponse,
  };
});
afterEach(cleanup);

/** The group's set rows, in order, by what each says. */
function rows(): HTMLElement[] {
  return within(
    screen.getByRole("list", { name: "Headers & footers" })
  ).getAllByRole("listitem");
}

describe("the Header & footer group", () => {
  it("asks for every set's picture and changes in one read, and the counts", () => {
    render(<HeaderFooterGroup folds={folds} />);
    const paths = routeReads.map(read => read.path);
    expect(paths).toContain("/layouts/choices?pictures=1&drafts=1");
    expect(paths).toContain("/layouts/counts");
  });

  it("notes each set: the default and its pages, the others' pages, a draft and changes not published", () => {
    render(<HeaderFooterGroup folds={folds} />);
    const notes = rows().map(row => row.textContent);
    expect(notes).toEqual([
      // The default by that name alone, never its stored one.
      expect.stringContaining("Site defaultSite default · 11 pages"),
      expect.stringContaining("Header & footer: Landing1 page"),
      expect.stringContaining(
        "Header & footer: Promo4 pages · Changes not published"
      ),
      expect.stringContaining("Header & footer: CampaignNot used · Draft"),
      expect.stringContaining("Header & footer: BigAt least 200 pages"),
      expect.stringContaining("New header & footer"),
    ]);
  });

  it("marks every header & footer Linked, said after its name", () => {
    render(<HeaderFooterGroup folds={folds} />);
    const links = screen
      .getAllByRole("link")
      .filter(link => link.closest("li")?.querySelector(".nx-reuse-mark"));
    expect(links).toHaveLength(5);
    for (const link of links) {
      expect(link.querySelector(".nx-reuse-mark")?.textContent).toBe("Linked");
      expect(
        document.getElementById(link.getAttribute("aria-describedby") ?? "")
          ?.textContent
      ).toBe("Linked");
    }
    // The name is still the header & footer's own, with no mark in it.
    expect(
      screen.getByRole("link", { name: /^Site default.*11 pages$/ })
    ).toBeTruthy();
  });

  it("draws each set's picture, from its regions", () => {
    render(<HeaderFooterGroup folds={folds} />);
    expect(
      screen.getAllByTestId("set-picture").map(picture => picture.textContent)
    ).toEqual(["h-main", "h-landing", "h-promo", "h-campaign", "h-big"]);
  });

  it("opens a set in the builder, with the way back to the page it was opened from", () => {
    window.history.replaceState(
      null,
      "",
      "/admin/collections/pages/home/builder?section=s1"
    );
    render(<HeaderFooterGroup folds={folds} here="Home" />);
    const landing = screen.getByRole("link", {
      name: /^Header & footer: Landing/,
    });
    const href = landing.getAttribute("href") ?? "";
    expect(href.split("?")[0]).toBe(
      "/admin/collections/layouts/landing/in-builder"
    );
    const back = new URLSearchParams(href.split("?")[1]);
    // Back to the page, not to the section the author was on.
    expect(back.get("return")).toBe("/admin/collections/pages/home/builder");
    expect(back.get("from")).toBe("Home");
    // In the same tab: it is opened as another page is.
    expect(landing.getAttribute("target")).toBeNull();
  });

  it("marks the set whose own screen is open", () => {
    render(<HeaderFooterGroup folds={folds} currentSetId="landing" />);
    expect(
      screen
        .getByRole("link", { name: /^Header & footer: Landing/ })
        .getAttribute("aria-current")
    ).toBe("page");
    expect(
      screen
        .getByRole("link", { name: /^Site default/ })
        .getAttribute("aria-current")
    ).toBeNull();
  });

  it("asks for a new set's name and start, offering a copy of the site default", async () => {
    render(<HeaderFooterGroup folds={folds} />);
    await userEvent.click(
      screen.getByRole("button", { name: /New header & footer/ })
    );
    const dialog = screen.getByRole("dialog", { name: "New header & footer" });
    expect(within(dialog).getByRole("textbox", { name: "Name" })).toBeTruthy();
    expect(
      within(dialog)
        .getAllByRole("radio")
        .map(radio => radio.closest("div")?.textContent)
    ).toEqual([
      expect.stringContaining("A copy of the site default"),
      expect.stringContaining("The starter header and footer"),
      expect.stringContaining("Empty"),
    ]);
  });

  it("offers no new set to an author who may not make one", () => {
    rights.create = false;
    answer([set("main", "Main")]);
    render(<HeaderFooterGroup folds={folds} />);
    expect(
      screen.queryByRole("button", { name: /New header & footer/ })
    ).toBeNull();
  });

  it("asks both reads again when the author comes back from a set's form", () => {
    render(<HeaderFooterGroup folds={folds} />);
    refetch.mockClear();
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    // The sets and their counts.
    expect(refetch).toHaveBeenCalledTimes(2);
  });

  it("says when more sets exist than it lists, and where to see them all", () => {
    const listed = [set("main", "Main")];
    answer(listed);
    (choices.data as { meta: { more: boolean } }).meta.more = true;
    render(<HeaderFooterGroup folds={folds} />);
    const all = screen.getByRole("link", {
      name: /See every header & footer/,
    });
    expect(all.getAttribute("href")).toBe("/admin/collections/layouts");
    expect(all.textContent).toContain("Showing the first 1.");
  });

  it("is hidden from an author who may not read sets", () => {
    choices = { error: Object.assign(new Error("No"), { status: 403 }) };
    const { container } = render(<HeaderFooterGroup folds={folds} />);
    expect(container.textContent).toBe("");
  });

  it("says when the sets could not be read, with a way to try again", () => {
    choices = { error: Object.assign(new Error("Boom"), { status: 500 }) };
    render(<HeaderFooterGroup folds={folds} />);
    expect(
      screen.getByText(/Couldn.t load the headers & footers\./)
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("folds, and is drawn folded as the author left it", async () => {
    const { rerender } = render(<HeaderFooterGroup folds={folds} />);
    await act(async () => {
      await userEvent.click(
        screen.getByRole("button", { name: "Header & footer, 5" })
      );
    });
    expect(folds.onFold).toHaveBeenCalledWith("header-footer", true);
    folds.folded = new Set(["header-footer"]);
    rerender(<HeaderFooterGroup folds={{ ...folds }} />);
    expect(
      screen
        .getByRole("button", { name: "Header & footer, 5" })
        .getAttribute("aria-expanded")
    ).toBe("false");
    expect(
      screen.queryByRole("list", { name: "Headers & footers" })
    ).toBeNull();
  });
});

/** What a row calls a set: the default (Main) by that, the others by name. */
function shownAs(title: string): string {
  return title === "Main" ? "Site default" : `Header & footer: ${title}`;
}

/** A set row's menu, opened. */
async function openMenu(title: string) {
  await userEvent.click(
    screen.getByRole("button", { name: `More for ${shownAs(title)}` })
  );
}

describe("a set's menu", () => {
  it("offers Open, Rename and Duplicate to an author who may change and make sets", async () => {
    render(<HeaderFooterGroup folds={folds} />);
    await openMenu("Landing");
    expect(
      screen.getAllByRole("menuitem").map(entry => entry.textContent)
    ).toEqual(["Open", "Make site default", "Rename", "Duplicate", "Delete…"]);
  });

  it("offers neither Rename without the right to change sets nor Duplicate without the right to make them", async () => {
    rights.update = false;
    rights.create = false;
    rights.delete = false;
    rights.chooseDefault = false;
    answer([set("main", "Main"), set("landing", "Landing")]);
    render(<HeaderFooterGroup folds={folds} />);
    await openMenu("Landing");
    expect(
      screen.getAllByRole("menuitem").map(entry => entry.textContent)
    ).toEqual(["Open"]);
  });

  it("renames a set in place, then reads the sets again", async () => {
    render(<HeaderFooterGroup folds={folds} />);
    await openMenu("Landing");
    await userEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    const field = await screen.findByRole("textbox", {
      name: "Header & footer name",
    });
    await userEvent.clear(field);
    await userEvent.type(field, "Launch{Enter}");
    expect(setWrites.renameLayout).toHaveBeenCalledWith("landing", "Launch");
    await vi.waitFor(() => expect(refetch).toHaveBeenCalled());
    // The list still reads the live name; the row shows the saved one.
    expect(
      screen.getByRole("link", { name: /^Header & footer: Launch/ })
    ).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: /^Header & footer: Landing/ })
    ).toBeNull();
  });

  it("offers Rename to an author whose rule lets them update some sets", async () => {
    rights.update = false;
    answer([set("main", "Main"), set("landing", "Landing")]);
    (
      choices.data as { meta: { canUpdateAnyLayout?: boolean } }
    ).meta.canUpdateAnyLayout = true;
    render(<HeaderFooterGroup folds={folds} />);
    await openMenu("Landing");
    expect(
      screen.getAllByRole("menuitem").map(entry => entry.textContent)
    ).toContain("Rename");
  });

  it("copies a set, says so, then reads the sets again", async () => {
    render(<HeaderFooterGroup folds={folds} />);
    refetch.mockClear();
    await openMenu("Landing");
    await userEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
    expect(setWrites.duplicateLayout).toHaveBeenCalledWith("landing");
    await vi.waitFor(() =>
      expect(toasts.success).toHaveBeenCalledWith(
        "Header & footer: Copy of Landing was made."
      )
    );
    expect(refetch).toHaveBeenCalled();
  });

  it("says why a write was refused", async () => {
    setWrites.duplicateLayout.mockRejectedValueOnce(new Error("Not allowed."));
    render(<HeaderFooterGroup folds={folds} />);
    await openMenu("Landing");
    await userEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
    await vi.waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith("Not allowed.")
    );
  });

  it("makes a published set the site default through the list's own flow", async () => {
    render(<HeaderFooterGroup folds={folds} />);
    await openMenu("Landing");
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Make site default" })
    );
    expect(flows.makeDefault).toHaveBeenCalledWith({
      id: "landing",
      title: "Landing",
      published: true,
    });
  });

  it("offers a draft set Publish it, then make default, and the default neither", async () => {
    render(<HeaderFooterGroup folds={folds} />);
    await openMenu("Campaign");
    expect(
      screen.getByRole("menuitem", { name: "Publish it, then make default" })
    ).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await openMenu("Main");
    expect(
      screen.queryByRole("menuitem", { name: /make default|Make site default/ })
    ).toBeNull();
  });

  it("opens the set's removal, and refuses the site default's with the reason", async () => {
    render(<HeaderFooterGroup folds={folds} />);
    await openMenu("Landing");
    await userEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    expect(flows.remove).toHaveBeenCalledWith("landing");
    await openMenu("Main");
    await userEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    expect(flows.remove).not.toHaveBeenCalledWith("main");
    expect(toasts.error).toHaveBeenCalledWith(
      "This is the site default. Make another header & footer the default before deleting it."
    );
  });

  it("asks the page's own set read again after a write, so the canvas draws the new default", async () => {
    // The canvas's read, as the admin caches a plugin route's read.
    const canvasKey = [
      "plugin-route",
      "/admin/api/plugins/@nextlyhq/plugin-page-builder/layouts/choices?selected=main",
    ];
    queryClient.setQueryData(canvasKey, { items: [] });
    const other = ["plugin-route", "/admin/api/plugins/other/layouts/choices"];
    queryClient.setQueryData(other, { items: [] });
    render(<HeaderFooterGroup folds={folds} />);
    await openMenu("Landing");
    await userEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
    await vi.waitFor(() =>
      expect(queryClient.getQueryState(canvasKey)?.isInvalidated).toBe(true)
    );
    expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);
  });

  it("reads the page being edited again when a removal moved it onto the default", () => {
    const reload = vi.fn();
    const location = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...location, reload },
    });
    try {
      render(<HeaderFooterGroup folds={folds} currentPageId="current" />);
      const landing = flows.removeArgs.findLast(
        args => args.entryId === "landing"
      );
      // Another page moved: the panel reads its sets again, no reload.
      act(() => landing?.leave("delete", ["other"]));
      expect(reload).not.toHaveBeenCalled();
      // The page being edited moved: it is read again.
      refetch.mockClear();
      act(() => landing?.leave("delete", ["other", "current"]));
      expect(reload).toHaveBeenCalledTimes(1);
      // Read again before the reload, so a cancelled one leaves nothing stale.
      expect(refetch).toHaveBeenCalled();
      // A move stopped part way, which may have moved the page being edited.
      act(() => landing?.afterStoppedMove?.(["current"]));
      expect(reload).toHaveBeenCalledTimes(2);
      act(() => landing?.afterStoppedMove?.(["other"]));
      expect(reload).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: location,
      });
    }
  });
});

describe("a site with one header & footer", () => {
  const site = () =>
    set("main", "Main", {
      areasFilled: ["header", "footer"],
      regions: [
        { area: "header", componentId: "h-main" },
        { area: "footer", componentId: "f-main" },
      ],
    });

  beforeEach(() => {
    answer([site()]);
    counts = { data: { main: { pages: 12, floor: false } } };
    window.history.replaceState(
      null,
      "",
      "/admin/collections/pages/p1/builder"
    );
  });
  afterEach(() => {
    act(() => setUnsavedPageChoice(null));
  });

  it("shows Site header and Site footer, each with its own picture and Used on N pages, and nothing of a list", () => {
    render(<HeaderFooterGroup folds={folds} here="Pricing" />);
    const shown = within(
      screen.getByRole("list", { name: "Header & footer" })
    ).getAllByRole("listitem");
    expect(shown.map(row => row.textContent)).toEqual([
      // Each with the Linked mark, as every header & footer row has.
      "h-mainSite headerUsed on 12 pagesLinked",
      "f-mainSite footerUsed on 12 pagesLinked",
    ]);
    expect(
      screen.queryByRole("list", { name: "Headers & footers" })
    ).toBeNull();
    expect(screen.queryByText(/New header & footer/)).toBeNull();
    expect(screen.queryByText(/Make site default/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^More for/ })).toBeNull();
  });

  it("opens the site's header & footer with the footer selected, and the way back", () => {
    render(<HeaderFooterGroup folds={folds} here="Pricing" />);
    const footer = screen.getByRole("link", { name: /^Site footer/ });
    const [path, query] = (footer.getAttribute("href") ?? "").split("?");
    expect(path).toBe("/admin/collections/layouts/main/in-builder");
    const params = new URLSearchParams(query);
    expect(params.get("part")).toBe("footer");
    expect(params.get("return")).toBe("/admin/collections/pages/p1/builder");
    expect(
      new URLSearchParams(
        screen
          .getByRole("link", { name: /^Site header/ })
          .getAttribute("href")
          ?.split("?")[1]
      ).get("part")
    ).toBe("header");
  });

  it("lists every set as today once there are two, and the one-header view again when back to one", () => {
    const { rerender } = render(<HeaderFooterGroup folds={folds} />);
    answer([site(), set("pricing", "Pricing")]);
    counts = {
      data: {
        main: { pages: 11, floor: false },
        pricing: { pages: 1, floor: false },
      },
    };
    rerender(<HeaderFooterGroup folds={folds} />);
    expect(rows().map(row => row.textContent)).toEqual([
      expect.stringContaining("Site defaultSite default · 11 pages"),
      expect.stringContaining("Header & footer: Pricing1 page"),
      expect.stringContaining("New header & footer"),
    ]);
    answer([site()]);
    rerender(<HeaderFooterGroup folds={folds} />);
    expect(screen.getByRole("link", { name: /^Site header/ })).toBeTruthy();
    expect(
      screen.queryByRole("list", { name: "Headers & footers" })
    ).toBeNull();
  });

  it("keeps the list while it is cut short or the one set is not the default", () => {
    (choices.data as { meta: { more: boolean } }).meta.more = true;
    const { rerender } = render(<HeaderFooterGroup folds={folds} />);
    expect(
      screen.getByRole("list", { name: "Headers & footers" })
    ).toBeTruthy();
    answer([site()], "other");
    rerender(<HeaderFooterGroup folds={folds} />);
    expect(
      screen.getByRole("list", { name: "Headers & footers" })
    ).toBeTruthy();
  });
});

describe("a page's unsaved choice in the counts", () => {
  afterEach(() => {
    act(() => setUnsavedPageChoice(null));
  });

  it("moves the open page from one header & footer's count to the other's before it is saved", () => {
    answer([set("main", "Main"), set("landing", "Landing")]);
    counts = {
      data: {
        main: { pages: 11, floor: false },
        landing: { pages: 3, floor: false },
      },
    };
    render(<HeaderFooterGroup folds={folds} />);
    act(() =>
      setUnsavedPageChoice({
        saved: { layout: null, noHeaderFooter: false },
        chosen: { layout: "landing", noHeaderFooter: false },
      })
    );
    expect(rows().map(row => row.textContent)).toEqual([
      expect.stringContaining("Site default · 10 pages"),
      expect.stringContaining(
        "Header & footer: Landing4 pages · Not saved yet"
      ),
      expect.stringContaining("New header & footer"),
    ]);
  });

  it("counts a page choosing a draft for it and for the site default it falls back to, as the server does", () => {
    answer([
      set("main", "Main"),
      set("campaign", "Campaign", { published: false }),
    ]);
    counts = {
      data: {
        main: { pages: 11, floor: false },
        campaign: { pages: 0, floor: false },
      },
    };
    render(<HeaderFooterGroup folds={folds} />);
    act(() =>
      setUnsavedPageChoice({
        saved: { layout: null, noHeaderFooter: false },
        chosen: { layout: "campaign", noHeaderFooter: false },
      })
    );
    // Still drawn inside the default until the draft is published, so
    // still the default's page too.
    expect(rows()[0]?.textContent).toContain("Site default · 11 pages");
    expect(rows()[1]?.textContent).toContain("Header & footer: Campaign1 page");
  });

  it("says the site default's count as a floor when the page leaves a header & footer the author cannot read", () => {
    answer([set("main", "Main"), set("landing", "Landing")]);
    counts = {
      data: {
        main: { pages: 11, floor: false },
        landing: { pages: 3, floor: false },
      },
    };
    render(<HeaderFooterGroup folds={folds} />);
    act(() =>
      setUnsavedPageChoice({
        // Published or not, the author's list cannot say, so the server's
        // count of the default may never have held this page.
        saved: { layout: "hidden", noHeaderFooter: false },
        chosen: { layout: "landing", noHeaderFooter: false },
      })
    );
    // The server counted the page for the default only if that set is
    // unpublished, which the author's list cannot say: at least 10 either way.
    expect(rows()[0]?.textContent).toContain(
      "Site default · At least 10 pages"
    );
    expect(rows()[1]?.textContent).toContain("Header & footer: Landing4 pages");
  });

  it("moves no count where the page's saved choice is a working draft the counts do not read", () => {
    answer([set("main", "Main"), set("landing", "Landing")]);
    counts = {
      data: {
        main: { pages: 11, floor: false },
        landing: { pages: 3, floor: false },
      },
    };
    render(<HeaderFooterGroup folds={folds} />);
    act(() =>
      setUnsavedPageChoice({
        // The live page may follow the default whatever its draft says, so
        // where it sits in the counts is not known from the form.
        saved: { layout: "landing", noHeaderFooter: false },
        chosen: { layout: null, noHeaderFooter: false },
        savedIsLive: false,
      })
    );
    expect(rows()[0]?.textContent).toContain("Site default · 11 pages");
    expect(rows()[1]?.textContent).toContain("Header & footer: Landing3 pages");
  });

  it("reads the counts again once the page is saved", () => {
    answer([set("main", "Main"), set("landing", "Landing")]);
    render(<HeaderFooterGroup folds={folds} />);
    act(() =>
      setUnsavedPageChoice({
        saved: { layout: null, noHeaderFooter: false },
        chosen: { layout: "landing", noHeaderFooter: false },
      })
    );
    refetch.mockClear();
    act(() => setUnsavedPageChoice(null));
    expect(refetch).toHaveBeenCalled();
  });

  it("counts a page switched to None for no header & footer", () => {
    answer([set("main", "Main"), set("landing", "Landing")]);
    counts = {
      data: {
        main: { pages: 11, floor: false },
        landing: { pages: 3, floor: false },
      },
    };
    render(<HeaderFooterGroup folds={folds} />);
    act(() =>
      setUnsavedPageChoice({
        saved: { layout: "landing", noHeaderFooter: false },
        chosen: { layout: "landing", noHeaderFooter: true },
      })
    );
    expect(rows()[1]?.textContent).toContain("Header & footer: Landing2 pages");
    expect(rows()[0]?.textContent).toContain("Site default · 11 pages");
  });
});

describe("deleting a header & footer the open page has chosen", () => {
  it("takes the page's unsaved choice back to the site's and ends editing it", async () => {
    dropped.mockClear();
    answer([set("main", "Main"), set("landing", "Landing")]);
    render(<HeaderFooterGroup folds={folds} currentPageId="p1" />);
    const landing = flows.removeArgs.find(args => args.entryId === "landing");
    act(() => landing?.leave("delete", []));
    expect(dropped).toHaveBeenCalledWith("landing");
  });
});
