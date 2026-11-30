// @vitest-environment jsdom
/**
 * The "Use light text" hint on the canvas: shown for a text block added,
 * pasted or moved onto a dark container; never changing a color before the
 * press; one edit when pressed, a toast naming the container, and an Undo that
 * takes back that edit alone. While it shows for the selected block, the block
 * card's warning is told which block.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
  type BlockNode,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LIGHT_TEXT_WORDS } from "../editor-words";
import type { EditorState } from "../editor-state";
import { CANVAS_ROOT_CLASS } from "../shell-state";

import { HoveredBlockProvider, useLightTextWarning } from "./hovered-block";
import { LightTextHint } from "./light-text-hint";

const toastSuccess = vi.hoisted(() => vi.fn());
vi.mock("@nextlyhq/ui", async original => ({
  ...(await original<typeof import("@nextlyhq/ui")>()),
  toast: { success: toastSuccess, dismiss: vi.fn() },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  toastSuccess.mockReset();
});

beforeEach(() => {
  // jsdom lays nothing out: every element is drawn at a 640 by 40 box.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 640, 40)
  );
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(() => {
    const boxes = [new DOMRect(0, 0, 640, 40)];
    return Object.assign(boxes, {
      item: (i: number) => boxes[i] ?? null,
    }) as unknown as DOMRectList;
  });
});

const SITE: SiteTokenSet = {
  tokens: [
    { name: "color.text", kind: "color", values: { light: "#111827" } },
    { name: "color.background", kind: "color", values: { light: "#ffffff" } },
  ],
} as SiteTokenSet;

const page = (...nodes: BlockNode[]): BlockDocument => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes,
});

const text = (id: string, words = ""): BlockNode => ({
  id,
  type: "core/text",
  version: 1,
  props: { text: words },
});

const section = (
  id: string,
  background: string,
  children: BlockNode[]
): BlockNode => ({
  id,
  type: "core/section",
  version: 1,
  props: {},
  styles: { base: { base: { backgroundColor: background } } },
  slots: { children },
});

/** The block card's side: which block the warning is for. */
function Warned(): React.JSX.Element {
  return <output data-testid="warned">{useLightTextWarning() ?? ""}</output>;
}

/** An editor at one document, one step deeper each time it moves on. */
function editorAt(
  document: BlockDocument,
  depth: number,
  selected: string | null,
  overrides: Partial<EditorState> = {}
): EditorState {
  return {
    document,
    selectedId: selected,
    selection: {
      ids: selected === null ? [] : [selected],
      primary: selected,
    },
    undoDepth: depth,
    canRedo: false,
    apply: vi.fn(() => document),
    undo: vi.fn(() => true),
    select: vi.fn(),
    lockRefusalFor: () => undefined,
    composed: () => undefined,
    ...overrides,
  } as unknown as EditorState;
}

const SITE_INPUT = { tokens: SITE };

/** The canvas, its blocks drawn as the boxes the hint is placed by. */
function Canvas({ editor }: { editor: EditorState }): React.JSX.Element {
  return (
    <HoveredBlockProvider>
      <div className={CANVAS_ROOT_CLASS}>
        <div
          dangerouslySetInnerHTML={{
            __html:
              '<div data-nx-node="hero"><div data-nx-node="t"></div></div><div data-nx-node="light"><div data-nx-node="m"></div></div>',
          }}
        />
        <LightTextHint editor={editor} site={SITE_INPUT} />
      </div>
      <Warned />
    </HoveredBlockProvider>
  );
}

/** Mount at `before`, then move on to `after` as one fresh edit. */
function landOn(
  before: BlockDocument,
  after: BlockDocument,
  selected: string | null,
  overrides: Partial<EditorState> = {}
) {
  const view = render(<Canvas editor={editorAt(before, 0, null)} />);
  const editor = editorAt(after, 1, selected, overrides);
  view.rerender(<Canvas editor={editor} />);
  return { view, editor };
}

const hint = () => screen.queryByText(LIGHT_TEXT_WORDS.hint);

