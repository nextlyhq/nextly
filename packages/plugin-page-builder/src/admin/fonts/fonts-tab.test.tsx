// @vitest-environment jsdom
/**
 * Settings › Fonts: the builder's one Fonts screen as a tab of the site's
 * Settings, reading the site's fonts through the editor's own site-style read
 * (the stored tier over the site's code), and read-only for a role that may
 * not change the site's design.
 */
import type { FontFaceDef } from "@nextlyhq/blocks-engine";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const can = vi.hoisted(() => ({ update: true }));
const read = vi.hoisted(() => ({
  pending: false,
  error: null as Error | null,
  defaults: undefined as unknown,
  /** More of the merged site style, for a test that needs its classes. */
  more: {} as Record<string, unknown>,
}));

const STORED: FontFaceDef = {
  family: "Stored Sans",
  src: [{ url: "/api/media/a/raw", format: "woff2" }],
  weight: "400",
  style: "normal",
  source: { kind: "upload" },
};
const FROM_CODE: FontFaceDef = {
  family: "Code Serif",
  src: [{ url: "/fonts/code-serif.woff2", format: "woff2" }],
};

vi.mock("@nextlyhq/plugin-sdk/client", () => ({
  useCan: (permission: string) =>
    permission === "update-site-style" ||
    permission === "edit-page-builder-design-system"
      ? can.update
      : false,
}));

// "Publish design changes" reads the site style on its own, through a query
// this tab is drawn without here; its own tests draw it outside a panel too.
vi.mock("../editor/design/publish-design-changes", () => ({
  PublishDesignChangesInHeader: () => null,
}));

vi.mock("../site-style-client", async () => ({
  sameSection: (a: unknown, b: unknown) =>
    JSON.stringify(a ?? null) === JSON.stringify(b ?? null),
  // Outside an editor: no history, and nothing drawn over the read.
  SiteStyleHistoryContext: (await import("react")).createContext(null),
  SiteStylePreviewContext: (await import("react")).createContext(new Map()),
  // The editor's own read, handed the site's code tier: what it merges is
  // what the tab lists.
  useSiteStyle: (defaults: { fonts?: FontFaceDef[] } | undefined) => {
    read.defaults = defaults;
    return {
      siteStyle: {
        fonts: [...(defaults?.fonts ?? []), STORED],
        ...read.more,
      },
      stored: { fonts: [STORED] },
      unreadableFonts: [],
      pending: read.pending,
      error: read.error,
      current: true,
    };
  },
  useHeldSiteStyle: () => ({ extend: () => {}, release: async () => {} }),
  useSaveSiteStyle: () => ({
    save: vi.fn(() => Promise.resolve({ saved: true, issues: {} })),
    reread: vi.fn(),
  }),
  useFontCatalogueClient: () => ({
    load: async () => ({ families: [], previewBase: "", fetchedAt: "" }),
    add: async () => undefined,
  }),
}));

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/admin")>()),
  // The author the catalogue keeps the choice to show previews for.
  useCurrentUserId: () => "u1",
  useUploadMedia: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePluginClientConfig: () => ({ siteStyle: { fonts: [FROM_CODE] } }),
  navigateTo: () => undefined,
}));

// The variable routes, as fakes that find no use: the tab's studio reads
// them, and these tests ask nothing of the counts.
vi.mock("../variables-client", () => {
  const access = {
    usage: async () => ({ whole: true, variables: new Map() }),
    uses: async () => ({
      items: [],
      total: 0,
      hidden: 0,
      hasNext: false,
      complete: true,
    }),
  };
  return { useVariablesClient: () => access };
});

const { SiteFontsTab } = await import("./fonts-tab");
const { SiteStyleHistoryContext } = await import("../site-style-client");
const { RemountOnStyleReplay, StyleRevisionContext } = await import(
  "../editor/design/site-style-history"
);

afterEach(() => {
  cleanup();
  can.update = true;
  read.pending = false;
  read.error = null;
  read.more = {};
});

