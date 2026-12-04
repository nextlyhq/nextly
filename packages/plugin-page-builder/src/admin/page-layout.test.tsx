// @vitest-environment jsdom
/**
 * The page's Layout picker, as an author meets it in the form, and the regions
 * the editor draws from the same choice.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  FormProvider,
  useForm,
  type Control,
  type FieldValues,
} from "react-hook-form";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  // The person signed in, whom the builder's start-up answers are for.
  useCurrentUserId: () => "ada",
  usePluginRoute: vi.fn(),
  useDocumentIdentity: vi.fn(),
  useDocumentLocale: vi.fn(() => null),
  useDocumentStatus: vi.fn(() => null),
  usePluginClientConfig: () => clientConfig,
  // The right panel's other rows, which these tests do not draw.
  useDocumentField: () => null,
  TargetSlot: () => null,
}));

const ownHeaderWrites = vi.hoisted(() => ({
  makeOwnHeader: vi.fn(async (title: string) => ({
    id: "own",
    title,
    header: { id: "own-h", title: `${title} header` },
  })),
  undoOwnHeader: vi.fn(
    async (): Promise<
      "gone" | "kept" | "in-use" | "unchecked" | "unfinished"
    > => "gone"
  ),
}));
vi.mock("./layout-writes-client", () => ownHeaderWrites);

const toasts = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  message: vi.fn(),
}));
vi.mock("@nextlyhq/ui", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/ui")>()),
  toast: toasts,
}));

/** The plugin's client config, as the site sets it. */
let clientConfig: Record<string, unknown> | undefined;

// Each picture stands for the set it draws, by its regions' components: the
// drawing itself is the pictures module's own test.
vi.mock("./header-footer-pictures", () => ({
  useSetPictures:
    (definitions: Readonly<Record<string, unknown>>, complete: boolean) =>
    (picture: readonly { componentId: string }[]) => (
      <span
        data-testid="picture"
        data-regions={picture.map(region => region.componentId).join(",")}
        // Whether every region's definition was handed in, and whether the
        // reads holding them are done: what the real picture draws from.
        data-defined={String(
          picture.every(region => region.componentId in definitions)
        )}
        data-complete={String(complete)}
      />
    ),
}));

