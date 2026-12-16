/**
 * The entry editor's document panel: its sections beside the fields, how it
 * shares the right side with the preview pane, and how it sits at each width
 * the editor can have.
 *
 * The bar is a recorder, so what is asserted is what the editor HANDS it (the
 * toggles it runs, the mode it is told), and the pane is a recorder that still
 * renders the editor, so the panel is the editor's own, as drawn.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import userEvent from "@testing-library/user-event";
import { cloneElement } from "react";

import { act, render, screen, within } from "@admin/__tests__/utils";

const { barProps, paneProps, branding, translating, siteLocales } = vi.hoisted(
  () => ({
    barProps: vi.fn(),
    paneProps: vi.fn(),
    // What admin-meta hands the editor; empty unless a test places a section.
    branding: { current: {} as Record<string, unknown> },
    // Whether the editor is in translation mode; off unless a test turns it on.
    translating: { current: false },
    // The site's languages; none unless a test configures them.
    siteLocales: { list: [] as { code: string; label: string }[] },
  })
);

// The panel's details read, answered with nothing, so the panel is drawn on
// the first render: holding it until the read answers is the sidebar's own
// test.
vi.mock(
  "@admin/components/features/entries/EntryForm/entry-details-read",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("@admin/components/features/entries/EntryForm/entry-details-read")
    >()),
    useEntryDetailsRead: () => ({ details: undefined, settled: true }),
  })
);
vi.mock("../DocumentBar", () => ({
  DocumentBar: (props: Record<string, unknown>) => {
    barProps(props);
    return <div data-testid="document-bar" />;
  },
}));
vi.mock("@admin/components/features/entries/PreviewMode/PreviewPanes", () => ({
  PreviewPanes: ({
    children,
    ...rest
  }: { children: React.ReactNode } & Record<string, unknown>) => {
    paneProps(rest);
    return <div data-testid="pane">{children}</div>;
  },
}));
// Translation mode on, as its page would set it, only where a test asks; the
// source pane itself is not what these tests read, so it draws the editor.
vi.mock(
  "@admin/components/features/entries/TranslationMode/useTranslationSource",
  async importOriginal => {
    const real =
      await importOriginal<
        typeof import("@admin/components/features/entries/TranslationMode/useTranslationSource")
      >();
    return {
      ...real,
      useTranslationSource: (
        input: Parameters<typeof real.useTranslationSource>[0]
      ) =>
        translating.current
          ? {
              source: {
                sourceLocale: "fr",
                sourceLabel: "French",
                targetLabel: "English",
                rtl: false,
                fields: [],
                values: {},
              },
              active: true,
              onEnter: undefined,
              onExit: () => {},
            }
          : real.useTranslationSource(input),
    };
  }
);
vi.mock(
  "@admin/components/features/entries/TranslationMode/TranslationPanes",
  () => ({
    TranslationPanes: ({ children }: { children: React.ReactNode }) => (
      <>{children}</>
    ),
  })
);
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({
    enabled: siteLocales.list.length > 1,
    locales: siteLocales.list,
    defaultLocale: "en",
    fallback: true,
    getLocale: (code: string | undefined) =>
      siteLocales.list.find(locale => locale.code === code),
  }),
}));
// Every language of the Languages menu answered as one the person may open and
// change, so a row that offers its language offers to translate it.
vi.mock("@admin/components/features/languages-menu/useLocaleMayChange", () => ({
  useLocaleMayChange: (args: { enabled: boolean }) =>
    args.enabled ? { read: true, update: true } : undefined,
}));
vi.mock("@admin/hooks/queries/useGeneralSettings", () => ({
  useGeneralSettings: () => ({ data: { siteUrl: "https://site.example" } }),
}));
vi.mock("@admin/hooks/queries/useReleases", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useReleases")
  >()),
  useReleasesContaining: () => ({
    data: { items: [] },
    isError: false,
    isPending: false,
  }),
}));
// The Publishing section asks through the hook's own module.
vi.mock("@admin/hooks/queries/useReleasesContaining", () => ({
  useReleasesContaining: () => ({
    data: { items: [] },
    isError: false,
    isPending: false,
  }),
}));
vi.mock("@admin/hooks/useCan", () => ({ useCan: () => true }));
// A viewer signed in: a section a plugin declares waits for one.
vi.mock("@admin/hooks/useDashboardUser", () => ({
  useDashboardUser: () => ({ user: { id: "u1" } }),
}));
vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => branding.current,
}));

import {
  registerComponent,
  unregisterComponent,
  type DocumentPanelSectionProps,
} from "@admin/lib/plugins/component-registry";

import { EntryForm } from "../EntryForm";
import { useDocumentPreview, type DocumentPreview } from "../EntryFormContext";

const collection = {
  name: "posts",
  label: "Posts",
  status: true,
  fields: [{ name: "title", type: "text", label: "Title" }],
  admin: { preview: { hasPreview: true } },
} as never;

const entry = {
  id: "e1",
  title: "Hello",
  status: "published",
  createdAt: "2026-10-01T09:00:00Z",
  updatedAt: "2026-10-02T09:00:00Z",
} as never;

/** Lays the editor's frame out this wide, as a browser would. */
function editorWidth(width: number): void {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return {
        width: this.hasAttribute("data-document-editor-frame") ? width : 0,
      } as DOMRect;
    }
  );
}

