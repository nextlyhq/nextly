// @vitest-environment jsdom

/**
 * "Page | Details" in the page editor's bar: last in the start, on a page's
 * bar where the editor shows the page's fields as its second view, and
 * nowhere else. The bar's own controls are the same, in the same places, in
 * both views: only the canvas's tools step aside, which the shell does.
 *
 * Every other control is stood in for by a mark that says where it was put.
 *
 * @module admin/editor/top-bar/editor-top-bar.views.test
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { EditorView } from "../editor-view";

import { useEditorTopBar, type TopBarPage } from "./editor-top-bar";

/** What the title switcher was last handed. */
const titleProps = vi.hoisted(() => ({
  current: undefined as { onAllPages?: unknown } | undefined,
}));

const details = vi.hoisted(() => ({
  current: null as { shown: boolean; show: (shown: boolean) => void } | null,
}));

/** A stand-in that marks where a control was placed. */
function mark(id: string): () => React.JSX.Element {
  return () => <i data-mark={id} />;
}

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  DocumentLanguages: mark("languages"),
  DocumentSaveAndPublish: mark("save-and-publish"),
  EnvironmentBarMark: mark("environment"),
  useDocumentDetails: () => details.current,
  // No history offered here: the bar draws no History.
  useDocumentViewHistory: () => null,
  DocumentHistoryPanel: () => null,
  // No share, no publish holds and no rows for the page's menu here: each
  // has its own component's tests.
  DocumentSharePreview: ({ children }: { children: React.ReactNode }) =>
    children,
  useCanSharePreview: () => false,
  useDocumentPublishHolds: () => null,
  useDocumentMenuActions: () => null,
}));
vi.mock("@nextlyhq/builder/shell", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/builder/shell")>()),
  BreakpointSwitcher: mark("devices"),
  PageChecksChip: mark("checks"),
  useDocumentView: (view: unknown) => view,
  useLatestCallback: (call: unknown) => call,
  useLatestOptionalCallback: (call: unknown) => call,
}));
vi.mock("./history-buttons", () => ({ HistoryButtons: mark("undo-redo") }));
vi.mock("./page-title-switcher", () => ({
  PageTitleSwitcher: (props: { onAllPages?: unknown }) => {
    titleProps.current = props;
    return <i data-mark="title" />;
  },
}));
vi.mock("./editor-more-menu", () => ({ EditorMoreMenu: mark("more") }));
vi.mock("./editor-search", () => ({ SearchButton: mark("search") }));
vi.mock("./preview-button", () => ({ PreviewButton: mark("preview") }));
vi.mock("../../bindings-report/BindingsToFixChip", () => ({
  BindingsToFixChip: mark("bindings"),
}));
vi.mock("../../DocumentStatusPill", () => ({
  DocumentStatusPill: mark("status"),
}));
vi.mock("../../TemplateOwnDesigns", () => ({ OwnDesignsChip: mark("own") }));
vi.mock("../canvas/canvas-preview-mode", () => ({
  CanvasModeSwitch: mark("dark-preview"),
}));
vi.mock("../design/site-style-studios", () => ({
  siteStyleStatus: () => undefined,
}));
vi.mock("../header-footer/region-done-dialog", () => ({
  RegionSaveAndPublish: mark("region-save"),
}));
vi.mock("../page-checks/page-read-meter", () => ({
  PageReadMeter: mark("read-meter"),
}));

/**
 * The editor's view, as much of it as the bar reads, for a document kind; and
 * what is edited, where a header is edited in place on the page.
 */
