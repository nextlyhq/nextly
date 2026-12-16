// @vitest-environment jsdom

/**
 * The inspector for a person whose role narrows what they may change: each
 * control whose change needs a switch the role lacks is disabled, pointing
 * to the reason, and nothing else changes.
 *
 * - Without words and images: the Content tab's fields, and "Never quote".
 * - Without layout and spacing: Hide on.
 * - Without code: the block's HTML id and attributes.
 * - Without both words and layout: a Style section none of whose values the
 *   role may set.
 * - A role holding every switch sees every control as before.
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type BreakpointSet,
  type PageEditKind,
} from "@nextlyhq/blocks-engine";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { ROLE_RIGHT_WORDS } from "../glossary/words";
import { EditorAllowedEditsContext } from "../rights/editor-rights";
import type { EditorState } from "../store/editor-state";

import { InspectorPanel } from "./inspector-panel";

beforeAll(() => {
  // Radix measures and scrolls; jsdom provides neither.
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

beforeEach(() => {
  registerBlocks(
    [
      {
        name: "acme/text",
        version: 1,
        description: "Some words.",
        example: { props: {} },
        editor: { label: "Text" },
        props: { body: { type: "text", role: "content" } },
        supports: { spacing: true },
        render: () => null,
      },
    ] as never,
    { source: "inspector-role-rights-test" }
  );
});

afterEach(() => {
  cleanup();
  clearBlocks();
});

const SITE: BreakpointSet = {
  viewport: [
    { id: BASE_BREAKPOINT, label: "Desktop" },
    { id: "mobile", label: "Mobile", maxWidth: 640 },
  ],
  container: [],
} as BreakpointSet;

const PAGE: BlockDocument = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    {
      id: "t",
      type: "acme/text",
      version: 1,
      props: { body: "Hello" },
    } as BlockNode,
  ],
} as BlockDocument;

function editorFor(document: BlockDocument): EditorState {
  return {
    document,
    selectedId: "t",
    selection: { ids: ["t"], primary: "t" },
    applyAll: vi.fn(() => document),
    select: vi.fn(),
    apply: vi.fn(() => document),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    composed: () => undefined,
  } as unknown as EditorState;
}

/** Every kind but those named. */
function without(...missing: PageEditKind[]): ReadonlySet<PageEditKind> {
  const all: PageEditKind[] = [
    "content",
    "structure",
    "layout",
    "customValues",
    "code",
  ];
  return new Set(all.filter(kind => !missing.includes(kind)));
}

function renderFor(allowed: ReadonlySet<PageEditKind> | undefined): void {
  render(
    <EditorAllowedEditsContext.Provider value={allowed}>
      <InspectorPanel editor={editorFor(PAGE)} breakpoints={SITE} />
    </EditorAllowedEditsContext.Provider>
  );
}

const disabled = (element: Element): boolean => element.matches(":disabled");

const body = (): Element => screen.getByLabelText("Body");

function openTab(name: string): void {
  fireEvent.mouseDown(screen.getByRole("tab", { name }));
}

const anchor = (): Element => screen.getByLabelText("Anchor (ID)");

const hideOnMobile = (): Element =>
  screen.getByRole("button", { name: "Hide on Mobile" });

describe("a role holding every switch", () => {
  it("sees every control as before, with no reason", () => {
    renderFor(undefined);
    expect(disabled(body())).toBe(false);
    openTab("Advanced");
    expect(disabled(anchor())).toBe(false);
    expect(disabled(hideOnMobile())).toBe(false);
    for (const reason of Object.values(ROLE_RIGHT_WORDS)) {
      expect(screen.queryByText(reason)).toBeNull();
    }
  });
});

describe("a role without words and images", () => {
  it("holds the Content tab's fields with the reason, and nothing else", () => {
    renderFor(without("content"));
    expect(disabled(body())).toBe(true);
    expect(screen.getAllByText(ROLE_RIGHT_WORDS.content).length).toBe(1);
    openTab("Advanced");
    expect(disabled(anchor())).toBe(false);
    expect(disabled(hideOnMobile())).toBe(false);
  });
});

describe("a role without layout and spacing", () => {
  it("holds Hide on with the reason, and leaves the words and the HTML", () => {
    renderFor(without("layout"));
    expect(disabled(body())).toBe(false);
    openTab("Advanced");
    expect(disabled(hideOnMobile())).toBe(true);
    expect(screen.getByText(ROLE_RIGHT_WORDS.layout)).toBeTruthy();
    expect(disabled(anchor())).toBe(false);
  });
});

describe("a role without code", () => {
  it("holds the block's HTML id with the reason, and leaves the rest", () => {
    renderFor(without("code"));
    expect(disabled(body())).toBe(false);
    openTab("Advanced");
    expect(disabled(anchor())).toBe(true);
    expect(screen.getByText(ROLE_RIGHT_WORDS.code)).toBeTruthy();
    expect(disabled(hideOnMobile())).toBe(false);
  });
});

describe("the Style tab", () => {
  function paddingPickers(): Element[] {
    const padding = document.querySelector('[data-property="padding"]');
    return [...(padding?.querySelectorAll('[role="combobox"]') ?? [])];
  }

  it("holds spacing for a role that can't pick a named value or set its own", () => {
    renderFor(without("content", "layout"));
    openTab("Style");
    expect(paddingPickers().length).toBeGreaterThan(0);
    for (const picker of paddingPickers()) expect(disabled(picker)).toBe(true);
  });

  it("leaves spacing for a role that can pick the site's named values", () => {
    renderFor(without("layout", "customValues"));
    openTab("Style");
    expect(paddingPickers().length).toBeGreaterThan(0);
    for (const picker of paddingPickers()) expect(disabled(picker)).toBe(false);
  });
});