import {
  useDocumentIdentity,
  useDocumentLocale,
  useDocumentStatus,
  usePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";

import {
  LAYOUT_CHOICES_ROUTE_PATH,
  PAGE_COLLECTION_ROUTE_PATH,
  type LayoutChoicesResponse,
} from "../layout-choices-contract";

import {
  dropPageChoiceOf,
  NewPageLayoutPicker,
  PageLayoutPicker,
  usePageChoiceFollowed,
  usePageLayoutAsk,
  usePageLayoutRegions,
  usePageLayoutSettings,
  useSavedPageLayoutAsk,
  useUnsavedPageChoice,
} from "./page-layout";
import { useComponentFacts } from "./component-facts-client";
import { DocumentSettingsPanel } from "./editor/page-settings/document-settings-panel";
import { withBuilderSets } from "./editor/inspector/editor-inspector";
import { ManageSetsContext } from "./editor/header-footer/manage-sets";

const read = vi.mocked(usePluginRoute);
const identity = vi.mocked(useDocumentIdentity);
const documentLocale = vi.mocked(useDocumentLocale);

/** The collection the form under test belongs to, and the site's pages. */
let formCollection = "pages";
let pagesCollection = "pages";

const choices: LayoutChoicesResponse = {
  items: [
    {
      id: "main",
      title: "Main",
      published: true,
      draftChangesNotLive: false,
      areasFilled: ["header"],
      regions: [{ area: "header", componentId: "h" }],
    },
    {
      id: "landing",
      title: "Landing",
      published: true,
      draftChangesNotLive: true,
      areasFilled: ["header", "footer"],
      regions: [
        { area: "header", componentId: "lh" },
        { area: "footer", componentId: "lf" },
      ],
    },
  ],
  meta: {
    defaultLayout: "main",
    layoutsCollection: "layouts",
    canUpdateLayouts: true,
    more: false,
    matched: [],
    defaultUnreadable: false,
    regionComponents: {},
    regionDefinitions: {},
  },
};

function answering(data: LayoutChoicesResponse | undefined, error?: unknown) {
  identity.mockImplementation(() => ({
    kind: "collection",
    slug: formCollection,
  }));
  read.mockImplementation(({ path }) => {
    // The page collection's answer is the site's, whatever the choices say.
    if (path === PAGE_COLLECTION_ROUTE_PATH) {
      return {
        data: { pagesCollection },
        error: null,
        pending: false,
        refetch: () => {},
      } as unknown as ReturnType<typeof usePluginRoute>;
    }
    return {
      data,
      error: error ?? null,
      pending: data === undefined && error === undefined,
      refetch: () => {},
    } as unknown as ReturnType<typeof usePluginRoute>;
  });
}

/** The paths the choices were asked at. */
function choicePaths(): string[] {
  return read.mock.calls
    .map(([request]) => request.path)
    .filter(path => path.startsWith(LAYOUT_CHOICES_ROUTE_PATH));
}

beforeAll(() => {
  // Radix Select measures and captures the pointer; jsdom does neither.
  const proto = Element.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture = () => false;
  proto.releasePointerCapture = () => {};
  proto.scrollIntoView = () => {};
});

beforeEach(() => {
  formCollection = "pages";
  pagesCollection = "pages";
  read.mockClear();
  documentLocale.mockReturnValue(null);
  answering(choices);
});
afterEach(cleanup);

let values: () => FieldValues = () => ({});

function Form({
  defaults,
  children,
}: {
  defaults: FieldValues;
  children: (control: Control<FieldValues>) => ReactNode;
}) {
  const form = useForm({ defaultValues: defaults });
  values = form.getValues;
  return <>{children(form.control)}</>;
}

function renderPicker(
  defaults: FieldValues = { layout: null, noHeaderFooter: false }
) {
  return render(
    <Form defaults={defaults}>
      {control => <PageLayoutPicker control={control} />}
    </Form>
  );
}

/** Open the menu from its trigger. */
async function openMenu() {
  const trigger = screen.getByRole("combobox", { name: "Header & footer" });
  await act(async () => {
    fireEvent.click(trigger);
  });
}

/** An option by its name, the bold first line of its row. */
function optionNamed(name: string): HTMLElement {
  const found = screen
    .getAllByRole("option")
    .find(
      option =>
        option.querySelector('[data-slot="hf-name"]')?.textContent === name
    );
  if (found === undefined) throw new Error(`No option named ${name}`);
  return found;
}

async function choose(name: string) {
  await openMenu();
  await act(async () => {
    fireEvent.click(optionNamed(name));
  });
}

/** Each row: its name, its note, and the regions its picture draws. */
function rows(): { name: string; note: string | null; picture: string }[] {
  return screen.getAllByRole("option").map(option => ({
    name: option.querySelector('[data-slot="hf-name"]')?.textContent ?? "",
    note: option.querySelector('[data-slot="hf-note"]')?.textContent ?? null,
    picture:
      option
        .querySelector('[data-testid="picture"]')
        ?.getAttribute("data-regions") ?? "none",
  }));
}

describe("on a site that draws its header and footer in code", () => {
  afterEach(() => {
    clientConfig = undefined;
  });

  it("draws no Header & footer menu for a page, nor in the New page dialog", () => {
    clientConfig = { siteHeaderFooter: "code" };
    renderPicker();
    expect(
      screen.queryByRole("combobox", { name: "Header & footer" })
    ).toBeNull();
    render(
      <Form defaults={{ layout: null, noHeaderFooter: false }}>
        {control => <NewPageLayoutPicker control={control} />}
      </Form>
    );
    expect(
      screen.queryByRole("combobox", { name: "Header & footer" })
    ).toBeNull();
  });

  it("keeps the page's stored choice as it is", () => {
    clientConfig = { siteHeaderFooter: "code" };
    renderPicker({ layout: "set-2", noHeaderFooter: false });
    expect(values()).toMatchObject({ layout: "set-2", noHeaderFooter: false });
  });
});

// Its searches draw the first answer's 200 Layouts, each with its picture and
// note: 1 to 2.5 s a test locally, and 4 to 5 s on a loaded CI runner, at
// Vitest's 5 s default. Three times that, for this describe alone.
describe("the page's Layout picker", { timeout: 15_000 }, () => {
  it("is one labelled control, described by the line saying which Layout is in effect", () => {
    renderPicker();
    const trigger = screen.getByRole("combobox", { name: "Header & footer" });
    const why = document.getElementById(
      trigger.getAttribute("aria-describedby") ?? ""
    );
    expect(why?.textContent).toBe(
      "Follows the site default, because this page doesn't choose its own header & footer."
    );
    expect(trigger.textContent).toContain("Site default");
  });

  it("writes the Layout and clears the switch when a Layout is chosen", async () => {
    renderPicker({ layout: null, noHeaderFooter: true });
    await choose("Header & footer: Landing");
    expect(values()).toMatchObject({
      layout: "landing",
      noHeaderFooter: false,
    });
  });

  it("lists the site default, a separator, each other set, None, a separator and Manage, each with its picture and note", async () => {
    renderPicker();
    await openMenu();
    expect(rows()).toEqual([
      {
        name: "Site default",
        note: "Follows the site if the default changes",
        picture: "h",
      },
      {
        name: "Header & footer: Landing",
        note: "Header and footer",
        picture: "lh,lf",
      },
      { name: "None", note: "No header or footer", picture: "" },
      // Not a choice: it opens the list of sets.
      { name: "", note: null, picture: "none" },
    ]);
    const list = screen.getByRole("listbox", { name: "Header & footer" });
    const order = [
      ...list.querySelectorAll('[role="option"], [role="separator"]'),
    ].map(element =>
      element.getAttribute("role") === "separator"
        ? "—"
        : (element.querySelector('[data-slot="hf-name"]')?.textContent ??
          element.textContent)
    );
    expect(order).toEqual([
      "Site default",
      "—",
      "Header & footer: Landing",
      "None",
      "—",
      "Manage headers & footers ↗(opens in a new tab)",
    ]);
    // The lines are drawn, but a listbox may own only options and their
    // groups, so a screen reader must not meet them as children of the list.
    const lines = list.querySelectorAll('[role="separator"]');
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line.getAttribute("aria-hidden")).toBe("true");
    }
    expect(within(list).queryAllByRole("separator")).toEqual([]);
  });

  it("shows the current choice in the trigger with its picture, and checks it in the list", async () => {
    renderPicker({ layout: "landing", noHeaderFooter: false });
    const trigger = screen.getByRole("combobox", { name: "Header & footer" });
    expect(trigger.textContent).toBe("Header & footer: Landing");
    expect(
      trigger
        .querySelector('[data-testid="picture"]')
        ?.getAttribute("data-regions")
    ).toBe("lh,lf");
    await openMenu();
    expect(optionNamed("Header & footer: Landing").textContent).toContain(
      "(current)"
    );
    expect(optionNamed("None").textContent).not.toContain("(current)");
  });

  it("opens the list of sets in a new tab from Manage headers & footers", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    renderPicker();
    await openMenu();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("option", { name: /Manage headers & footers/ })
      );
    });
    expect(opened).toHaveBeenCalledWith(
      "/admin/collections/layouts",
      "_blank",
      "noopener"
    );
    opened.mockRestore();
  });

  it("opens the builder's own list of sets, inside the builder, from Manage headers & footers", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    const openSets = vi.fn();
    render(
      <ManageSetsContext.Provider value={openSets}>
        <Form defaults={{ layout: null, noHeaderFooter: false }}>
          {control => <PageLayoutPicker control={control} />}
        </Form>
      </ManageSetsContext.Provider>
    );
    await openMenu();
    const manage = screen.getByRole("option", {
      name: /Manage headers & footers/,
    });
    // Not a new tab here: the Pages panel is in this window.
    expect(manage.textContent).toBe("Manage headers & footers");
    await act(async () => {
      fireEvent.click(manage);
    });
    expect(openSets).toHaveBeenCalledTimes(1);
    expect(opened).not.toHaveBeenCalled();
    opened.mockRestore();
  });

  it("asks for every set's picture once the menu first opens, and not before", async () => {
    renderPicker();
    const pictures = () =>
      read.mock.calls.filter(
        ([request]) =>
          request.path.includes("pictures=1") && request.enabled === true
      );
    expect(pictures()).toEqual([]);
    await openMenu();
    expect(pictures().length).toBeGreaterThan(0);
  });

  it("writes the switch for None", async () => {
    renderPicker({ layout: "landing", noHeaderFooter: false });
    await choose("None");
    expect(values()).toMatchObject({ layout: "landing", noHeaderFooter: true });
  });

  it("is read-only, saying so, for an author who may not read Layouts", () => {
    answering(
      undefined,
      Object.assign(new Error("Forbidden"), { status: 403 })
    );
    renderPicker({ layout: "landing", noHeaderFooter: false });
    const trigger = screen.getByRole("combobox", { name: "Header & footer" });
    expect(trigger).toHaveProperty("disabled", true);
    expect(
      screen.getAllByText("A header & footer you can't view").length
    ).toBeGreaterThan(0);
  });

  it("offers a retry when the choices could not be read", () => {
    answering(undefined, Object.assign(new Error("Boom"), { status: 500 }));
    renderPicker();
    expect(screen.getByText("Couldn't load headers & footers")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("asks for the page's own Layout by id, so a Layout past the list's bound is answered", () => {
    renderPicker({ layout: "landing", noHeaderFooter: false });
    expect(choicePaths()).toContain(
      `${LAYOUT_CHOICES_ROUTE_PATH}?selected=landing`
    );
  });

  it("asks for the choices in the language being edited", () => {
    documentLocale.mockReturnValue({ code: "de" } as ReturnType<
      typeof useDocumentLocale
    >);
    renderPicker({ layout: "landing", noHeaderFooter: false });
    expect(choicePaths()).toContain(
      `${LAYOUT_CHOICES_ROUTE_PATH}?selected=landing&locale=de`
    );
  });

  it("offers a search when the site has more Layouts than one answer lists, and a found one can be chosen", async () => {
    // The first 200 of 250 Layouts, and more beyond them.
    const layout = (i: number) => ({
      id: `l${i}`,
      title: `Layout ${i}`,
      published: true,
      draftChangesNotLive: false,
      areasFilled: ["header"],
      regions: [],
    });
    const first = {
      items: Array.from({ length: 200 }, (_, i) => layout(i)),
      meta: { ...choices.meta, defaultLayout: "l0", more: true },
    };
    const searched = {
      items: [layout(0), layout(230)],
      meta: {
        ...choices.meta,
        defaultLayout: "l0",
        more: false,
        matched: ["l230"],
      },
    };
    identity.mockImplementation(() => ({ kind: "collection", slug: "pages" }));
    read.mockImplementation(({ path }) => {
      const answer =
        path === PAGE_COLLECTION_ROUTE_PATH
          ? { pagesCollection: "pages" }
          : path.includes("q=Layout+230")
            ? searched
            : path.includes("q=")
              ? { ...searched, items: [layout(0)] }
              : first;
      return {
        data: answer,
        error: null,
        pending: false,
        refetch: () => {},
      } as unknown as ReturnType<typeof usePluginRoute>;
    });
    renderPicker();
    const trigger = screen.getByRole("combobox", { name: "Header & footer" });
    await act(async () => {
      fireEvent.click(trigger);
    });
    expect(
      screen.getByText("Showing the first 200; search to find more.")
    ).toBeTruthy();
    const search = screen.getByRole("combobox", {
      name: "Search headers & footers",
    });
    await act(async () => {
      fireEvent.change(search, { target: { value: "Layout 230" } });
    });
    const found = await screen.findByRole("option", {
      name: /^Header & footer: Layout 230/,
    });
    await act(async () => {
      fireEvent.click(found);
    });
    expect(values()).toMatchObject({ layout: "l230", noHeaderFooter: false });
  });

  /** A capped list whose search answers as `searched` says. */
  async function searchCapped(
    searched: {
      data?: unknown;
      error?: unknown;
    },
    query = "Layout 230"
  ): Promise<{ retry: ReturnType<typeof vi.fn> }> {
    const layout = (i: number) => ({
      id: `l${i}`,
      title: `Layout ${i}`,
      published: true,
      draftChangesNotLive: false,
      areasFilled: ["header"],
      regions: [],
    });
    const first = {
      items: Array.from({ length: 200 }, (_, i) => layout(i)),
      meta: { ...choices.meta, defaultLayout: "l0", more: true },
    };
    const retry = vi.fn();
    identity.mockImplementation(() => ({ kind: "collection", slug: "pages" }));
    read.mockImplementation(({ path }) => {
      if (path === PAGE_COLLECTION_ROUTE_PATH) {
        return {
          data: { pagesCollection: "pages" },
          error: null,
          pending: false,
          refetch: () => {},
        } as unknown as ReturnType<typeof usePluginRoute>;
      }
      if (path.includes("q=")) {
        return {
          data: searched.data,
          error: searched.error ?? null,
          pending: searched.data === undefined && searched.error === undefined,
          refetch: retry,
        } as unknown as ReturnType<typeof usePluginRoute>;
      }
      return {
        data: first,
        error: null,
        pending: false,
        refetch: () => {},
      } as unknown as ReturnType<typeof usePluginRoute>;
    });
    renderPicker();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("combobox", { name: "Header & footer" })
      );
    });
    await act(async () => {
      fireEvent.change(
        screen.getByRole("combobox", { name: "Search headers & footers" }),
        { target: { value: query } }
      );
    });
    // Past the pause before a search is asked.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 250));
    });
    return { retry };
  }

  it("draws a set found past the list from the search's own definitions", async () => {
    const found = {
      id: "l230",
      title: "Layout 230",
      published: true,
      draftChangesNotLive: false,
      areasFilled: ["header" as const],
      regions: [{ area: "header" as const, componentId: "far" }],
    };
    await searchCapped({
      data: {
        items: [found],
        meta: {
          ...choices.meta,
          defaultLayout: "l0",
          more: false,
          matched: ["l230"],
          regionDefinitions: { far: { formatVersion: 1, nodes: [] } },
        },
      },
    });
    // The search asks for the pictures of what it finds.
    expect(
      choicePaths().some(
        path => path.includes("q=Layout+230") && path.includes("pictures=1")
      )
    ).toBe(true);
    const picture = optionNamed("Header & footer: Layout 230").querySelector(
      '[data-testid="picture"]'
    );
    expect(picture?.getAttribute("data-defined")).toBe("true");
  });

  it("says it is searching, and shows none of the first answer, while a search is on its way", async () => {
    await searchCapped({});
    expect(screen.getByText("Searching…")).toBeTruthy();
    // The first answer's Layouts are not matches for what was typed.
    expect(screen.queryByRole("option", { name: /^Layout 5/ })).toBeNull();
  });

  it("says no Layouts match a search that matches none, keeping the current choice", async () => {
    // The answer still carries the page's default, which the route adds
    // whatever the query; it does not match, so it is not a result.
    await searchCapped(
      {
        data: {
          items: [
            {
              id: "l0",
              title: "Layout 0",
              published: true,
              draftChangesNotLive: false,
              areasFilled: ["header"],
              regions: [],
            },
          ],
          meta: {
            ...choices.meta,
            defaultLayout: "l0",
            more: false,
            matched: [],
          },
        },
      },
      "zzz"
    );
    expect(screen.getByText("No headers & footers match.")).toBeTruthy();
    expect(screen.queryAllByRole("option")).toEqual([]);
    // The trigger still says what is chosen.
    expect(
      screen.getByRole("combobox", { name: "Header & footer" }).textContent
    ).toContain("Site default");
  });

  it("keeps the rows the server matched, however their titles compare here", async () => {
    // A database collation matches "cafe" to "Café"; a client comparison
    // would not. The server's word is the one kept. The default is added to
    // the answer whatever the query, and is not a match.
    await searchCapped(
      {
        data: {
          items: [
            {
              id: "l0",
              title: "Layout 0",
              published: true,
              draftChangesNotLive: false,
              areasFilled: ["header"],
              regions: [],
            },
            {
              id: "cafe",
              title: "Café",
              published: true,
              draftChangesNotLive: false,
              areasFilled: ["header"],
              regions: [],
            },
          ],
          meta: {
            ...choices.meta,
            defaultLayout: "l0",
            more: false,
            matched: ["cafe"],
          },
        },
      },
      "cafe"
    );
    expect(rows().map(row => row.name)).toEqual(["Header & footer: Café"]);
  });

  it("says a search failed and offers to try again, with no stale options", async () => {
    const { retry } = await searchCapped({
      error: Object.assign(new Error("Boom"), { status: 500 }),
    });
    expect(screen.getByText("Couldn't search headers & footers")).toBeTruthy();
    expect(screen.queryByRole("option", { name: /^Layout 5/ })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(retry).toHaveBeenCalled();
  });

  it("asks for the choices again when the author comes back to the tab", async () => {
    const refetch = vi.fn();
    read.mockImplementation(
      ({ path }) =>
        ({
          data:
            path === PAGE_COLLECTION_ROUTE_PATH
              ? { pagesCollection: "pages" }
              : choices,
          error: null,
          pending: false,
          refetch,
        }) as unknown as ReturnType<typeof usePluginRoute>
    );
    renderPicker();
    refetch.mockClear();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(refetch).toHaveBeenCalled();
    refetch.mockClear();
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(refetch).toHaveBeenCalled();
  });

  it("searches a site with more than ten sets, saying when none match", async () => {
    const set = (i: number) => ({
      id: `s${i}`,
      title: `Set ${i}`,
      published: true,
      draftChangesNotLive: false,
      areasFilled: ["header" as const],
      regions: [{ area: "header" as const, componentId: `h${i}` }],
    });
    // The default and eleven more, all fitting one answer.
    const eleven = {
      items: Array.from({ length: 12 }, (_, i) => set(i)),
      meta: { ...choices.meta, defaultLayout: "s0" },
    };
    answering(eleven);
    read.mockImplementation(({ path }) => {
      const data =
        path === PAGE_COLLECTION_ROUTE_PATH
          ? { pagesCollection: "pages" }
          : path.includes("q=")
            ? {
                ...eleven,
                items: [set(0)],
                meta: { ...eleven.meta, matched: [] },
              }
            : eleven;
      return {
        data,
        error: null,
        pending: false,
        refetch: () => {},
      } as unknown as ReturnType<typeof usePluginRoute>;
    });
    renderPicker();
    await openMenu();
    expect(rows()).toHaveLength(14);
    // No "first 200" line: every set is in the list.
    expect(
      screen.queryByText("Showing the first 200; search to find more.")
    ).toBeNull();
    await act(async () => {
      fireEvent.change(
        screen.getByRole("combobox", { name: "Search headers & footers" }),
        { target: { value: "zzz" } }
      );
    });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 250));
    });
    expect(screen.getByText("No headers & footers match.")).toBeTruthy();
    expect(screen.queryAllByRole("option")).toEqual([]);
  });

  it("searches eleven sets when the page follows the default among them", async () => {
    const set = (i: number) => ({
      id: `s${i}`,
      title: `Set ${i}`,
      published: true,
      draftChangesNotLive: false,
      areasFilled: ["header" as const],
      regions: [{ area: "header" as const, componentId: `h${i}` }],
    });
    // Eleven sets in all, the first the site default: the menu draws that one
    // as "Site default" rather than by name, and it is still one of eleven.
    answering({
      items: Array.from({ length: 11 }, (_, i) => set(i)),
      meta: { ...choices.meta, defaultLayout: "s0" },
    });
    renderPicker();
    await openMenu();
    expect(
      screen.getByRole("combobox", { name: "Search headers & footers" })
    ).toBeTruthy();
  });

  it("is not searched with ten sets or fewer", async () => {
    renderPicker();
    expect(
      screen.queryByText("Showing the first 200; search to find more.")
    ).toBeNull();
    await openMenu();
    // The list alone, with no search field above it.
    expect(
      screen.queryByRole("combobox", { name: "Search headers & footers" })
    ).toBe(null);
  });

  it("draws on the pages collection a host renamed", () => {
    formCollection = "site-pages";
    pagesCollection = "site-pages";
    answering(choices);
    renderPicker();
    expect(
      screen.getByRole("combobox", { name: "Header & footer" })
    ).toBeTruthy();
  });

  it("draws nothing on another collection with its own switch of the same name", () => {
    // A field-name collision: this collection has a boolean called
    // `noHeaderFooter` of its own, and is not the pages collection.
    formCollection = "campaigns";
    answering(choices);
    const { container } = render(
      <Form defaults={{ title: "A campaign", noHeaderFooter: false }}>
        {control => <PageLayoutPicker control={control} />}
      </Form>
    );
    expect(container.textContent).toBe("");
    expect(Object.keys(values()).sort()).toEqual(["noHeaderFooter", "title"]);
    expect(choicePaths()).toEqual([]);
  });

  it("draws nothing, and adds no field, on a form that is not a page's", () => {
    formCollection = "posts";
    answering(choices);
    const { container } = render(
      <Form defaults={{ title: "A post" }}>
        {control => <PageLayoutPicker control={control} />}
      </Form>
    );
    expect(container.textContent).toBe("");
    expect(Object.keys(values())).toEqual(["title"]);
  });
});