function view(
  kind: "page" | "component" | "template",
  edited: "page" | "component" | "template" = kind,
  regionBar: unknown = undefined,
  readOnly: EditorView["readOnly"] = undefined
): EditorView {
  return {
    readOnly,
    editor: { document: { kind: edited } },
    page: { document: { kind } },
    requestPanel: () => {},
    search: { setOpen: () => {} },
    chooseDevice: () => {},
    setPreviewWidth: () => {},
    set: undefined,
    userId: "author-1",
    documentDirty: false,
    previewMode: false,
    inline: {
      commit: () => {},
      editing: false,
      editingRich: false,
      inspecting: false,
    },
    canvasRender: {
      styleContext: { breakpoints: [], namedClasses: undefined },
      definitions: undefined,
    },
    siteTokens: undefined,
    canvasRegions: undefined,
    regionEditing: { topBar: regionBar, preview: undefined },
    siteStylePending: false,
    siteStyleError: null,
    editedBreakpoint: "base",
    previewWidth: null,
    pages: { currentPage: null },
  } as unknown as EditorView;
}

const PAGE = {
  title: "About us",
  field: "body",
  canvas: null,
  visitor: {},
  pageData: null,
  openAsForm: undefined,
  pageChecks: [],
  pageFacts: {},
  openSettingsTab: () => {},
} as unknown as TopBarPage;

function Bar({
  kind = "page",
  edited,
  regionBar,
  readOnly,
}: {
  kind?: "page" | "component" | "template";
  edited?: "page" | "component" | "template";
  regionBar?: unknown;
  readOnly?: EditorView["readOnly"];
}): React.JSX.Element {
  const { topBar, topBarCenter, topBarEnd } = useEditorTopBar(
    view(kind, edited, regionBar, readOnly),
    PAGE
  );
  return (
    <header>
      <div data-testid="start">{topBar}</div>
      <div data-testid="centre">{topBarCenter}</div>
      <div data-testid="end">{topBarEnd}</div>
    </header>
  );
}

/** What a column holds, in order: each stand-in's mark, and the switch. */
function column(id: string): string[] {
  return Array.from(
    screen
      .getByTestId(id)
      .querySelectorAll("[data-mark], [data-testid=editor-view-switch]")
  ).map(element =>
    element instanceof HTMLElement && element.dataset.mark !== undefined
      ? element.dataset.mark
      : "switch"
  );
}

/** The column's marks with the "View only" mark, where it is drawn. */
function columnWithViewOnly(id: string): string[] {
  return Array.from(
    screen
      .getByTestId(id)
      .querySelectorAll("[data-mark], [data-testid=builder-view-only]")
  ).map(element =>
    element instanceof HTMLElement && element.dataset.mark !== undefined
      ? element.dataset.mark
      : "view-only"
  );
}

const show = vi.fn();

afterEach(() => {
  cleanup();
  details.current = null;
  show.mockReset();
});

