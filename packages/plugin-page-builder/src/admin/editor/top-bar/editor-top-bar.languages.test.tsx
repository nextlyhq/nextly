// @vitest-environment jsdom

/**
 * The page's Languages button in the builder's bar: the admin's own, reached
 * through `@nextlyhq/plugin-sdk/admin`, placed beside the page's history on a
 * page's bar and on no header & footer set's own; its word steps aside for
 * the globe on a phone's window, as the editor's does.
 *
 * Everything else in the bar is stood in for by nothing, and the button by
 * one that says how it was placed: whether it draws itself (one language, an
 * untranslated page) is the admin's, tested beside it.
 *
 * @module admin/editor/top-bar/editor-top-bar.languages.test
 */
import { cleanup, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { EditorView } from "../editor-view";

import { useEditorTopBar, type TopBarPage } from "./editor-top-bar";

const { nothing } = vi.hoisted(() => ({ nothing: (): null => null }));

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  DocumentLanguages: ({ iconOnly }: { iconOnly?: boolean }) => (
    <p data-testid="languages" data-icon-only={String(iconOnly)} />
  ),
  DocumentSaveAndPublish: () => null,
}));
vi.mock("@nextlyhq/builder/shell", () => ({
  BreakpointSwitcher: () => null,
  PageChecksChip: () => null,
  useDocumentView: (view: unknown) => view,
  useLatestCallback: (call: unknown) => call,
  useLatestOptionalCallback: (call: unknown) => call,
}));
vi.mock("./history-buttons", () => ({
  HistoryButtons: () => <p data-testid="history" />,
}));
vi.mock("./page-title-switcher", () => ({ PageTitleSwitcher: nothing }));
vi.mock("./editor-more-menu", () => ({ EditorMoreMenu: nothing }));
vi.mock("./editor-search", () => ({ SearchButton: nothing }));
vi.mock("./preview-button", () => ({ PreviewButton: nothing }));
vi.mock("../../bindings-report/BindingsToFixChip", () => ({
  BindingsToFixChip: nothing,
}));
vi.mock("../../DocumentStatusPill", () => ({ DocumentStatusPill: nothing }));
vi.mock("../../TemplateOwnDesigns", () => ({ OwnDesignsChip: nothing }));
vi.mock("../canvas/canvas-preview-mode", () => ({ CanvasModeSwitch: nothing }));
vi.mock("../design/site-style-studios", () => ({
  siteStyleStatus: () => undefined,
}));
vi.mock("../header-footer/region-done-dialog", () => ({
  RegionSaveAndPublish: nothing,
}));
vi.mock("../page-checks/page-read-meter", () => ({ PageReadMeter: nothing }));

/** The editor's view, as much of it as the bar reads: a page's, or a set's. */
function view(of: "page" | "set"): EditorView {
  return {
    editor: { document: { kind: of === "page" ? "page" : "header-footer" } },
    page: {},
    requestPanel: () => {},
    search: { setOpen: () => {} },
    chooseDevice: () => {},
    setPreviewWidth: () => {},
    set: of === "set" ? {} : undefined,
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
    regionEditing: { topBar: undefined, preview: undefined },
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

function Bar({ of }: { of: "page" | "set" }): React.JSX.Element {
  const { topBar, topBarCenter, topBarEnd } = useEditorTopBar(view(of), PAGE);
  return (
    <header>
      <div data-testid="start">{topBar}</div>
      <div data-testid="centre">{topBarCenter}</div>
      <div data-testid="end">{topBarEnd}</div>
    </header>
  );
}

/** A window that answers whether it is a phone's, as a browser's does. */
function windowIs(phone: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: phone && query === "(max-width: 599.98px)",
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the builder's bar places the page's Languages button", () => {
  it("beside the page's history, at the start of a page's bar", () => {
    render(<Bar of="page" />);
    const languages = screen.getByTestId("languages");
    expect(screen.getByTestId("start").contains(languages)).toBe(true);
    expect(screen.getByTestId("history").nextElementSibling).toBe(languages);
    // One button, the start's alone.
    expect(screen.getAllByTestId("languages")).toHaveLength(1);
  });

  it("nowhere on a header & footer set's own bar", () => {
    render(<Bar of="set" />);
    // The control: the set's bar is drawn, with its history.
    expect(screen.queryByTestId("history")).not.toBeNull();
    expect(screen.queryByTestId("languages")).toBeNull();
  });

  it.each([
    { window: "a phone's", phone: true, iconOnly: "true" },
    { window: "a desktop's", phone: false, iconOnly: "false" },
  ])(
    "with its word or its globe alone, on $window window",
    ({ phone, iconOnly }) => {
      windowIs(phone);
      render(<Bar of="page" />);
      expect(screen.getByTestId("languages").dataset.iconOnly).toBe(iconOnly);
    }
  );

  it("with its word where the window can't be asked", () => {
    vi.stubGlobal("matchMedia", undefined);
    render(<Bar of="page" />);
    expect(screen.getByTestId("languages").dataset.iconOnly).toBe("false");
  });
});