describe("the Settings section for the page's Layout", () => {
  function Section({ defaults }: { defaults: FieldValues }) {
    const form = useForm({ defaultValues: defaults });
    return <>{usePageLayoutSettings(form.control)}</>;
  }

  it("carries its own heading and description, then the picker", () => {
    render(<Section defaults={{ layout: null, noHeaderFooter: false }} />);
    const section = screen.getByRole("region", { name: "Header and footer" });
    expect(
      screen.getByRole("heading", { level: 3, name: "Header and footer" })
    ).toBeTruthy();
    expect(section.textContent).toContain(
      "Which header & footer this page is drawn inside."
    );
    expect(
      section.contains(
        screen.getByRole("combobox", { name: "Header & footer" })
      )
    ).toBe(true);
  });

  it("is nothing for a form that is not a page's", () => {
    formCollection = "campaigns";
    answering(choices);
    const { container } = render(
      <Section defaults={{ title: "A campaign", noHeaderFooter: false }} />
    );
    expect(container.textContent).toBe("");
  });
});

describe("the regions the editor draws from the choice", () => {
  function regionsFor(defaults: FieldValues) {
    return renderHook(() => {
      const form = useForm({ defaultValues: defaults });
      return usePageLayoutRegions(form.control, null);
    }).result.current;
  }

  it("keeps the regions it drew while the answer for a new choice is on its way", async () => {
    // The answer for Landing has not arrived; the one held is Main's, which
    // carries no definitions for Landing's regions.
    identity.mockImplementation(() => ({ kind: "collection", slug: "pages" }));
    read.mockImplementation(({ path }) => {
      const data =
        path === PAGE_COLLECTION_ROUTE_PATH
          ? { pagesCollection: "pages" }
          : path.includes("selected=landing")
            ? undefined
            : choices;
      return {
        data,
        error: null,
        pending: data === undefined,
        refetch: () => {},
      } as unknown as ReturnType<typeof usePluginRoute>;
    });
    let form: ReturnType<typeof useForm> | undefined;
    const hook = renderHook(() => {
      form = useForm({
        defaultValues: { layout: null, noHeaderFooter: false },
      });
      return usePageLayoutRegions(form.control, null);
    });
    expect(hook.result.current.canvas[0]?.label).toBe(
      "Site header, from the site default"
    );
    await act(async () => {
      form?.setValue("layout", "landing");
    });
    expect(hook.result.current.canvas[0]?.label).toBe(
      "Site header, from the site default"
    );
  });

  it("names each region, where it comes from, and what its selected card says", () => {
    const { canvas, layers, cards } = regionsFor({
      layout: null,
      noHeaderFooter: false,
    });
    expect(canvas).toHaveLength(1);
    expect(canvas[0]).toMatchObject({
      area: "header",
      label: "Site header, from the site default",
      badge: "Site header · Site default",
      name: "Site header",
      // The page data panel's way to the set, for a block of it unread.
      edit: {
        href: "/admin/collections/layouts/main",
        text: "Edit header & footer ↗",
        name: "Edit Site default (opens in a new tab)",
      },
    });
    expect(layers.map(row => [row.name, row.origin])).toEqual([
      ["Site header", "Site default"],
    ]);
    // What the sidebar card is drawn from: the component the region places,
    // the set it comes from (the site default here), and nothing said of
    // drafts.
    expect(cards).toEqual([
      {
        area: "header",
        componentId: "h",
        setId: "main",
        setTitle: "Main",
        isDefault: true,
        starter: false,
      },
    ]);
  });

  it("says on the card when the set in effect has changes a visitor does not see yet", () => {
    const { cards } = regionsFor({ layout: "landing", noHeaderFooter: false });
    expect(cards.map(card => card.note)).toEqual([
      "Draft changes not live: Header & footer: Landing",
      "Draft changes not live: Header & footer: Landing",
    ]);
  });

  it("offers no Edit link to an author who may not update Layouts", () => {
    answering({
      ...choices,
      meta: { ...choices.meta, canUpdateLayouts: false },
    });
    const { canvas } = regionsFor({ layout: null, noHeaderFooter: false });
    expect(canvas[0]?.edit).toBeUndefined();
  });

  it("draws none for a page with no header or footer", () => {
    expect(
      regionsFor({ layout: "landing", noHeaderFooter: true }).canvas
    ).toEqual([]);
  });
  it("tags the site's untouched starter header and footer, and nothing else, as the starter", () => {
    answering({
      ...choices,
      meta: {
        ...choices.meta,
        defaultLayout: "landing",
        regionComponents: {
          lh: { draftChangesNotLive: false, untouchedStarter: "header" },
          lf: { draftChangesNotLive: false, untouchedStarter: "footer" },
        },
      },
    });
    const { canvas, cards } = regionsFor({
      layout: null,
      noHeaderFooter: false,
    });
    expect(canvas.map(region => [region.label, region.badge])).toEqual([
      [
        "Starter header, from the site default",
        "Starter header · edit or replace",
      ],
      ["Starter footer, from the site default", "Starter footer"],
    ]);
    expect(cards.map(card => card.starter)).toEqual([true, true]);
    // The set the starter is replaced in: the one the page is drawn inside.
    expect(cards.map(card => card.setId)).toEqual(["landing", "landing"]);
  });

  it("calls a starter someone has published a change to a header like any other", () => {
    answering({
      ...choices,
      meta: {
        ...choices.meta,
        regionComponents: { h: { draftChangesNotLive: false } },
      },
    });
    const { canvas, cards } = regionsFor({
      layout: null,
      noHeaderFooter: false,
    });
    expect(canvas[0]?.badge).toBe("Site header · Site default");
    expect(cards[0]?.starter).toBe(false);
  });
});

