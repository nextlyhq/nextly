// @vitest-environment jsdom

/**
 * The site's environment in the builder's bar: the admin's own mark, reached
 * through `@nextlyhq/plugin-sdk/admin`, first in the bar's start, on a page's
 * bar and on a header & footer set's own. The editor hides the admin's top
 * bar, where production's "Live" label otherwise is, so this is where a
 * person editing the live site sees it.
 *
 * Everything else in the bar is stood in for by nothing, and the mark by one
 * that says where it was placed: what it draws in each environment is the
 * admin's, tested beside it.
 *
 * @module admin/editor/top-bar/editor-top-bar.environment.test
 */
import { cleanup, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { EditorView } from "../editor-view";

import { useEditorTopBar, type TopBarPage } from "./editor-top-bar";

const { nothing } = vi.hoisted(() => ({ nothing: (): null => null }));

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  DocumentLanguages: () => null,
  DocumentSaveAndPublish: () => null,
  EnvironmentBarMark: () => <p data-testid="environment" />,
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

afterEach(() => {
  cleanup();
});

describe("the builder's bar places the site's environment", () => {
  it.each(["page", "set"] as const)("first in the start of a %s's bar", of => {
    render(<Bar of={of} />);
    const mark = screen.getByTestId("environment");
    const start = screen.getByTestId("start");
    expect(start.firstElementChild).toBe(mark);
    // The control: the rest of the start is drawn after it.
    expect(start.contains(screen.getByTestId("history"))).toBe(true);
    expect(screen.getAllByTestId("environment")).toHaveLength(1);
  });
});