describe("the Fonts tab", () => {
  it("is the screen named Fonts, by its own title, with no way back to Design", () => {
    render(<SiteFontsTab />);
    // The tab's one region, named by the screen's own heading: Settings
    // around it names the page, not the tab.
    const region = screen.getByRole("region", { name: "Fonts" });
    expect(
      within(region).getByRole("heading", { name: "Fonts", level: 2 })
    ).toBeTruthy();
    expect(
      within(region).queryByRole("button", { name: "Back to Design" })
    ).toBeNull();
  });

  it("lists the stored fonts and the site's code fonts, as the builder reads them", () => {
    render(<SiteFontsTab />);
    const region = screen.getByRole("region", { name: "Fonts" });
    const table = within(region).getByRole("table");
    expect(within(table).getByText("Stored Sans")).toBeTruthy();
    expect(within(table).getByText("Code Serif")).toBeTruthy();
    // The site's code tier is what the read was handed to merge under.
    expect(read.defaults).toMatchObject({ fonts: [FROM_CODE] });
  });

  it("asks before removing a font a heading takes from the text style it follows, naming Headings", async () => {
    // Heading 1 follows Display, whose font is Stored Sans: removing it would
    // change every heading 1.
    read.more = {
      tokens: { tokens: [], siteText: { h1: { textStyle: "ts-display" } } },
      classes: [
        {
          id: "ts-display",
          slug: "display",
          orderIndex: 0,
          role: "text",
          styles: { base: { base: { fontFamily: '"Stored Sans", serif' } } },
        },
      ],
    };
    render(<SiteFontsTab />);
    await userEvent.click(
      within(screen.getByRole("table")).getByRole("button", {
        name: "Actions for Stored Sans",
      })
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Remove" })
    );
    expect(
      screen.getByRole("group", { name: "Remove Stored Sans" }).textContent
    ).toContain("It’s used for Headings.");
  });

  it("is drawn afresh once design changes are discarded in the builder, while a draft beside it in Settings stays", async () => {
    // The builder's Settings is kept through a discard, for its other tabs'
    // drafts, so the tab has to let go of its own copy.
    const after = (rewrites: number) => (
      <StyleRevisionContext.Provider
        value={{ revision: 0, rewrites, settling: false }}
      >
        <RemountOnStyleReplay keepOnRewrite>
          <input aria-label="A draft on another tab" />
          <SiteFontsTab />
        </RemountOnStyleReplay>
      </StyleRevisionContext.Provider>
    );
    const { rerender } = render(after(0));
    await userEvent.type(screen.getByRole("textbox"), "768");
    const before = screen.getByRole("region", { name: "Fonts" });
    rerender(after(0));
    expect(screen.getByRole("region", { name: "Fonts" })).toBe(before);
    rerender(after(1));
    expect(screen.getByRole("region", { name: "Fonts" })).not.toBe(before);
    expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("768");
  });

  it("has the builder's Design panel read afresh as it goes, only where the variables changed", () => {
    // Design stays mounted behind Settings with its own copy of them.
    const rewritten = vi.fn();
    const inEditor = () => (
      <SiteStyleHistoryContext.Provider
        value={{ record: () => () => undefined, settled: new Map(), rewritten }}
      >
        <SiteFontsTab />
      </SiteStyleHistoryContext.Provider>
    );
    read.more = { tokens: { tokens: [] } };
    const looked = render(inEditor());
    looked.unmount();
    expect(rewritten).not.toHaveBeenCalled();

    const edited = render(inEditor());
    read.more = {
      tokens: { tokens: [], siteText: { h1: { textStyle: "ts-display" } } },
    };
    edited.rerender(inEditor());
    expect(rewritten).not.toHaveBeenCalled();
    edited.unmount();
    expect(rewritten).toHaveBeenCalledTimes(1);
  });

  it("offers both ways to add a font to a role that may change the design", () => {
    render(<SiteFontsTab />);
    const region = screen.getByRole("region", { name: "Fonts" });
    expect(
      within(region).getByRole("button", { name: "Add font" })
    ).toBeTruthy();
  });

  it("is read-only for a role that may not", () => {
    can.update = false;
    render(<SiteFontsTab />);
    const region = screen.getByRole("region", { name: "Fonts" });
    expect(
      within(region).queryByRole("button", { name: "Add font" })
    ).toBeNull();
    expect(
      within(region).getByText(
        "You can view the site’s fonts but not change them."
      )
    ).toBeTruthy();
  });

  it("says it is reading while the site's fonts are on their way", () => {
    read.pending = true;
    render(<SiteFontsTab />);
    // The studio's import notice keeps an empty live region mounted too, so
    // the reading line is found by its words, then held to be a status.
    expect(
      screen.getByText("Reading this site’s fonts…").closest('[role="status"]')
        ?.textContent
    ).toBe("Reading this site’s fonts…");
  });
});