describe("a save refused for its Layout", () => {
  it("shows the server's reason under the picker, tied to the control", async () => {
    let setError: ((message: string) => void) | undefined;
    function Refused() {
      const form = useForm({
        defaultValues: { layout: "landing", noHeaderFooter: false },
      });
      setError = message =>
        form.setError("layout", { type: "server", message });
      return <PageLayoutPicker control={form.control} />;
    }
    render(<Refused />);
    await screen.findByRole("combobox", { name: "Header & footer" });

    act(() =>
      setError?.(
        "This header & footer is being removed, so pages can't choose it. Choose another header & footer."
      )
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "This header & footer is being removed, so pages can't choose it. Choose another header & footer."
    );
    const control = screen.getByRole("combobox", { name: "Header & footer" });
    expect(control.getAttribute("aria-invalid")).toBe("true");
    expect(control.getAttribute("aria-describedby")).toContain(alert.id);
  });
});

describe("a Layout behind Remove Layout's fence in the list", () => {
  it("shows its name and a muted short reason, with the whole reason as its tooltip and description", async () => {
    answering({
      ...choices,
      items: [
        ...choices.items,
        {
          id: "retired",
          title: "Campaign",
          published: false,
          draftChangesNotLive: false,
          areasFilled: ["header"],
          regions: [],
          removal: "unpublished",
        },
      ],
    });
    renderPicker();
    await openMenu();

    const option = optionNamed("Header & footer: Campaign");
    expect(option.textContent).toBe(
      "Header & footer: CampaignUnpublished. Publish it again to choose it."
    );
    const reason =
      "This header & footer was unpublished with Remove header & footer, so pages can't choose it until it is published again. Choose another header & footer.";
    expect(option.getAttribute("title")).toBe(reason);
    expect(option.getAttribute("aria-description")).toBe(reason);
    expect(option.getAttribute("aria-disabled")).toBe("true");
  });
});

