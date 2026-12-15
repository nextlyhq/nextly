// @vitest-environment jsdom

/**
 * The site's environment in the builder's bar: the admin's own mark, reached
 * through `@nextlyhq/plugin-sdk/admin`, right after the bar's back control and
 * before the document's title and status, on a page's bar and on a header &
 * footer set's own, so the bar reads "← · Live · About us · Draft". The editor
 * hides the admin's top bar, where production's "Live" label otherwise is, so
 * this is where a person editing the live site sees it.
 *
 * Drawn by the builder's real shell, whose back control comes first in the
 * bar, around the editor's real columns. The rest of the bar is stood in for
 * by nothing, and the mark, the page's title and the status by parts that
 * say where each was placed: what the mark draws in each environment is the
 * admin's, tested beside it.
 *
 * @module admin/editor/top-bar/editor-top-bar.environment.test
 */
import { BuilderShell } from "@nextlyhq/builder/shell";
import { cleanup, render, screen } from "@testing-library/react";
import * as React from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { EditorView } from "../editor-view";

import { useEditorTopBar, type TopBarPage } from "./editor-top-bar";

const { nothing } = vi.hoisted(() => ({ nothing: (): null => null }));

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  DocumentLanguages: () => null,
  DocumentSaveAndPublish: () => null,
  EnvironmentBarMark: () => <p data-testid="environment" />,
  // No second view of the page here: the bar draws no Page | Details.
  useDocumentDetails: () => null,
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
  // The real shell draws the bar, back control first; only what the bar's
  // columns read of the editor is stood in for.
  ...(await importOriginal<Record<string, unknown>>()),
  BreakpointSwitcher: () => null,
  PageChecksChip: () => null,
  useDocumentView: (view: unknown) => view,
  useLatestCallback: (call: unknown) => call,
  useLatestOptionalCallback: (call: unknown) => call,
}));
vi.mock("./history-buttons", () => ({
  HistoryButtons: () => <p data-testid="history" />,
}));
vi.mock("./page-title-switcher", () => ({
  PageTitleSwitcher: () => <p data-testid="title" />,
}));
vi.mock("./editor-more-menu", () => ({ EditorMoreMenu: nothing }));
vi.mock("./design-changes-offer", () => ({ DesignChangesOffer: nothing }));
vi.mock("./editor-search", () => ({ SearchButton: nothing }));
vi.mock("./preview-button", () => ({ PreviewButton: nothing }));
vi.mock("../../bindings-report/BindingsToFixChip", () => ({
  BindingsToFixChip: nothing,
}));
vi.mock("../../DocumentStatusPill", () => ({
  DocumentStatusPill: () => <p data-testid="status" />,
}));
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
    page: { document: { kind: of === "page" ? "page" : "header-footer" } },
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

/** A shell's room as wide as a desktop window, so the bar is drawn whole. */
class WideResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element): void {
    this.callback(
      [
        {
          target,
          borderBoxSize: [{ inlineSize: 1440, blockSize: 900 }],
          contentRect: { width: 1440, height: 900 },
        } as unknown as ResizeObserverEntry,
      ],
      this as unknown as ResizeObserver
    );
  }
  unobserve(): void {}
  disconnect(): void {}
}

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", WideResizeObserver);
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
  );
});

afterAll(() => {
  vi.unstubAllGlobals();
});

/** The preferences the shell keeps, in memory. */
function memoryStore(): { read(): string | null; write(next: string): void } {
  let value: string | null = null;
  return {
    read: () => value,
    write: next => {
      value = next;
    },
  };
}

/** The builder's real shell, with the editor's own bar columns. */
function Editor({ of }: { of: "page" | "set" }): React.JSX.Element {
  const topBar = useEditorTopBar(view(of), PAGE);
  return (
    <BuilderShell
      onExit={() => {}}
      exitLabel="Back to Pages"
      store={memoryStore()}
      {...topBar}
    />
  );
}

afterEach(() => {
  cleanup();
});

/** Whether `a` comes before `b` in the document. */
function before(a: Element, b: Element): boolean {
  return Boolean(
    a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
  );
}

describe("the builder's bar places the site's environment", () => {
  it.each([
    ["page", "title"],
    ["set", "builder-set-title"],
  ] as const)(
    "right after the back control and before the title and status, on a %s's bar",
    (of, titleId) => {
      render(<Editor of={of} />);
      const back = screen.getByRole("button", { name: "Back to Pages" });
      const mark = screen.getByTestId("environment");
      const title = screen.getByTestId(titleId);
      const status = screen.getByTestId("status");
      // One bar, one mark.
      expect(screen.getAllByTestId("environment")).toHaveLength(1);
      const bar = back.closest("header");
      expect(bar).not.toBeNull();
      expect(bar!.contains(mark)).toBe(true);
      // ← · Live · title · status, with nothing of the bar's between the
      // back control and the mark.
      expect(before(back, mark)).toBe(true);
      expect(before(mark, title)).toBe(true);
      expect(before(title, status)).toBe(true);
      const controls = Array.from(
        bar!.querySelectorAll("button, [data-testid]")
      );
      expect(controls.indexOf(mark)).toBe(controls.indexOf(back) + 1);
    }
  );
});
