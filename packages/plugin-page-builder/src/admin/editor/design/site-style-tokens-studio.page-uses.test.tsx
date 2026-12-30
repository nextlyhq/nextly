// @vitest-environment jsdom
/**
 * The open page's uses, read from the editor's document, in the Spacing tab
 * and the import: a use the author has made and not yet saved, which no
 * count knows of, keeps "Space 4" listed and holds the starter spacing and
 * radius from the import's offer to remove them.
 *
 * The routes are replaced with fakes that count every variable unused.
 */
import {
  DEFAULT_LIMITS,
  DOCUMENT_FORMAT_VERSION,
  defaultSiteTokens,
  type BlockDocument,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { BuilderShell } from "@nextlyhq/builder/shell";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/** Each save the studio sends, as the site's save would receive it. */
const saved = vi.hoisted(() => ({ calls: [] as unknown[][] }));

// "Publish design changes" reads the site style on its own, through a query
// these studios are drawn without; its own tests draw it.
vi.mock("./publish-design-changes", () => ({
  PublishDesignChangesInHeader: () => null,
}));
vi.mock("@nextlyhq/plugin-sdk/client", () => ({
  // And the page editor's switches, which every role that edits pages holds.
  useCan: (permission: string) =>
    permission === "update-site-style" ||
    permission.startsWith("edit-page-builder-") ||
    permission === "use-page-builder-custom-values",
}));

vi.mock("../../site-style-client", async () => ({
  SiteStyleHistoryContext: (await import("react")).createContext(null),
  SiteStylePreviewContext: (await import("react")).createContext(new Map()),
  useSaveSiteStyle: () => ({
    save: (...args: unknown[]) => {
      saved.calls.push(args);
      return Promise.resolve({ saved: true, issues: [] });
    },
  }),
  useHeldSiteStyle: () => ({ extend: () => {}, release: async () => {} }),
  useFontCatalogueClient: () => ({
    load: async () => ({ families: [], previewBase: "", fetchedAt: "" }),
    add: async () => undefined,
  }),
}));

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/admin")>()),
  usePluginClientConfig: () => undefined,
}));

// The variable routes, as fakes: nothing saved uses any variable.
vi.mock("../../variables-client", async () => {
  const { useMemo } = await import("react");
  const none = { pages: 0, components: 0, patterns: 0, layouts: 0 };
  return {
    useVariablesClient: () =>
      useMemo(
        () => ({
          usage: async (ids: readonly string[]) => ({
            whole: true,
            counting: false,
            mayCount: false,
            variables: new Map(
              ids.map(id => [
                id,
                {
                  documents: 0,
                  byKind: none,
                  sharedStyles: [],
                  blockDefaults: [],
                  variables: [],
                  siteText: [],
                  complete: true,
                },
              ])
            ),
          }),
          uses: async () => ({
            items: [],
            total: 0,
            hidden: 0,
            hasNext: false,
            complete: true,
          }),
        }),
        []
      ),
  };
});

import {
  STARTER_DESIGN_VALUES,
  STARTER_HEADING_SIZES,
} from "../../../site-style-starter";

import { DesignPanel } from "./design-panel";
import {
  PageVariablesTab,
  TokensStudio,
  VariablesTab,
  type OpenPage,
} from "./site-style-studios";

afterEach(cleanup);

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => undefined;
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

/** A new site's variables: the engine's, with the starter values. */
const FRESH: SiteTokenSet = {
  tokens: [...defaultSiteTokens(), ...STARTER_DESIGN_VALUES],
};

/** The open page, its one block padded by `token`; not saved. */
function pageUsing(token: string): OpenPage {
  const document: BlockDocument = {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      {
        id: "b1",
        type: "core/text",
        version: 1,
        props: {},
        styles: { base: { base: { paddingTop: { $token: token } } } },
      },
    ],
  };
  return {
    document,
    components: new Map(),
    regions: [],
    limits: DEFAULT_LIMITS,
  };
}