describe("what a publish asks about the page's Layout", () => {
  function askFor(defaults: FieldValues) {
    return renderHook(() => {
      const form = useForm({ defaultValues: defaults });
      return usePageLayoutAsk(form.control);
    }).result.current;
  }

  it("names the Layout a page names", () => {
    expect(askFor({ layout: "landing", noHeaderFooter: false })).toEqual({
      layout: "landing",
      siteDefault: false,
    });
  });

  it("asks about the site's default for a page that names none", () => {
    expect(askFor({ layout: null, noHeaderFooter: false })).toEqual({
      layout: null,
      siteDefault: true,
    });
  });

  it("asks about no Layout for a page drawn with no header or footer", () => {
    expect(askFor({ layout: "landing", noHeaderFooter: true })).toEqual({
      layout: null,
      siteDefault: false,
    });
  });

  it("asks about no Layout on a form that is not a page's", () => {
    formCollection = "posts";
    answering(choices);
    expect(askFor({ layout: null, noHeaderFooter: false })).toEqual({
      layout: null,
      siteDefault: false,
    });
  });
});

describe("what a publish of the stored parts asks about the page's Layout", () => {
  it("asks about the Layout stored, not one chosen since and unsaved", async () => {
    const { result } = renderHook(() => {
      const form = useForm({
        defaultValues: { layout: "landing", noHeaderFooter: false },
      });
      return { form, ask: useSavedPageLayoutAsk(form.control) };
    });
    act(() => {
      result.current.form.setValue("layout", "main", { shouldDirty: true });
    });

    await waitFor(() =>
      expect(result.current.form.getValues("layout")).toBe("main")
    );
    expect(result.current.ask).toEqual({
      layout: "landing",
      siteDefault: false,
    });
  });

  it("asks about a page's Layout drawn outside its editor, from the page it is told of", async () => {
    // A dialog beside the editor, where no document is in context.
    identity.mockImplementation(() => null);
    const { result } = renderHook(() => {
      const form = useForm({
        defaultValues: { layout: "landing", noHeaderFooter: false },
      });
      return useSavedPageLayoutAsk(form.control, {
        kind: "collection",
        slug: "pages",
      });
    });

    await waitFor(() =>
      expect(result.current).toEqual({ layout: "landing", siteDefault: false })
    );
  });

  it("asks about the Layout as saved once the form is reset to what was stored", async () => {
    const { result } = renderHook(() => {
      const form = useForm({
        defaultValues: { layout: "landing", noHeaderFooter: false },
      });
      return { form, ask: useSavedPageLayoutAsk(form.control) };
    });
    act(() => {
      result.current.form.reset({ layout: "main", noHeaderFooter: false });
    });

    await waitFor(() =>
      expect(result.current.ask).toEqual({ layout: "main", siteDefault: false })
    );
  });
});