describe("Page | Details in the page editor's bar", () => {
  it("is last in the start of a page's bar, Page pressed while the canvas shows", () => {
    details.current = { shown: false, show };
    render(<Bar />);

    expect(column("start").at(-1)).toBe("switch");
    expect(
      screen.getByRole("button", { name: "Page", pressed: true })
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Details", pressed: false })
    ).toBeTruthy();
    expect(screen.getByRole("group", { name: "View" })).toBeTruthy();
  });

  it("keeps every control of the bar in the same place in both views", () => {
    details.current = { shown: false, show };
    const { unmount } = render(<Bar />);
    const inPage = ["start", "centre", "end"].map(column);
    unmount();

    details.current = { shown: true, show };
    render(<Bar />);
    const inDetails = ["start", "centre", "end"].map(column);

    expect(inDetails).toEqual(inPage);
    // The way back's neighbours, the page's name and status, languages,
    // undo and redo, the checks, Preview, Save and Publish, and ⋯ are all
    // there; the canvas's own tools are hidden by the shell around them.
    expect(inDetails[0]).toEqual(
      expect.arrayContaining([
        "environment",
        "title",
        "status",
        "undo-redo",
        "languages",
        "switch",
      ])
    );
    expect(inDetails[2]).toEqual([
      "search",
      "preview",
      "checks",
      "save-and-publish",
      "more",
    ]);
    expect(
      screen.getByRole("button", { name: "Details", pressed: true })
    ).toBeTruthy();
  });

  it("moves to the view pressed, and stays put on the view already shown", () => {
    details.current = { shown: false, show };
    render(<Bar />);

    fireEvent.click(screen.getByRole("button", { name: "Page" }));
    expect(show).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(show).toHaveBeenCalledWith(true);
  });

  it("goes back to Page from Details", () => {
    details.current = { shown: true, show };
    render(<Bar />);

    fireEvent.click(screen.getByRole("button", { name: "Page" }));
    expect(show).toHaveBeenCalledWith(false);
  });

  it.each(["component", "template"] as const)(
    "is not offered on a %s's bar, which keeps its Settings",
    kind => {
      details.current = { shown: false, show };
      render(<Bar kind={kind} />);
      // The control: the bar is drawn.
      expect(column("start")).toContain("title");
      expect(column("start")).not.toContain("switch");
    }
  );

  it("is not offered where the editor shows no second view", () => {
    render(<Bar />);
    expect(column("start")).toContain("title");
    expect(column("start")).not.toContain("switch");
  });

  it("stays offered while a header is edited in place on the page", () => {
    details.current = { shown: true, show };
    render(<Bar kind="page" edited="component" />);
    expect(column("start")).toContain("switch");
  });

  it("holds Details, saying why, while a header is edited in place", () => {
    details.current = { shown: false, show };
    render(
      <Bar kind="page" edited="component" regionBar={{ save: "header" }} />
    );
    const button = screen.getByRole("button", { name: "Details" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("title")).toBe(
      "Finish editing the header or footer first"
    );
    fireEvent.click(button);
    expect(show).not.toHaveBeenCalled();
  });
});

describe("the bar of a page the person may only look at", () => {
  it("marks it View only after the status, and leaves out undo, redo and the fix chips", () => {
    details.current = { shown: false, show };
    render(<Bar readOnly="access" />);

    const start = columnWithViewOnly("start");
    expect(
      start.slice(start.indexOf("status"), start.indexOf("status") + 2)
    ).toEqual(["status", "view-only"]);
    expect(start).not.toContain("undo-redo");
    expect(start).not.toContain("bindings");
    // Kept: the way to look around, in both views.
    expect(start).toEqual(
      expect.arrayContaining(["title", "status", "languages"])
    );
    expect(column("start")).toContain("switch");
  });

  it("keeps Preview, Save and Publish as the admin offers them, and ⋯, with no Search or checks", () => {
    render(<Bar readOnly="access" />);
    expect(column("end")).toEqual(["preview", "save-and-publish", "more"]);
  });

  it("says why by its cause: the person's access", () => {
    render(<Bar readOnly="access" />);
    const mark = screen.getByTestId("builder-view-only");
    expect(mark.textContent).toContain("View only");
    expect(mark.getAttribute("title")).toBe(
      "Your access lets you view this page, but not change it. If you need to change it, ask an admin."
    );
    // Read with the words, not only on hover.
    expect(mark.textContent).toContain(mark.getAttribute("title"));
  });

  it("says why by its cause: the page's removal from code", () => {
    render(<Bar readOnly="removed-from-code" />);
    expect(screen.getByTestId("builder-view-only").getAttribute("title")).toBe(
      "This page's collection or Single was removed from the site's code, so it can't be changed."
    );
  });

  it("offers no All pages… in the title's menu, which opens a panel", () => {
    render(<Bar readOnly="access" />);
    expect(titleProps.current?.onAllPages).toBeUndefined();
  });

  it("draws no mark and keeps every tool for someone who may edit", () => {
    // CONTROL: the same bar, editable.
    render(<Bar />);
    expect(titleProps.current?.onAllPages).toBeTypeOf("function");
    expect(screen.queryByTestId("builder-view-only")).toBeNull();
    expect(column("start")).toEqual(
      expect.arrayContaining(["undo-redo", "bindings"])
    );
    expect(column("end")).toEqual([
      "search",
      "preview",
      "checks",
      "save-and-publish",
      "more",
    ]);
  });
});
