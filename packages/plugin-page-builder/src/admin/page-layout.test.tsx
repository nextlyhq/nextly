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
  useDocumentDetails: () => null,
  useDocumentLifeStage: () => null,
  useEntryFieldsLayout: () => null,
  useEntryFieldsPanel: () => null,
  TargetSlot: () => null,
}));

// The selected region's card asks it for its link to the site's Settings.
vi.mock("@nextlyhq/plugin-sdk/client", () => ({ useCan: () => true }));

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
import { SelectedRegionCard } from "./editor/header-footer/region-card";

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

  it("draws neither the Header nor the Footer row for a page", () => {
    clientConfig = { siteHeaderFooter: "code" };
    render(
      <Form defaults={{ layout: null, noHeaderFooter: false }}>
        {control => <PageLayoutPicker control={control} />}
      </Form>
    );
    expect(screen.queryByRole("combobox", { name: "Header" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Footer" })).toBeNull();
    // Nothing of the rows is drawn, so nothing is read for them.
    expect(choicePaths()).toEqual([]);
  });

  it("keeps the page's stored choice as it is", () => {
    clientConfig = { siteHeaderFooter: "code" };
    render(
      <Form defaults={{ layout: "set-2", noHeaderFooter: false }}>
        {control => <PageLayoutPicker control={control} />}
      </Form>
    );
    expect(values()).toMatchObject({ layout: "set-2", noHeaderFooter: false });
  });
});

// Whether a form gets the page's Header and Footer rows: a page's, on the
// pages collection whatever a host renamed it to, and nothing else's.
describe("the page's header & footer rows, by form", () => {
  it("draws the rows on the pages collection a host renamed", () => {
    formCollection = "site-pages";
    pagesCollection = "site-pages";
    answering(choices);
    render(
      <Form defaults={{ layout: null, noHeaderFooter: false }}>
        {control => <PageLayoutPicker control={control} />}
      </Form>
    );
    expect(screen.getByRole("combobox", { name: "Header" })).toBeTruthy();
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

describe("the page's Header and Footer rows", () => {
  /**
   * The site of `choices` (its default set draws the header `h` and no
   * footer), choosing its own default footer, with a published Promo header
   * and a Slim footer marked for their parts.
   */
  const withParts: LayoutChoicesResponse = {
    ...choices,
    meta: {
      ...choices.meta,
      siteParts: {
        defaultHeader: null,
        noDefaultHeader: false,
        defaultFooter: "site-f",
        noDefaultFooter: false,
      },
      partComponents: {
        promo: { title: "Promo", published: true },
        "site-f": { title: "Site footer", published: true },
      },
    },
  };
  const listed = {
    header: [
      { id: "h", title: "Main header" },
      { id: "promo", title: "Promo" },
    ],
    footer: [
      { id: "site-f", title: "Site footer" },
      { id: "slim", title: "Slim footer" },
    ],
  };

  beforeEach(() => {
    identity.mockImplementation(() => ({
      kind: "collection",
      slug: "pages",
    }));
    read.mockImplementation(({ path }) => {
      const area = /area=(header|footer)/.exec(path)?.[1] as
        | "header"
        | "footer"
        | undefined;
      const data =
        path === PAGE_COLLECTION_ROUTE_PATH
          ? { pagesCollection: "pages" }
          : path.startsWith("/component-facts")
            ? undefined
            : area !== undefined
              ? {
                  items: listed[area],
                  meta: { area, more: false, definitions: {} },
                }
              : withParts;
      return {
        data,
        error: null,
        pending: false,
        refetch: () => {},
      } as unknown as ReturnType<typeof usePluginRoute>;
    });
  });

  function renderRows(defaults: FieldValues = {}) {
    return render(
      <Form defaults={{ layout: null, noHeaderFooter: false, ...defaults }}>
        {control => <PageLayoutPicker control={control} />}
      </Form>
    );
  }

  async function openRow(name: "Header" | "Footer") {
    await act(async () => {
      fireEvent.click(screen.getByRole("combobox", { name }));
    });
  }

  it("shows a Header and a Footer row, each reading Site default with its picture", () => {
    renderRows();
    for (const [name, drawn] of [
      ["Header", "h"],
      ["Footer", "site-f"],
    ] as const) {
      const row = screen.getByRole("combobox", { name });
      expect(row.textContent).toContain("Site default");
      expect(
        row
          .querySelector('[data-testid="picture"]')
          ?.getAttribute("data-regions")
      ).toBe(drawn);
    }
    expect(
      screen.queryByRole("combobox", { name: "Header & footer" })
    ).toBeNull();
  });

  it("lists Site default, the site's other headers with their pictures, and None", async () => {
    renderRows();
    await openRow("Header");
    expect(rows()).toEqual([
      { name: "Site default", note: "Main header", picture: "h" },
      { name: "Promo", note: null, picture: "promo" },
      { name: "None", note: "No header on this page", picture: "" },
    ]);
  });

  it("lists the site's other footers the same way", async () => {
    renderRows();
    await openRow("Footer");
    expect(rows().map(row => row.name)).toEqual([
      "Site default",
      "Slim footer",
      "None",
    ]);
  });

  it("writes the page's header when one is chosen, and leaves the footer following the site", async () => {
    renderRows();
    await openRow("Header");
    await act(async () => {
      fireEvent.click(optionNamed("Promo"));
    });
    expect(values()).toMatchObject({
      layout: null,
      noHeaderFooter: false,
      header: "promo",
      noHeader: false,
      footer: null,
      noFooter: false,
    });
    expect(
      screen.getByRole("combobox", { name: "Header" }).textContent
    ).toContain("Promo");
    expect(
      screen.getByRole("combobox", { name: "Footer" }).textContent
    ).toContain("Site default");
  });

  it("asks the choices about the components the page chose, so the canvas can draw them", () => {
    renderRows({ header: "promo" });
    expect(choicePaths().some(path => path.includes("header=promo"))).toBe(
      true
    );
  });

  it("offers Use another header on this page on the selected header's card, which sets the page's Header row", async () => {
    function Page() {
      const form = useForm({
        defaultValues: { layout: null, noHeaderFooter: false } as FieldValues,
      });
      values = form.getValues;
      return (
        <FormProvider {...form}>
          <SelectedRegionCard
            facts={{
              area: "header",
              componentId: "h",
              setId: "main",
              setTitle: "Main",
              isDefault: true,
              starter: false,
            }}
            onEdit={() => {}}
            onOpenSettings={() => {}}
          />
          <PageLayoutPicker control={form.control} />
        </FormProvider>
      );
    }
    render(<Page />);
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Use another header on this page" })
      );
    });
    await act(async () => {
      fireEvent.click(optionNamed("Promo"));
    });
    expect(values()).toMatchObject({ header: "promo", footer: null });
    expect(
      screen.getByRole("combobox", { name: "Header" }).textContent
    ).toContain("Promo");
    expect(
      screen.getByRole("combobox", { name: "Footer" }).textContent
    ).toContain("Site default");
  });

  it("offers Use another footer on this page on the selected footer's card, and None takes it off this page", async () => {
    function Page() {
      const form = useForm({
        defaultValues: { layout: null, noHeaderFooter: false } as FieldValues,
      });
      values = form.getValues;
      return (
        <FormProvider {...form}>
          <SelectedRegionCard
            facts={{
              area: "footer",
              componentId: "site-f",
              setId: "site-f",
              setTitle: "Site footer",
              isDefault: true,
              from: "site",
              starter: false,
            }}
            onEdit={() => {}}
            onOpenSettings={() => {}}
          />
        </FormProvider>
      );
    }
    render(<Page />);
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Use another footer on this page" })
      );
    });
    await act(async () => {
      fireEvent.click(optionNamed("None"));
    });
    expect(values()).toMatchObject({
      noFooter: true,
      footer: null,
      header: null,
    });
  });

  it("draws the page's own header on the canvas, with the site's footer", () => {
    const drawn = renderHook(() => {
      const form = useForm({
        defaultValues: {
          layout: null,
          noHeaderFooter: false,
          header: "promo",
        } as FieldValues,
      });
      return usePageLayoutRegions(form.control, null);
    }).result.current;
    expect(
      drawn.canvas.map(region => [region.area, region.document.nodes[0]?.props])
    ).toEqual([
      ["header", expect.objectContaining({ componentId: "promo" })],
      ["footer", expect.objectContaining({ componentId: "site-f" })],
    ]);
    expect(drawn.cards).toMatchObject([
      { area: "header", componentId: "promo", setTitle: "Promo", from: "page" },
      { area: "footer", componentId: "site-f", from: "site", isDefault: true },
    ]);
  });

  it("draws no header on the canvas for a page that chose None for it, and still the site's footer", () => {
    const drawn = renderHook(() => {
      const form = useForm({
        defaultValues: {
          layout: null,
          noHeaderFooter: false,
          noHeader: true,
        } as FieldValues,
      });
      return usePageLayoutRegions(form.control, null);
    }).result.current;
    expect(drawn.canvas.map(region => region.area)).toEqual(["footer"]);
  });
});