describe("the Use light text hint", () => {
  it("shows for a text block added to a dark section, and marks it in the block card", () => {
    landOn(
      page(section("hero", "#111827", [])),
      page(section("hero", "#111827", [text("t")])),
      "t"
    );
    expect(hint()).not.toBeNull();
    expect(
      screen.getByRole("button", { name: LIGHT_TEXT_WORDS.action })
    ).toBeDefined();
    expect(screen.getByTestId("warned").textContent).toBe("t");
  });

  it("shows for a text block pasted into a dark section", () => {
    // A paste lands a new block with words, as one edit.
    landOn(
      page(section("hero", "#111827", [])),
      page(section("hero", "#111827", [text("t", "Copied words")])),
      "t"
    );
    expect(hint()).not.toBeNull();
  });

  it("shows for a text block moved into a dark section", () => {
    const moved = text("t", "Moved words");
    landOn(
      page(
        section("hero", "#111827", []),
        section("light", "#ffffff", [moved])
      ),
      page(
        section("hero", "#111827", [moved]),
        section("light", "#ffffff", [])
      ),
      "t"
    );
    expect(hint()).not.toBeNull();
  });

  it("shows nothing where the new text reads, or for an undo", () => {
    landOn(
      page(section("light", "#ffffff", [])),
      page(section("light", "#ffffff", [text("m")])),
      "m"
    );
    expect(hint()).toBeNull();

    cleanup();
    // The same landing reached by undo: no fresh edit, no hint.
    const view = render(
      <Canvas
        editor={editorAt(page(section("hero", "#111827", [])), 2, null)}
      />
    );
    view.rerender(
      <Canvas
        editor={editorAt(
          page(section("hero", "#111827", [text("t")])),
          1,
          "t",
          {
            canRedo: true,
          }
        )}
      />
    );
    expect(hint()).toBeNull();
  });

  it("changes no color until it is pressed, then sets the section's text as one edit", () => {
    const { editor } = landOn(
      page(section("hero", "#111827", [])),
      page(section("hero", "#111827", [text("t")])),
      "t"
    );
    expect(editor.apply).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: LIGHT_TEXT_WORDS.action })
    );
    expect(editor.apply).toHaveBeenCalledTimes(1);
    expect(editor.apply).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "update",
        id: "hero",
        patch: {
          styles: {
            base: {
              base: {
                backgroundColor: "#111827",
                color: { $token: "color.background" },
              },
            },
          },
        },
      })
    );
  });

  it("says so in a toast naming the section, whose Undo takes back that edit", () => {
    const after = page(section("hero", "#111827", [text("t")]));
    const { editor } = landOn(page(section("hero", "#111827", [])), after, "t");
    fireEvent.click(
      screen.getByRole("button", { name: LIGHT_TEXT_WORDS.action })
    );
    expect(toastSuccess).toHaveBeenCalledTimes(1);
    const [words, options] = toastSuccess.mock.calls[0] as [
      string,
      { action: { label: string; onClick: () => void } },
    ];
    expect(words).toMatch(/^Text in .+ is now light$/);
    expect(options.action.label).toBe("Undo");
    // The edit is the newest step: Undo takes it back as the editor's undo.
    options.action.onClick();
    expect(editor.undo).toHaveBeenCalledTimes(1);
  });

  it("takes back the color alone, keeping later edits, once the page has moved on", () => {
    const after = page(section("hero", "#111827", [text("t")]));
    const { view, editor } = landOn(
      page(section("hero", "#111827", [])),
      after,
      "t"
    );
    fireEvent.click(
      screen.getByRole("button", { name: LIGHT_TEXT_WORDS.action })
    );
    const [, options] = toastSuccess.mock.calls[0] as [
      string,
      { action: { onClick: () => void } },
    ];
    // A Heading added after the light text: the section now has the color,
    // and the newest step is the Heading's.
    const lit = section("hero", "#111827", [text("t"), text("h")]);
    const later = page({
      ...lit,
      styles: {
        base: {
          base: {
            backgroundColor: "#111827",
            color: { $token: "color.background" },
          },
        },
      },
    });
    const now = editorAt(later, 3, "h");
    view.rerender(<Canvas editor={now} />);
    options.action.onClick();
    expect(now.undo).not.toHaveBeenCalled();
    expect(editor.undo).not.toHaveBeenCalled();
    expect(now.apply).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "update",
        id: "hero",
        patch: { styles: { base: { base: { backgroundColor: "#111827" } } } },
      })
    );
  });
});
