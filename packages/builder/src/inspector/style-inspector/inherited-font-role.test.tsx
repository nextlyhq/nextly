// @vitest-environment jsdom

/**
 * A heading's Font field while its font comes from Default text through the
 * site's Body or Headings font: named by the role and the family it is
 * ("Headings font (Bebas Neue)"), never by the stack or the variable's code.
 * Both roles hold the same family in one case, so a name read from the
 * family alone would guess the role.
 *
 * @module inherited-font-role.test
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  defaultSiteTokens,
  registerBlocks,
  STYLE_CATALOG,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { createBlockResolver, pageStyleTrace } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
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

import type { EditorState } from "../../store/editor-state";
import { StyleInspectorPanel } from "./style-inspector-panel";

afterEach(() => {
  cleanup();
  clearBlocks();
});
beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));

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

const LTR = { writingMode: "horizontal-tb", direction: "ltr" } as const;

/** One heading of this level with nothing of its own set. */
function pageOf(level: string): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "a",
        type: "core/heading",
        version: 1,
        props: { text: "A heading", level },
      },
    ],
  } as unknown as BlockDocument;
}

/**
 * The Style tab of a Heading 2 whose Default text row uses the font variable
 * `font`, its Text section open; `heading` is the Headings font's family.
 */
function textSection(font: string, heading = '"Bebas Neue", sans-serif') {
  const level = "h2";
  const PAGE = pageOf(level);
  const tokens = defaultSiteTokens().map(token =>
    token.name === "font.body"
      ? { ...token, values: { light: '"Inter", sans-serif' } }
      : token.name === "font.heading"
        ? { ...token, values: { light: heading } }
        : token
  );
  const cascade = pageStyleTrace({
    document: PAGE,
    styleContext: {
      breakpoints: {
        viewport: [{ id: BASE_BREAKPOINT, label: "Desktop" }],
        container: [],
      },
      siteText: { h2: { fontFamily: { $token: font } } },
    } as never,
    site: undefined,
    blocks: createBlockResolver(coreBlocks as never),
  });
  const editor = {
    document: PAGE,
    selectedId: "a",
    selection: { ids: ["a"], primary: "a" },
    applyAll: vi.fn(() => PAGE),
    select: vi.fn(),
    apply: vi.fn(() => PAGE),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState;
  const panel = (
    <StyleInspectorPanel
      editor={editor}
      tokens={{ tokens }}
      sideOrientation={LTR}
      renderedTag={level}
      cascade={cascade}
    />
  );
  render(panel);
  const text = screen.getByRole("button", { name: /^Text(\s?has changes)?$/ });
  if (text.getAttribute("aria-expanded") !== "true") fireEvent.click(text);
}

/** What the Font field's button says. */
function fontShown(): string {
  const field = document.querySelector('[data-property="fontFamily"]');
  const button = field?.querySelector<HTMLElement>(
    'button[aria-label^="Font, "]'
  );
  return button?.getAttribute("aria-label") ?? "";
}

describe("a heading's Font while Default text sets it", () => {
  it("names the Headings font with its family", () => {
    textSection("font.heading");
    expect(fontShown()).toBe("Font, Headings font (Bebas Neue)");
  });

  it("names the Body font with its family", () => {
    textSection("font.body");
    expect(fontShown()).toBe("Font, Body font (Inter)");
  });

  it("names the role the row uses where both are the same family", () => {
    textSection("font.heading", '"Inter", sans-serif');
    expect(fontShown()).toBe("Font, Headings font (Inter)");
  });
});