describe("the default's empty areas, where the canvas draws its band", () => {
  function emptyFor(defaults: FieldValues) {
    return renderHook(() => {
      const form = useForm({ defaultValues: defaults });
      return usePageLayoutRegions(form.control, null);
    }).result.current.empty;
  }
  const main = choices.items[0];
  if (main === undefined) throw new Error("the fixture lost Main");

  it("names the area the default does not fill, for a page that follows it", () => {
    answering(choices);
    expect(emptyFor({ layout: null, noHeaderFooter: false })).toEqual([
      { area: "footer", setId: "main", setTitle: "Main" },
    ]);
  });

  it("names both areas of a default that fills neither, though no region is drawn", () => {
    answering({
      ...choices,
      items: [{ ...main, areasFilled: [], regions: [] }],
    });
    expect(emptyFor({ layout: null, noHeaderFooter: false })).toEqual([
      { area: "header", setId: "main", setTitle: "Main" },
      { area: "footer", setId: "main", setTitle: "Main" },
    ]);
  });

  it("names none for a page that picks a set by name, the default's own included, or no header or footer", () => {
    answering(choices);
    expect(emptyFor({ layout: "main", noHeaderFooter: false })).toEqual([]);
    expect(emptyFor({ layout: "landing", noHeaderFooter: false })).toEqual([]);
    expect(emptyFor({ layout: null, noHeaderFooter: true })).toEqual([]);
  });

  it("names none while the default is not published, or the site has none", () => {
    answering({ ...choices, items: [{ ...main, published: false }] });
    expect(emptyFor({ layout: null, noHeaderFooter: false })).toEqual([]);
    answering({
      ...choices,
      meta: { ...choices.meta, defaultLayout: null },
    });
    expect(emptyFor({ layout: null, noHeaderFooter: false })).toEqual([]);
  });
});

describe("a Single in the builder", () => {
  /** The Single's form, its own fields named as a page's picker and switch. */
  const own = { layout: "landing", noHeaderFooter: true };

  beforeEach(() => {
    answering(choices);
    identity.mockImplementation(() => ({
      kind: "single",
      slug: "landing-page",
    }));
  });
  afterEach(() => {
    clientConfig = undefined;
  });

  function drawn(defaults: FieldValues = own) {
    return renderHook(() => {
      const form = useForm({ defaultValues: defaults });
      return usePageLayoutRegions(form.control, null);
    }).result.current;
  }

  it("draws the site default around it, whatever its own fields hold", () => {
    const { canvas, cards, followsDefault } = drawn();
    expect(canvas.map(region => region.label)).toEqual([
      "Site header, from the site default",
    ]);
    expect(cards.map(card => [card.setId, card.isDefault])).toEqual([
      ["main", true],
    ]);
    expect(followsDefault).toBe(true);
    // Asked for the default alone: nothing the Single holds is selected.
    expect(choicePaths().every(path => !path.includes("selected="))).toBe(true);
  });

  it("names the area the default leaves empty, as a page that follows it does", () => {
    // Main fills the header only, so the footer gets the band a page that
    // follows the default gets: the site has no footer, and this is where
    // an author learns it.
    expect(drawn().empty).toEqual([
      { area: "footer", setId: "main", setTitle: "Main" },
    ]);
  });

  it("marks its cards as a Single's, which a page's are not", () => {
    expect(drawn().cards.map(card => card.single)).toEqual([true]);
    identity.mockImplementation(() => ({ kind: "collection", slug: "pages" }));
    expect(
      drawn({ layout: null, noHeaderFooter: false }).cards.map(
        card => card.single
      )
    ).toEqual([undefined]);
  });

  it("offers no header & footer menu and no Settings section", () => {
    renderPicker(own);
    expect(
      screen.queryByRole("combobox", { name: "Header & footer" })
    ).toBeNull();
    function Section() {
      const form = useForm({ defaultValues: own });
      return <>{usePageLayoutSettings(form.control)}</>;
    }
    const { container } = render(<Section />);
    expect(container.textContent).toBe("");
  });

  it("draws nothing where the site draws its header and footer in code", () => {
    clientConfig = { siteHeaderFooter: "code" };
    expect(drawn().canvas).toEqual([]);
  });

  it("draws nothing for a collection's entry that is not a page", () => {
    formCollection = "campaigns";
    answering(choices);
    expect(drawn().canvas).toEqual([]);
  });
});