function renderEditor() {
  return render(
    <EntryForm collection={collection} entry={entry} mode="edit" />
  );
}

function lastBar(): Record<string, unknown> {
  const calls = barProps.mock.calls;
  expect(calls.length, "the bar was never rendered").toBeGreaterThan(0);
  return calls.at(-1)![0] as Record<string, unknown>;
}

function lastPane(): Record<string, unknown> {
  return paneProps.mock.calls.at(-1)![0] as Record<string, unknown>;
}

const run = (prop: string) =>
  act(() => {
    (lastBar()[prop] as () => void)();
  });

const dockedPanel = () =>
  screen.queryByRole("complementary", { name: "Document panel" });

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  branding.current = {};
  translating.current = false;
  siteLocales.list = [];
});
afterEach(() => vi.restoreAllMocks());

describe("the entry editor's document panel", () => {
  it("reads Status and Details beside the fields", () => {
    renderEditor();
    const panel = dockedPanel();
    expect(panel).toHaveAttribute("data-document-panel", "docked");
    const sections = within(panel!)
      .getAllByRole("region")
      .map(section => section.getAttribute("data-panel-section"));
    // No Publishing section: it is drawn only while the document is scheduled.
    expect(sections).toEqual(["Status", "Details"]);
    expect(
      within(panel!).getByRole("region", { name: "Status" })
    ).toHaveTextContent("This document is published and up to date.");
  });

  it("folds while the preview is open, and closes the preview when it is shown again", () => {
    renderEditor();
    expect(dockedPanel()).toBeInTheDocument();
    expect(lastBar().isRailCollapsed).toBe(false);

    run("onTogglePreviewPane");
    expect(lastPane().open).toBe(true);
    expect(dockedPanel()).not.toBeInTheDocument();
    expect(lastBar().isRailCollapsed).toBe(true);

    run("onToggleRail");
    expect(lastPane().open).toBe(false);
    expect(dockedPanel()).toBeInTheDocument();
  });

  it("keeps the id beside the fields only while the docked panel is not there to carry it", () => {
    renderEditor();
    const copies = () =>
      screen.getAllByRole("button", { name: /copy id to clipboard/i });
    // Docked and open: the panel's Details carry it, once.
    expect(copies()).toHaveLength(1);
    expect(dockedPanel()).toContainElement(copies()[0]!);
    run("onToggleRail");
    // Folded: the line under the title carries it, once.
    expect(copies()).toHaveLength(1);
    expect(dockedPanel()).not.toBeInTheDocument();
  });
});

