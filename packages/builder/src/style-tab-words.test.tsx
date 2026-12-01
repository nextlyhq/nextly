// @vitest-environment jsdom

/**
 * The Style tab's words and marks: a ◇ is drawn only as a size field's
 * saved-values button ("◇ 4"), beside a field that saved values fit, and
 * nowhere else, as text or as an icon. The earlier rule was no ◇ at all, with
 * saved values first in each field's own menu; the unit menu now holds units
 * only, so the saved values have this button instead, and a field holding
 * one shows its chip rather than a ◇.
 *
 * Rendered with every kind of field that offers variables, empty and holding
 * one, so a stray ◇ any of them drew would show here; and read from the
 * source too, since a field this panel does not reach here could still
 * import the icon.
 *
 * @module style-tab-words.test
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BASE_BREAKPOINT,
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type NodeStyles,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { cleanup, fireEvent, render } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { EditorState } from "./editor-state";
import { StyleInspectorPanel } from "./inspector/style-inspector/style-inspector-panel";

afterEach(() => {
  cleanup();
  clearBlocks();
});

beforeAll(() => {
  // Radix measures; jsdom provides no observer.
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

const TOKENS: SiteTokenSet = {
  tokens: [
    { name: "font-size.display", kind: "dimension", values: { light: "48px" } },
    {
      name: "line-height.display",
      kind: "dimension",
      values: { light: "56px" },
    },
    { name: "space.sm", kind: "dimension", values: { light: "8px" } },
    { name: "radius.pill", kind: "dimension", values: { light: "12px" } },
    { name: "weight.heavy", kind: "number", values: { light: "700" } },
    { name: "color.ink", kind: "color", values: { light: "#111111" } },
    {
      name: "shadow.soft",
      kind: "shadow",
      values: { light: "0 1px 2px rgb(0 0 0 / 0.2)" },
    },
  ],
};

function mount(values: Record<string, unknown>): void {
  registerBlocks(
    [
      {
        name: "acme/box",
        version: 1,
        description: "A box.",
        example: { props: {} },
        editor: { label: "Box" },
        props: { text: { type: "text" } },
        supports: {
          typography: true,
          spacing: true,
          color: { text: true },
          border: { radius: true },
          shadow: true,
          effects: true,
        },
        render: () => null,
      },
    ] as never,
    { source: "style-tab-words-test" }
  );
  const document_ = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "a",
        type: "acme/box",
        version: 1,
        props: {},
        styles: { base: { [BASE_BREAKPOINT]: values } } as NodeStyles,
      },
    ] as BlockNode[],
  } as BlockDocument;
  const editor = {
    document: document_,
    selectedId: "a",
    selection: { ids: ["a"], primary: "a" },
    applyAll: vi.fn(() => document_),
    apply: vi.fn(() => document_),
    select: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState;
  render(<StyleInspectorPanel editor={editor} tokens={TOKENS} />);
}

/**
 * Every section opened in turn, with what each drew that could be a ◇, so a
 * section closed at first is read too, however many may be open at once.
 */
function diamondsInEverySection(): string[] {
  const found = [...diamondsDrawn()];
  const headers = document.querySelectorAll<HTMLElement>(
    '[data-section] [data-slot="accordion-trigger"]'
  );
  for (const header of headers) {
    if (header.getAttribute("aria-expanded") !== "true")
      fireEvent.click(header);
    found.push(...diamondsDrawn());
  }
  return found;
}

/**
 * What the tab draws that could be a ◇ outside a saved-values button: its
 * text with those buttons left out, its icons, its titles, its names.
 */
function diamondsDrawn(): string[] {
  const found: string[] = [];
  const text = document.body.cloneNode(true) as HTMLElement;
  for (const button of text.querySelectorAll(".nx-saved-values")) {
    button.remove();
  }
  if (text.textContent?.includes("◇") === true) found.push("text");
  for (const icon of document.querySelectorAll(".lucide-diamond")) {
    found.push(icon.outerHTML);
  }
  for (const titled of document.querySelectorAll("[title]")) {
    if (titled.getAttribute("title")?.includes("◇") === true) {
      found.push(titled.outerHTML);
    }
  }
  for (const named of document.querySelectorAll("[aria-label]")) {
    if (named.getAttribute("aria-label")?.includes("◇") === true) {
      found.push(named.outerHTML);
    }
  }
  return found;
}

/** The saved-values button a field draws, if it draws one. */
function savedValuesOf(property: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `[data-property="${property}"] .nx-saved-values`
  );
}

describe("the Style tab draws a ◇ only as a field's saved-values button", () => {
  it("on fields that offer saved values and hold none", () => {
    mount({});
    expect(diamondsInEverySection()).toEqual([]);
    // The fields saved values fit draw the button, its ◇ and their count.
    expect(savedValuesOf("fontSize")?.textContent).toMatch(/^◇ \d+$/);
    expect(savedValuesOf("lineHeight")?.getAttribute("aria-label")).toMatch(
      /^Saved line heights \(\d+\)$/
    );
    // A field none fit draws none: no saved value is made for letter spacing.
    expect(
      document.querySelector('[data-property="letterSpacing"]')
    ).not.toBeNull();
    expect(savedValuesOf("letterSpacing")).toBeNull();
    // The unit menu stays a unit menu.
    expect(
      document.querySelector('[aria-label="Unit for Font size"]')
    ).not.toBeNull();
    expect(document.querySelector('[title="Use a variable"]')).toBeNull();
  });

  it("on fields holding a variable", () => {
    mount({
      fontSize: { $token: "font-size.display" },
      lineHeight: { $token: "line-height.display" },
      borderRadius: { $token: "radius.pill" },
      fontWeight: { $token: "weight.heavy" },
      color: { $token: "color.ink" },
      boxShadow: { $token: "shadow.soft" },
    });
    expect(diamondsInEverySection()).toEqual([]);
    // Each held variable is a chip naming it, so the fields were drawn, and
    // a field holding one shows its chip, not the button.
    expect(
      document.querySelectorAll(".nx-variable-chip").length
    ).toBeGreaterThanOrEqual(3);
    expect(savedValuesOf("fontSize")).toBeNull();
    expect(savedValuesOf("lineHeight")).toBeNull();
  });

  it("in its source: no field imports the ◇ icon", () => {
    const root = dirname(fileURLToPath(import.meta.url));
    const importers = (readdirSync(root, { recursive: true }) as string[])
      .filter(file => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .filter(file =>
        /import\s*\{[^}]*\bDiamond\b[^}]*\}\s*from\s*"lucide-react"/.test(
          readFileSync(join(root, file), "utf8")
        )
      );
    expect(importers).toEqual([]);
  });
});