/** The Design panel on its Spacing tab, as the editor draws it. */
function Studio({
  page,
  spacing,
  merged = FRESH,
}: {
  page: OpenPage;
  spacing?: () => React.ReactNode;
  /** The site's variables; a new site's unless given. */
  merged?: SiteTokenSet;
}): React.JSX.Element {
  const [current, choose] = React.useState<string | null>("spacing");
  return (
    <DesignPanel
      view={{ current, choose }}
      frame={tabs => (
        <TokensStudio
          merged={merged}
          code={undefined}
          pending={false}
          importing={{ openPage: page }}
        >
          {tabs}
        </TokensStudio>
      )}
      tabs={{
        colours: () => <PageVariablesTab tab="colours" page={page} />,
        type: () => <VariablesTab tab="type" />,
        spacing:
          spacing ?? (() => <PageVariablesTab tab="spacing" page={page} />),
        styles: () => null,
      }}
    />
  );
}

/** Open every folded group, once they are drawn. */
async function openFoldedGroups(): Promise<void> {
  await waitFor(() =>
    expect(document.querySelector(".nx-vars__group-toggle")).not.toBeNull()
  );
  for (const toggle of document.querySelectorAll<HTMLElement>(
    '.nx-vars__group-toggle[aria-expanded="false"]'
  )) {
    fireEvent.click(toggle);
  }
}

/** The names the open tab lists. */
const spacingNames = (): string[] =>
  [...document.querySelectorAll(".nx-vars__row .nx-vars__name")].map(
    name => name.textContent ?? ""
  );

/** Let the counts, which call every variable unused, arrive. */
async function countsRead(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 50));
  });
}

describe("the Spacing tab", () => {
  it("lists Space 4 while the open page uses it unsaved, though no count does", async () => {
    render(<Studio page={pageUsing("space.4")} />);
    await openFoldedGroups();
    await countsRead();
    expect(spacingNames()).toContain("Space 4");
    // The tab's own values are listed beside it.
    expect(spacingNames()).toContain("2XS");
  });

  it("hides it where the tab is not given the page, as before (CONTROL)", async () => {
    render(
      <Studio
        page={pageUsing("space.4")}
        spacing={() => <VariablesTab tab="spacing" />}
      />
    );
    await openFoldedGroups();
    await countsRead();
    await waitFor(() => expect(spacingNames()).not.toContain("Space 4"));
    expect(spacingNames()).toContain("2XS");
  });
});

/** A DTCG file bringing a spacing value of its own. */
const GUTTER = JSON.stringify({
  space: {
    gutter: { $type: "dimension", $value: { value: 20, unit: "px" } },
  },
});

const OFFER = "Remove the starter spacing steps and corners";

/** Choose `GUTTER` to import, and wait for the preview. */
async function importGutter(): Promise<void> {
  const chosen = new File([GUTTER], "kit.tokens.json", {
    type: "application/json",
  });
  Object.defineProperty(chosen, "text", {
    value: () => Promise.resolve(GUTTER),
  });
  const input = await screen.findByLabelText("Choose variable files to import");
  await act(async () => {
    fireEvent.change(input, { target: { files: [chosen] } });
  });
  await screen.findByRole(
    "dialog",
    { name: "Import variables" },
    { timeout: 6_000 }
  );
}

describe("the import's offer to remove the starter values", () => {
  it("is not made while the open page uses one unsaved", async () => {
    render(<Studio page={pageUsing("space.m")} />);
    await importGutter();
    expect(screen.queryByRole("checkbox", { name: OFFER })).toBeNull();
  });

  it("is made while the open page uses none of them (CONTROL)", async () => {
    render(<Studio page={pageUsing("space.4")} />);
    await importGutter();
    expect(screen.getByRole("checkbox", { name: OFFER })).toBeDefined();
  });
});

/** The variables of the last save the studio sent, by name. */
function lastSaved(): Map<string, unknown> {
  const sent = saved.calls.at(-1)?.[1] as SiteTokenSet | undefined;
  return new Map((sent?.tokens ?? []).map(token => [token.name, token]));
}

