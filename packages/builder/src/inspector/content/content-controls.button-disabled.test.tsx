// @vitest-environment jsdom
/**
 * A Button's "Disabled" switch in the Content tab: off by default, explained
 * as "Visitors can't press it.", and offered only while the Button has no
 * link, as its button type is. Read from the Button's own definition.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

/** A Button holding `props`, selected, and the editor's writes, watched. */
function mount(props: Record<string, unknown>): EditorState {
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
  return editor;
}

describe("a Button's Disabled switch", () => {
  it("is offered off, with its hint, while the Button has no link", async () => {
    mount({ label: "Send", type: "button" });
    const toggle = await screen.findByRole("switch", { name: "Disabled" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    // The hint is the switch's description, not loose words nearby.
    const described = toggle.getAttribute("aria-describedby");
    expect(described).not.toBeNull();
    expect(document.getElementById(described as string)?.textContent).toBe(
      "Visitors can't press it."
    );
  });

  it("writes the Button disabled when switched on", async () => {
    const editor = mount({ label: "Send", type: "button" });
    fireEvent.click(await screen.findByRole("switch", { name: "Disabled" }));
    expect(JSON.stringify(vi.mocked(editor.apply).mock.calls)).toContain(
      '"disabled"'
    );
  });

  it("isn't offered once the Button has a link", async () => {
    mount({ label: "Pricing", href: "/pricing" });
    // The Label control is drawn, so the panel is up and the switch's
    // absence is the rule, not an empty panel.
    expect(await screen.findByText("Label")).toBeDefined();
    expect(screen.queryByRole("switch", { name: "Disabled" })).toBeNull();
  });
});