describe("the menu on a site with one header & footer", () => {
  const oneSet = (canCreateLayouts: boolean): LayoutChoicesResponse => ({
    ...choices,
    items: [choices.items[0] as LayoutChoicesResponse["items"][number]],
    meta: { ...choices.meta, canCreateLayouts },
  });

  function renderInBuilder(
    defaults: FieldValues = {
      title: "Pricing",
      layout: null,
      noHeaderFooter: false,
    }
  ) {
    return render(
      <ManageSetsContext.Provider value={() => {}}>
        <Form defaults={defaults}>
          {control => <PageLayoutPicker control={control} />}
        </Form>
      </ManageSetsContext.Provider>
    );
  }

  /** The options the open menu lists, by name. */
  function optionNames(): string[] {
    return screen
      .getAllByRole("option")
      .map(
        option =>
          option.querySelector('[data-slot="hf-name"]')?.textContent ?? ""
      );
  }

  beforeEach(() => {
    ownHeaderWrites.makeOwnHeader.mockClear();
    ownHeaderWrites.undoOwnHeader.mockClear();
    toasts.success.mockClear();
    toasts.error.mockClear();
  });

  it("offers the site's header & footer, None and a different header to an author who may make headers & footers", async () => {
    answering(oneSet(true));
    renderInBuilder();
    await openMenu();
    expect(optionNames()).toEqual([
      "Site header & footer",
      "None",
      "Use a different header on this page",
    ]);
    // No list of sets to manage on a one-header site.
    expect(
      screen.queryByRole("option", { name: /Manage headers & footers/ })
    ).toBeNull();
  });

  it("offers no different header to an author who may not make them", async () => {
    answering(oneSet(false));
    renderInBuilder();
    await openMenu();
    expect(optionNames()).toEqual(["Site header & footer", "None"]);
  });

  it("offers no different header outside the builder, where it cannot be edited in place", async () => {
    answering(oneSet(true));
    renderPicker();
    await openMenu();
    expect(optionNames()).toEqual(["Site header & footer", "None"]);
  });

  it("makes the page its own header named after it, chooses it and starts editing its header in place", async () => {
    answering(oneSet(true));
    const asks = await import("./editor/header-footer/region-edit-asks");
    renderInBuilder();
    await choose("Use a different header on this page");
    await vi.waitFor(() =>
      expect(values()).toMatchObject({ layout: "own", noHeaderFooter: false })
    );
    expect(ownHeaderWrites.makeOwnHeader).toHaveBeenCalledWith("Pricing");
    // The edit waits for the canvas to draw the new header & footer.
    const edited = vi.fn();
    const { useRegionAsks } = await import(
      "./editor/header-footer/region-editing"
    );
    renderHook(() =>
      useRegionAsks({
        cards: [
          {
            area: "header",
            componentId: "own-h",
            setId: "own",
            setTitle: "Pricing",
            starter: false,
          },
        ],
        area: undefined,
        requestEdit: edited,
        done: () => {},
      })
    );
    expect(edited).toHaveBeenCalledWith("header");
    expect(toasts.success).toHaveBeenCalledWith(
      "Pricing now has its own header, a copy of the site header.",
      expect.objectContaining({
        action: expect.objectContaining({ label: "Undo" }),
      })
    );
    asks.forgetRegionEditAsk("own");
  });

  it("takes the choice and the new header & footer back with Undo, before the page is saved", async () => {
    answering(oneSet(true));
    renderInBuilder();
    await choose("Use a different header on this page");
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalled());
    const options = toasts.success.mock.calls[0]?.[1] as {
      action: { onClick: (event: { preventDefault: () => void }) => void };
    };
    await act(async () => {
      options.action.onClick({ preventDefault: () => {} });
    });
    expect(ownHeaderWrites.undoOwnHeader).toHaveBeenCalledWith(
      expect.objectContaining({ id: "own" })
    );
    await vi.waitFor(() =>
      expect(values()).toMatchObject({ layout: null, noHeaderFooter: false })
    );
  });

  it("says the copied header stays where something else uses it now", async () => {
    answering(oneSet(true));
    ownHeaderWrites.undoOwnHeader.mockResolvedValueOnce("in-use");
    toasts.message.mockClear();
    renderInBuilder();
    await choose("Use a different header on this page");
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalled());
    const options = toasts.success.mock.calls[0]?.[1] as {
      action: { onClick: (event: { preventDefault: () => void }) => void };
    };
    await act(async () => {
      options.action.onClick({ preventDefault: () => {} });
    });
    await vi.waitFor(() =>
      expect(toasts.message).toHaveBeenCalledWith(
        "The Pricing header stays in Components because another page uses it now."
      )
    );
    expect(values()).toMatchObject({ layout: null });
  });

  it("keeps a choice the author makes while the different header is still being made, and takes the made one back", async () => {
    answering(oneSet(true));
    let finish: (made: {
      id: string;
      title: string;
      header: { id: string; title: string };
    }) => void = () => {};
    ownHeaderWrites.makeOwnHeader.mockImplementationOnce(
      (title: string) =>
        new Promise(resolve => {
          finish = () =>
            resolve({
              id: "own",
              title,
              header: { id: "own-h", title: `${title} header` },
            });
        })
    );
    toasts.success.mockClear();
    renderInBuilder();
    await choose("Use a different header on this page");
    // Still being made: the author chooses None meanwhile.
    await choose("None");
    await act(async () => {
      finish({
        id: "own",
        title: "Pricing",
        header: { id: "own-h", title: "Pricing header" },
      });
    });
    expect(values()).toMatchObject({ layout: null, noHeaderFooter: true });
    expect(toasts.success).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(ownHeaderWrites.undoOwnHeader).toHaveBeenCalledWith(
        expect.objectContaining({ id: "own" })
      )
    );
  });

  it("says the copied header stays because its uses could not be checked, not that another page uses it", async () => {
    answering(oneSet(true));
    ownHeaderWrites.undoOwnHeader.mockResolvedValueOnce("unchecked");
    toasts.message.mockClear();
    renderInBuilder();
    await choose("Use a different header on this page");
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalled());
    const options = toasts.success.mock.calls[0]?.[1] as {
      action: { onClick: (event: { preventDefault: () => void }) => void };
    };
    await act(async () => {
      options.action.onClick({ preventDefault: () => {} });
    });
    await vi.waitFor(() =>
      expect(toasts.message).toHaveBeenCalledWith(
        "The Pricing header stays in Components because its other uses couldn't be checked."
      )
    );
  });

  it("says the copied header's delete stopped part-way, to finish from Components", async () => {
    answering(oneSet(true));
    ownHeaderWrites.undoOwnHeader.mockResolvedValueOnce("unfinished");
    toasts.message.mockClear();
    renderInBuilder();
    await choose("Use a different header on this page");
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalled());
    const options = toasts.success.mock.calls[0]?.[1] as {
      action: { onClick: (event: { preventDefault: () => void }) => void };
    };
    await act(async () => {
      options.action.onClick({ preventDefault: () => {} });
    });
    await vi.waitFor(() =>
      expect(toasts.message).toHaveBeenCalledWith(
        "The Pricing header's delete stopped part-way. Delete it from Components to finish."
      )
    );
  });

  it("keeps Undo offered while the new header is edited, taking nothing back until Done", async () => {
    answering(oneSet(true));
    renderInBuilder();
    await choose("Use a different header on this page");
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalled());
    const options = toasts.success.mock.calls[0]?.[1] as {
      action: { onClick: (event: { preventDefault: () => void }) => void };
    };
    const asks = await import("./editor/header-footer/region-edit-asks");
    asks.setEditedRegionSet("own");
    const preventDefault = vi.fn();
    await act(async () => {
      options.action.onClick({ preventDefault });
    });
    asks.setEditedRegionSet(undefined);
    // The toast stays, so Undo is there after Done.
    expect(preventDefault).toHaveBeenCalled();
    expect(toasts.error).toHaveBeenCalledWith(
      "Press Done on the header first, then Undo."
    );
    expect(ownHeaderWrites.undoOwnHeader).not.toHaveBeenCalled();
    expect(values()).toMatchObject({ layout: "own" });
    asks.forgetRegionEditAsk("own");
  });

  it("keeps the page's choice when the server refuses to take the header & footer back", async () => {
    answering(oneSet(true));
    ownHeaderWrites.undoOwnHeader.mockRejectedValueOnce(
      new Error("These pages use this header & footer.")
    );
    renderInBuilder();
    await choose("Use a different header on this page");
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalled());
    const options = toasts.success.mock.calls[0]?.[1] as {
      action: { onClick: (event: { preventDefault: () => void }) => void };
    };
    await act(async () => {
      options.action.onClick({ preventDefault: () => {} });
    });
    await vi.waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "These pages use this header & footer."
      )
    );
    expect(values()).toMatchObject({ layout: "own" });
  });

  it("says why when the header could not be made, choosing nothing", async () => {
    answering(oneSet(true));
    ownHeaderWrites.makeOwnHeader.mockRejectedValueOnce(
      new Error("You may not publish components.")
    );
    renderInBuilder();
    await choose("Use a different header on this page");
    await vi.waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "You may not publish components."
      )
    );
    expect(values()).toMatchObject({ layout: null });
  });
});