describe("a site's growing H1 to H3", () => {
  /** A site holding the growing heading sizes a new site starts with. */
  const withHeadings = (
    starter: readonly SiteTokenSet["tokens"][number][]
  ) => ({
    tokens: [...defaultSiteTokens(), ...starter, ...STARTER_HEADING_SIZES],
  });

  it("are left as they were by a ticked import that removes the starter values", async () => {
    saved.calls.length = 0;
    render(
      <Studio
        page={pageUsing("space.4")}
        merged={withHeadings(STARTER_DESIGN_VALUES)}
      />
    );
    await importGutter();
    fireEvent.click(screen.getByRole("checkbox", { name: OFFER }));
    fireEvent.click(screen.getByRole("button", { name: "Import" }));

    await waitFor(() => expect(saved.calls.length).toBeGreaterThan(0));
    const stored = lastSaved();
    // CONTROL: the ticked import did remove the starter values.
    expect(stored.has("space.gutter")).toBe(true);
    expect(stored.has("space.m")).toBe(false);
    for (const heading of STARTER_HEADING_SIZES) {
      expect(stored.get(heading.name)).toEqual(heading);
    }
  });

  it("are not added to an existing site by Add the starter spacing and radius", async () => {
    saved.calls.length = 0;
    // An existing site that never set its own heading sizes: it reads the
    // built-in fixed ones, and the add must leave them so.
    render(
      <Studio
        page={pageUsing("space.4")}
        merged={{ tokens: defaultSiteTokens() }}
      />
    );
    await openFoldedGroups();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Add the starter spacing and radius",
      })
    );
    // What it would add is shown first; confirming it adds them.
    fireEvent.click(
      screen.getByRole("button", {
        name: `Add ${String(STARTER_DESIGN_VALUES.length)} values`,
      })
    );

    await waitFor(() => expect(saved.calls.length).toBeGreaterThan(0));
    const stored = lastSaved();
    // CONTROL: the add did add the starter values.
    for (const value of STARTER_DESIGN_VALUES) {
      expect(stored.get(value.name)).toEqual(value);
    }
    for (const heading of STARTER_HEADING_SIZES) {
      expect(stored.has(heading.name)).toBe(false);
    }
  });
});

/** The editor's shell with the Design panel open on its Text tab. */
function ShellOnText({
  merged,
  device,
  onDevice,
}: {
  merged: SiteTokenSet;
  /** The screen the canvas is asked to draw, as its device buttons ask. */
  device: { readonly breakpoint: string | null; readonly count: number };
  onDevice: (breakpoint: string | null) => void;
}): React.JSX.Element {
  const store = React.useMemo(() => {
    let value: string | null = null;
    return {
      read: () => value,
      write: (next: string) => {
        value = next;
      },
    };
  }, []);
  return (
    <BuilderShell
      store={store}
      openPanelRequest={{ panel: "design", view: "type", count: 1 }}
      editingBreakpointRequest={device}
      onEditingBreakpointChange={onDevice}
      renderPanel={(panel, view) =>
        panel === "design" ? (
          <DesignPanel
            view={view}
            frame={tabs => (
              <TokensStudio
                merged={merged}
                code={undefined}
                pending={false}
                importing={{ openPage: pageUsing("space.4") }}
              >
                {tabs}
              </TokensStudio>
            )}
            tabs={{
              colours: () => null,
              type: () => <VariablesTab tab="type" />,
              spacing: () => null,
              styles: () => null,
            }}
          />
        ) : null
      }
    />
  );
}

describe("the canvas previewing another screen", () => {
  it("writes no heading size while the Text tab is open on Tablet and then Mobile", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }))
    );
    try {
      saved.calls.length = 0;
      const merged = {
        tokens: [...defaultSiteTokens(), ...STARTER_HEADING_SIZES],
      };
      const shown: (string | null)[] = [];
      const onDevice = (breakpoint: string | null) => shown.push(breakpoint);
      const view = render(
        <ShellOnText
          merged={merged}
          device={{ breakpoint: null, count: 0 }}
          onDevice={onDevice}
        />
      );
      // The Text tab is open, listing H1 as the site's own size.
      await openFoldedGroups();
      await screen.findByRole("button", { name: /^H1/ });

      for (const [count, breakpoint] of [
        [1, "tablet"],
        [2, "mobile"],
      ] as const) {
        view.rerender(
          <ShellOnText
            merged={merged}
            device={{ breakpoint, count }}
            onDevice={onDevice}
          />
        );
        await countsRead();
      }

      // CONTROL: the canvas did move to each screen.
      expect(shown).toEqual(expect.arrayContaining(["tablet", "mobile"]));
      // And nothing was written: no size for either screen, H1 to H3 kept.
      expect(saved.calls).toEqual([]);
      expect(screen.getByRole("button", { name: /^H1/ })).toBeDefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
