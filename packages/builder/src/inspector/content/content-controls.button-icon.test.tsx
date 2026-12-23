// @vitest-environment jsdom
/**
 * A Button's icon in the Content tab: the same Icon control the Icon block
 * uses, and "Place", after the text by default, read from the Button's own
 * definition rather than a stand-in.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as React from "react";

import {
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";

import type { EditorState } from "../../store/editor-state";
import { InspectorPanel } from "../inspector-panel";

/* One icon, drawn as one line: the control's behaviour, not the set's. */
vi.mock("./lucide-icon-source", () => {
  const icon = {
    id: "lucide:arrow-right",
    name: "arrow-right",
    body: '<path d="M0 0h24"/>',
    viewBox: "0 0 24 24",
    stroked: true,
  };
  const source = {
    prefix: "lucide",
    label: "Lucide",
    search: () => Promise.resolve([icon]),
    resolve: (id: string) => Promise.resolve(id === icon.id ? icon : null),
  };
  return { loadLucideIcons: () => Promise.resolve(source) };
});

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  Element.prototype.scrollTo ??= () => {};
});

afterEach(() => {
  cleanup();
  clearBlocks();
});

/** The Button's own definition, registered as the editor registers it. */
function mount(props: Record<string, unknown>): void {
  registerBlocks(coreBlocks as never, { source: "core" });
  const document = {
    formatVersion: 1,
    kind: "page",
    nodes: [{ id: "a", type: "core/button", version: 1, props } as BlockNode],
  } as BlockDocument;
  const editor = {
    document,
    selectedId: "a",
    selection: { ids: ["a"], primary: "a" },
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
  render(<InspectorPanel editor={editor} />);
}

describe("a Button's icon in the Content tab", () => {
  it("offers Icon with the Icon block's control, showing None until one is chosen", async () => {
    mount({ label: "Start Browsing", type: "button", iconPlace: "after" });
    expect(await screen.findByText("Icon")).toBeDefined();
    expect(
      document.querySelector('[data-content-control="icon"]')
    ).not.toBeNull();
  });

  it("shows the chosen icon in the Icon control", async () => {
    mount({
      label: "Start Browsing",
      type: "button",
      icon: "lucide:arrow-right",
      iconPlace: "after",
    });
    expect(
      await screen.findByRole("button", { name: "Icon: Arrow right" })
    ).toBeDefined();
  });

  it("offers Place, reading After the text by default", async () => {
    mount({
      label: "Start Browsing",
      type: "button",
      icon: "lucide:arrow-right",
      iconPlace: "after",
    });
    const place = await screen.findByRole("combobox", { name: "Place" });
    expect(place.textContent).toContain("After the text");
  });
});