describe("the right panel's page settings, in the builder", () => {
  const oneSet = (): LayoutChoicesResponse => ({
    ...choices,
    items: [choices.items[0] as LayoutChoicesResponse["items"][number]],
    meta: { ...choices.meta, canCreateLayouts: true },
  });

  /** The builder's view, as far as the right panel reaches it. */
  function builderView() {
    return { requestPanel: vi.fn(), pages: { revealSets: vi.fn() } };
  }

  /** The right panel with nothing selected, as the builder draws it. */
  function renderRightPanel(view: ReturnType<typeof builderView>) {
    return render(
      <Form
        defaults={{ title: "Pricing", layout: null, noHeaderFooter: false }}
      >
        {control =>
          withBuilderSets(
            view as never,
            <DocumentSettingsPanel
              kind="page"
              own={null}
              control={control}
              onOpenSettings={() => {}}
              address={null}
              place={null}
            />
          )
        }
      </Form>
    );
  }

  it("offers a different header there, as Page settings does", async () => {
    answering(oneSet());
    renderRightPanel(builderView());
    await openMenu();
    expect(optionNamed("Use a different header on this page")).toBeTruthy();
  });

  it("opens the Pages panel at its sets from Manage headers & footers, not a new tab", async () => {
    answering(choices);
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    const view = builderView();
    renderRightPanel(view);
    await openMenu();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("option", { name: /Manage headers & footers/ })
      );
    });
    expect(view.requestPanel).toHaveBeenCalledWith("pages");
    expect(view.pages.revealSets).toHaveBeenCalledTimes(1);
    expect(opened).not.toHaveBeenCalled();
    opened.mockRestore();
  });
});

describe("the open page's unsaved choice, shared with the Pages panel", () => {
  /**
   * The page open in the builder, its menu drawn or not: the editor sits
   * inside the entry's form, as the document view draws it.
   */
  function OpenPage({ menu }: { menu: boolean }) {
    const form = useForm({
      defaultValues: { layout: null, noHeaderFooter: false } as FieldValues,
    });
    values = form.getValues;
    return (
      <FormProvider {...form}>
        <Editor control={form.control} menu={menu} />
      </FormProvider>
    );
  }

  function Editor({
    control,
    menu,
  }: {
    control: Control<FieldValues>;
    menu: boolean;
  }) {
    usePageChoiceFollowed(control, true);
    return menu ? <PageLayoutPicker control={control} /> : null;
  }

  it("keeps the choice while no menu is drawn, for as long as the page is open", async () => {
    answering(choices);
    const { rerender } = render(<OpenPage menu />);
    const seen = renderHook(() => useUnsavedPageChoice());
    expect(seen.result.current).toBeNull();
    await choose("Header & footer: Landing");
    seen.rerender();
    expect(seen.result.current?.chosen.layout).toBe("landing");
    expect(seen.result.current?.saved.layout).toBeNull();
    // A block is selected, or the header is edited in place: the right
    // panel's menu goes, and the form still holds the choice.
    rerender(<OpenPage menu={false} />);
    seen.rerender();
    expect(seen.result.current?.chosen.layout).toBe("landing");
    // The page is left: nothing unsaved is said any more.
    cleanup();
    expect(renderHook(() => useUnsavedPageChoice()).result.current).toBeNull();
  });

  it("asks the components' facts again once the page's choice is saved", async () => {
    answering(choices);
    const choicesRead = read.getMockImplementation();
    read.mockImplementation(args =>
      (args as { path: string }).path.startsWith("/component-facts")
        ? ({
            data: undefined,
            error: null,
            pending: true,
            refetch: () => {},
          } as unknown as ReturnType<typeof usePluginRoute>)
        : (choicesRead?.(args) as ReturnType<typeof usePluginRoute>)
    );
    let saveAs: (layout: string) => void = () => {};
    function Saved() {
      const form = useForm({
        defaultValues: { layout: null, noHeaderFooter: false } as FieldValues,
      });
      saveAs = layout =>
        form.reset({ layout, noHeaderFooter: false }, { keepValues: false });
      return (
        <FormProvider {...form}>
          <Probe control={form.control} />
        </FormProvider>
      );
    }
    function Probe({ control }: { control: Control<FieldValues> }) {
      usePageChoiceFollowed(control, true);
      useComponentFacts("h");
      return null;
    }
    render(<Saved />);
    const factsPaths = () =>
      read.mock.calls
        .map(([args]) => (args as { path: string }).path)
        .filter(path => path.startsWith("/component-facts"));
    const before = factsPaths().at(-1);
    // The page's Save: the form's saved values now name the set.
    await act(async () => saveAs("landing"));
    expect(factsPaths().at(-1)).not.toBe(before);
  });

  it("says where its saved choice is a working draft, not the live page", async () => {
    answering(choices);
    vi.mocked(useDocumentStatus).mockReturnValue({
      status: "published",
      hasWorkingDraft: true,
    } as never);
    render(<OpenPage menu />);
    await choose("Header & footer: Landing");
    expect(
      renderHook(() => useUnsavedPageChoice()).result.current?.savedIsLive
    ).toBe(false);
    vi.mocked(useDocumentStatus).mockReturnValue(null);
  });

  it("takes a choice of a deleted header & footer back to the site's own while no menu is drawn", async () => {
    answering(choices);
    const { rerender } = render(<OpenPage menu />);
    await choose("Header & footer: Landing");
    rerender(<OpenPage menu={false} />);
    act(() => dropPageChoiceOf("landing"));
    expect(values().layout).toBeNull();
    expect(renderHook(() => useUnsavedPageChoice()).result.current).toBeNull();
  });
});