describe("the entry editor's document panel under 1000px", () => {
  it("is not on screen until asked for, then floats over the fields", () => {
    editorWidth(860);
    renderEditor();
    expect(lastBar().panelMode).toBe("floating");
    expect(screen.queryByText("Created")).not.toBeInTheDocument();
    // The id is still offered, on the line under the title.
    expect(
      screen.getByRole("button", { name: /copy id to clipboard/i })
    ).toBeInTheDocument();

    run("onToggleRail");
    expect(
      screen.getByRole("complementary", { name: "Document panel" })
    ).toHaveAttribute("data-document-panel", "floating");
  });
});

describe("the entry editor's document panel under 600px", () => {
  it("tells the bar to fold its controls into the menu, and opens as a sheet", () => {
    editorWidth(390);
    renderEditor();
    expect(lastBar().panelMode).toBe("sheet");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    run("onToggleRail");
    expect(screen.getByRole("dialog", { name: "Document" })).toHaveAttribute(
      "data-document-panel",
      "sheet"
    );
  });
});

describe("a side panel section declared to sit above the form on a phone", () => {
  const DESIGN = "test/designs#Design";

  function Design(props: DocumentPanelSectionProps) {
    return <p>Design of {props.entryId}</p>;
  }

  beforeEach(() => {
    registerComponent(DESIGN, Design as never);
    branding.current = {
      contributions: {
        "collection.edit": {
          sidebarSection: [
            {
              id: "acme-designs.design",
              kind: "sidebarSection",
              plugin: "@acme/designs",
              label: "Design",
              component: DESIGN,
              narrow: "above-form",
            },
            { builtIn: "status" },
            { builtIn: "publishing" },
            { builtIn: "details" },
          ],
        },
      },
    };
  });
  afterEach(() => unregisterComponent(DESIGN));

  it("is drawn under the title, above the fields, without opening the sheet, and not again in it", () => {
    editorWidth(390);
    renderEditor();
    const design = screen.getByRole("region", { name: "Design" });
    expect(design).toHaveTextContent("Design of e1");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // After the id line under the title, so it opens the field column.
    const idCopy = screen.getByRole("button", {
      name: /copy id to clipboard/i,
    });
    expect(
      idCopy.compareDocumentPosition(design) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    run("onToggleRail");
    const sheet = screen.getByRole("dialog", { name: "Document" });
    const inSheet = within(sheet)
      .getAllByRole("region")
      .map(section => section.getAttribute("data-panel-section"));
    expect(inSheet).not.toContain("Design");
    expect(inSheet).toContain("Details");
    // The open sheet is modal, so the page behind it is hidden from the
    // accessibility tree; the one above the form still counts.
    expect(
      screen.getAllByRole("region", { name: "Design", hidden: true })
    ).toHaveLength(1);
  });

  it("stays in the docked panel, where it was placed, on a wide editor", () => {
    renderEditor();
    expect(
      screen.queryByTestId("document-panel-above-form")
    ).not.toBeInTheDocument();
    const sections = within(dockedPanel()!)
      .getAllByRole("region")
      .map(section => section.getAttribute("data-panel-section"));
    expect(sections).toEqual(["Design", "Status", "Details"]);
  });
});

describe("a side panel section opening the preview beside the form", () => {
  const SHOWS = "test/designs#Shows";

  const heard: (DocumentPreview | null)[] = [];

  function Shows() {
    const preview = useDocumentPreview();
    heard.push(preview);
    return (
      <button type="button" onClick={() => preview?.openBeside?.()}>
        Preview
      </button>
    );
  }

  beforeEach(() => {
    heard.length = 0;
    registerComponent(SHOWS, Shows as never);
    branding.current = {
      contributions: {
        "collection.edit": {
          sidebarSection: [
            {
              id: "acme-designs.design",
              kind: "sidebarSection",
              plugin: "@acme/designs",
              label: "Design",
              component: SHOWS,
            },
            { builtIn: "status" },
          ],
        },
      },
    };
  });
  afterEach(() => unregisterComponent(SHOWS));

  it("opens the pane and folds the panel, as the bar's press does", () => {
    renderEditor();
    expect(lastPane().open).toBe(false);

    act(() => {
      within(dockedPanel()!).getByRole("button", { name: "Preview" }).click();
    });
    expect(lastPane().open).toBe(true);
    expect(dockedPanel()).not.toBeInTheDocument();
    expect(lastBar().isRailCollapsed).toBe(true);
    expect(lastBar().previewPaneOpen).toBe(true);
  });

  it("hands the section the same opener while the form only renders again", () => {
    const { rerender } = renderEditor();
    const first = heard.at(-1)?.openBeside;
    expect(typeof first).toBe("function");
    const renders = heard.length;

    rerender(<EntryForm collection={collection} entry={entry} mode="edit" />);

    // A new opener on every render of the form would hand every section a
    // new one each time, and redo whatever it keys on it.
    expect(heard.length).toBeGreaterThan(renders);
    expect(heard.at(-1)?.openBeside).toBe(first);
  });

  it("offers no preview beside the form in translation mode, where the pane cannot show", () => {
    translating.current = true;
    renderEditor();
    const preview = heard.at(-1);
    // The preview itself stands: the section opens it in a tab instead.
    expect(typeof preview?.open).toBe("function");
    expect(preview?.openBeside).toBeUndefined();
  });
});

describe("the entry's Languages button, with a language named to translate from", () => {
  const localized = { ...(collection as object), localized: true } as never;

  beforeEach(() => {
    siteLocales.list = [
      { code: "en", label: "English" },
      { code: "de", label: "German" },
    ];
  });

  /**
   * Opens the Languages menu the editor hands its bar, editing German with
   * English named as its source, and gives back German's row and whether the
   * editor said German is being translated.
   */
  async function germanRow(
    sourceDocument: Record<string, unknown> | undefined
  ): Promise<{ translating: unknown; row: HTMLElement }> {
    render(
      <EntryForm
        collection={localized}
        entry={entry}
        mode="edit"
        locale="de"
        translation={{ from: "en", sourceDocument }}
      />
    );
    const control = lastBar().languagesControl as React.ReactElement<
      Record<string, unknown>
    >;
    // Nothing holding the language on screen, so German's row is drawn as a
    // way to it whatever this editor's lock has settled to.
    const { container } = render(
      cloneElement(control, {
        hold: {
          viewingPastVersion: false,
          recovering: false,
          changeAwaiting: false,
          documentHeld: false,
        },
      })
    );
    await userEvent.click(
      within(container).getByRole("button", { name: /Languages/ })
    );
    const menu = await screen.findByRole("menu");
    return {
      translating: control.props.translating,
      row: within(menu).getByRole("menuitem", { name: /^German/ }),
    };
  }

  it("still offers Translate on the language while its source has not been read", async () => {
    // No source document: the page is still reading it, or its read failed.
    // No source pane is beside the fields, so German is not being translated.
    const { translating: handed, row } = await germanRow(undefined);
    expect(handed).toBe(false);
    expect(row).not.toHaveAttribute("aria-current");
    // A way to German, wherever its translating is done.
    expect(row.getAttribute("href")).toMatch(/[?&]locale=de(&|$)/);
    expect(row.textContent).toMatch(/Translate$/);
  });

  it("marks the language as the one being translated once its source is read", async () => {
    const { translating: handed, row } = await germanRow({ title: "Hello" });
    expect(handed).toBe(true);
    expect(row).toHaveAttribute("aria-current", "true");
    expect(row).not.toHaveAttribute("href");
    expect(row.textContent).not.toMatch(/Translate$/);
  });
});