describe("the Settings section for the page's Layout", () => {
  function Section({ defaults }: { defaults: FieldValues }) {
    const form = useForm({ defaultValues: defaults });
    return <>{usePageLayoutSettings(form.control)}</>;
  }

  it("carries its own heading and description, then the Header and Footer rows", () => {
    render(<Section defaults={{ layout: null, noHeaderFooter: false }} />);
    const section = screen.getByRole("region", { name: "Header and footer" });
    expect(
      screen.getByRole("heading", { level: 3, name: "Header and footer" })
    ).toBeTruthy();
    expect(section.textContent).toContain(
      "Which header and footer this page shows."
    );
    expect(
      section.contains(screen.getByRole("combobox", { name: "Header" }))
    ).toBe(true);
    expect(
      section.contains(screen.getByRole("combobox", { name: "Footer" }))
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
    const { canvas, cards } = drawn();
    expect(canvas.map(region => region.label)).toEqual([
      "Site header, from the site default",
    ]);
    expect(cards.map(card => [card.setId, card.isDefault])).toEqual([
      ["main", true],
    ]);
    // Asked for the default alone: nothing the Single holds is selected.
    expect(choicePaths().every(path => !path.includes("selected="))).toBe(true);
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

  it("offers no Header or Footer row and no Settings section", () => {
    render(
      <Form defaults={own}>
        {control => <PageLayoutPicker control={control} />}
      </Form>
    );
    expect(screen.queryByRole("combobox", { name: "Header" })).toBeNull();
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

describe("the right panel's page settings, in the builder", () => {
  /** The right panel with nothing selected, as the builder draws it. */
  function renderRightPanel() {
    return render(
      <Form
        defaults={{ title: "Pricing", layout: null, noHeaderFooter: false }}
      >
        {control => (
          <DocumentSettingsPanel
            kind="page"
            own={null}
            control={control}
            onOpenSettings={() => {}}
            address={null}
            place={null}
          />
        )}
      </Form>
    );
  }

  it("shows the page's Header and Footer rows, each reading Site default", () => {
    answering(choices);
    renderRightPanel();
    expect(
      screen.getByRole("combobox", { name: "Header" }).textContent
    ).toContain("Site default");
    expect(
      screen.getByRole("combobox", { name: "Footer" }).textContent
    ).toContain("Site default");
    expect(
      screen.queryByRole("combobox", { name: "Header & footer" })
    ).toBeNull();
  });
});

describe("the open page's unsaved choice, shared with the Pages panel", () => {
  /** The page's form, as the test changes its choice of set. */
  let pageForm: ReturnType<typeof useForm<FieldValues>> | undefined;

  /**
   * The page open in the builder: the editor sits inside the entry's form,
   * as the document view draws it, and follows the page's choice.
   */
  function OpenPage() {
    const form = useForm({
      defaultValues: { layout: null, noHeaderFooter: false } as FieldValues,
    });
    values = form.getValues;
    pageForm = form;
    return (
      <FormProvider {...form}>
        <Editor control={form.control} />
      </FormProvider>
    );
  }

  function Editor({ control }: { control: Control<FieldValues> }) {
    usePageChoiceFollowed(control, true);
    return null;
  }

  /** A set chosen in the page's form, as a write of the old field makes it. */
  async function chooseSet(id: string) {
    await act(async () => {
      pageForm?.setValue("layout", id, { shouldDirty: true });
    });
  }

  it("keeps the choice for as long as the page is open", async () => {
    answering(choices);
    render(<OpenPage />);
    const seen = renderHook(() => useUnsavedPageChoice());
    expect(seen.result.current).toBeNull();
    await chooseSet("landing");
    seen.rerender();
    expect(seen.result.current?.chosen.layout).toBe("landing");
    expect(seen.result.current?.saved.layout).toBeNull();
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
    render(<OpenPage />);
    await chooseSet("landing");
    expect(
      renderHook(() => useUnsavedPageChoice()).result.current?.savedIsLive
    ).toBe(false);
    vi.mocked(useDocumentStatus).mockReturnValue(null);
  });

  it("takes a choice of a deleted header & footer back to the site's own", async () => {
    answering(choices);
    render(<OpenPage />);
    await chooseSet("landing");
    act(() => dropPageChoiceOf("landing"));
    expect(values().layout).toBeNull();
    expect(renderHook(() => useUnsavedPageChoice()).result.current).toBeNull();
  });
});
