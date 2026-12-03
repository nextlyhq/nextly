// @vitest-environment jsdom
/**
 * The "Use light text" hint on the canvas: shown for a text block added,
 * pasted or moved onto a dark container; never changing a color before the
 * press; one edit when pressed, a toast naming the container, and an Undo that
 * takes back that edit alone. While it shows for the selected block, the block
 * card's warning is told which block.
 */
import {
  applyOps,
  DOCUMENT_FORMAT_VERSION,
  type BuilderOp,
  type BlockDocument,
  type BlockNode,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LIGHT_TEXT_WORDS } from "../glossary/editor-words";
import type { Rect } from "../geometry";
import type { EditorState } from "../store/editor-state";
import { CANVAS_ROOT_CLASS } from "../shell-state";

import { CHROME_ATTRIBUTE } from "./canvas-chrome";
import { HoveredBlockProvider, useLightTextWarning } from "./hovered-block";
import { LightTextHint } from "./light-text-hint";

const toastSuccess = vi.hoisted(() => vi.fn());
// Counts how often the hint asks for a fix, passing each ask through.
const fixAsks = vi.hoisted(() => ({ count: 0 }));
vi.mock("./light-text-fix", async original => {
  const real = await original<typeof import("./light-text-fix")>();
  return {
    ...real,
    lightTextFix: (...args: Parameters<typeof real.lightTextFix>) => {
      fixAsks.count += 1;
      return real.lightTextFix(...args);
    },
  };
});
// The on-screen band, set by a test to stand for a scrolled canvas; `null`
// reads the real one. jsdom scrolls nothing, so a band is the only way to
// place the block near the foot of what is shown.
const band = vi.hoisted(() => ({ rect: null as Rect | null }));
vi.mock("./geometry-dom", async original => {
  const real = await original<typeof import("./geometry-dom")>();
  return {
    ...real,
    onScreenOf: (...args: Parameters<typeof real.onScreenOf>) =>
      band.rect ?? real.onScreenOf(...args),
  };
});
// Who listens for the on-screen band moving, so a test can move it.
const bandListeners = vi.hoisted(() => new Set<() => void>());
vi.mock("./canvas-geometry-watch", async original => {
  const real = await original<typeof import("./canvas-geometry-watch")>();
  return {
    ...real,
    watchScreenBand: (...args: Parameters<typeof real.watchScreenBand>) => {
      const moved = args[2];
      bandListeners.add(moved);
      const stop = real.watchScreenBand(...args);
      return () => {
        bandListeners.delete(moved);
        stop();
      };
    },
  };
});
vi.mock("@nextlyhq/ui", async original => ({
  ...(await original<typeof import("@nextlyhq/ui")>()),
  toast: { success: toastSuccess, dismiss: vi.fn() },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  toastSuccess.mockReset();
  band.rect = null;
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
    // Applies the edit, as the editor does, so what a press leaves is real.
    apply: vi.fn((op: BuilderOp) => applyOps(document, [op]).document),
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

/** The hint's box, as it is placed over the canvas. */
const hintStyle = (): CSSStyleDeclaration => {
  const box = document.querySelector<HTMLElement>("[data-light-text-hint]");
  if (box === null) throw new Error("no hint is shown");
  return box.style;
};

/** Move the on-screen band, as a scroll or a resize around the canvas does. */
function moveBand(rect: Rect): void {
  band.rect = rect;
  act(() => {
    for (const moved of bandListeners) moved();
  });
}

/** Land a text block in a dark section, and say where the hint's top sits. */
function landBelow(): number {
  landOn(
    page(section("hero", "#111827", [])),
    page(section("hero", "#111827", [text("t")])),
    "t"
  );
  expect(hintStyle().transform).toBe("");
  return Number.parseFloat(hintStyle().top);
}

/** A band ending where the hint would start: no room below, plenty above. */
const endingAt = (bottom: number): Rect => ({
  x: 0,
  y: bottom - 1000,
  width: 640,
  height: 1000,
});

describe("the Use light text hint", () => {
  /*
   * The layer the hint is placed in covers the whole canvas and is always
   * drawn. The chrome marker claims presses back with an unlayered rule
   * (`canvas.css`) that outranks a layered utility such as
   * `pointer-events-none`, so on the layer it would take every click meant
   * for the page beneath. Only the hint box itself claims its presses.
   */
  it("leaves every press on the page to the page, claiming only its own box's", () => {
    const { view } = landOn(
      page(section("hero", "#111827", [])),
      page(section("hero", "#111827", [text("t")])),
      "t"
    );
    const box = view.container.querySelector("[data-light-text-hint]");
    const layer = box?.parentElement;
    expect(box?.hasAttribute(CHROME_ATTRIBUTE)).toBe(true);
    expect(layer?.hasAttribute(CHROME_ATTRIBUTE)).toBe(false);
    // Nothing else of the hint's claims presses, with the hint shown or not.
    expect(
      view.container.querySelectorAll(`[${CHROME_ATTRIBUTE}]`)
    ).toHaveLength(1);
  });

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
    const { view, editor } = landOn(
      page(section("hero", "#111827", [])),
      after,
      "t"
    );
    fireEvent.click(
      screen.getByRole("button", { name: LIGHT_TEXT_WORDS.action })
    );
    expect(toastSuccess).toHaveBeenCalledTimes(1);
    const [words, options] = toastSuccess.mock.calls[0] as [
      string,
      { action: { label: string; onClick: () => void } },
    ];
    // The container's name, as Layers calls it, never the text block's.
    expect(words).toBe("Text in Section is now light");
    expect(options.action.label).toBe("Undo");
    // Undo takes the color back as its own step, never by undoing the
    // newest step: the section's color is cleared again.
    const lit = vi.mocked(editor.apply).mock.results[0]?.value as BlockDocument;
    const now = editorAt(lit, 2, "t");
    view.rerender(<Canvas editor={now} />);
    options.action.onClick();
    expect(now.undo).not.toHaveBeenCalled();
    expect(now.apply).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "hero",
        patch: { styles: { base: { base: { backgroundColor: "#111827" } } } },
      })
    );
  });

  it("never undoes a newer step, such as a site style changed since", () => {
    // A site style change is a newer step in the editor's history that leaves
    // the page as it was: undoing the newest step would take that back.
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
    const lit = vi.mocked(editor.apply).mock.results[0]?.value as BlockDocument;
    const now = editorAt(lit, 3, "t");
    view.rerender(<Canvas editor={now} />);
    options.action.onClick();
    expect(now.undo).not.toHaveBeenCalled();
    expect(now.apply).toHaveBeenCalledTimes(1);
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

  it("offers the hint again on a redo that brings dark text back", () => {
    const empty = page(section("hero", "#111827", []));
    const added = page(section("hero", "#111827", [text("t")]));
    // Added, undone, then redone: the redone page is a new object with the
    // same content as the one the undo left.
    const view = render(<Canvas editor={editorAt(added, 1, null)} />);
    view.rerender(<Canvas editor={editorAt(empty, 0, null)} />);
    const redone = page(section("hero", "#111827", [text("t")]));
    view.rerender(<Canvas editor={editorAt(redone, 1, "t")} />);
    // The dark text is back on the dark section, as hard to read as before.
    expect(hint()).not.toBeNull();
  });

  it("goes once the author selects a block elsewhere", () => {
    const other = section("light", "#ffffff", []);
    const after = page(section("hero", "#111827", [text("t")]), other);
    const { view } = landOn(
      page(section("hero", "#111827", []), other),
      after,
      "t"
    );
    expect(hint()).not.toBeNull();
    view.rerender(<Canvas editor={editorAt(after, 1, "light")} />);
    expect(hint()).toBeNull();
    expect(screen.getByTestId("warned").textContent).toBe("");
  });

  it("brings the hint back on its block when the toast's Undo takes the color back", () => {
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
    // Another block selected since; the light text is still the newest step.
    const lit = vi.mocked(editor.apply).mock.results[0]?.value as BlockDocument;
    const elsewhere = editorAt(lit, 2, "hero");
    view.rerender(<Canvas editor={elsewhere} />);
    options.action.onClick();
    expect(elsewhere.apply).toHaveBeenCalledTimes(1);
    expect(elsewhere.undo).not.toHaveBeenCalled();
    expect(elsewhere.select).toHaveBeenCalledWith("t");
    view.rerender(<Canvas editor={editorAt(after, 2, "t")} />);
    expect(hint()).not.toBeNull();
    expect(editor.apply).toHaveBeenCalledTimes(1);
  });

  it("puts back a color the section had before, where later edits followed", () => {
    const dim = (children: BlockNode[]): BlockNode => ({
      ...section("hero", "#111827", children),
      styles: {
        base: { base: { backgroundColor: "#111827", color: "#1f2937" } },
      },
    });
    const { view } = landOn(page(dim([])), page(dim([text("t")])), "t");
    fireEvent.click(
      screen.getByRole("button", { name: LIGHT_TEXT_WORDS.action })
    );
    const [, options] = toastSuccess.mock.calls[0] as [
      string,
      { action: { onClick: () => void } },
    ];
    const later = page({
      ...dim([text("t"), text("h")]),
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
    expect(now.apply).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "hero",
        patch: {
          styles: {
            base: { base: { backgroundColor: "#111827", color: "#1f2937" } },
          },
        },
      })
    );
  });

  it("lands nothing when the editor switches to another document", () => {
    // A header's document, then back to a page that was deeper in history:
    // no block is shared, so nothing landed, whatever the depths say.
    const header = page(section("band", "#ffffff", [text("logo", "Logo")]));
    const view = render(<Canvas editor={editorAt(header, 0, null)} />);
    view.rerender(
      <Canvas
        editor={editorAt(page(section("hero", "#111827", [text("t")])), 4, "t")}
      />
    );
    expect(hint()).toBeNull();
  });

  it("leaves a color the author chose since when the toast's Undo is pressed", () => {
    const { view } = landOn(
      page(section("hero", "#111827", [])),
      page(section("hero", "#111827", [text("t")])),
      "t"
    );
    fireEvent.click(
      screen.getByRole("button", { name: LIGHT_TEXT_WORDS.action })
    );
    const [, options] = toastSuccess.mock.calls[0] as [
      string,
      { action: { onClick: () => void } },
    ];
    // The author has since set the section's text to a color of their own.
    const chosen = page({
      ...section("hero", "#111827", [text("t")]),
      styles: {
        base: { base: { backgroundColor: "#111827", color: "#fde68a" } },
      },
    });
    const now = editorAt(chosen, 3, "t");
    view.rerender(<Canvas editor={now} />);
    options.action.onClick();
    expect(now.apply).not.toHaveBeenCalled();
    expect(now.undo).not.toHaveBeenCalled();
  });

  it("keeps the hint for text pasted inside a container, with the container selected", () => {
    // A pasted section is selected whole; its dark text is still offered.
    const pasted = section("band", "#111827", [text("t", "Words")]);
    landOn(
      page(section("hero", "#ffffff", [])),
      page(section("hero", "#ffffff", []), pasted),
      "band"
    );
    expect(hint()).not.toBeNull();
  });

  it("offers each pasted text in turn, though they sit under different containers", () => {
    // One paste: text in an inner dark section, and text straight in the
    // dark section around it. Fixing the inner one lands nothing new, and
    // the outer one is offered next.
    const pasted = page(
      section("hero", "#111827", [
        section("light", "#1f2937", [text("m", "Inner")]),
        text("t", "Outer"),
      ])
    );
    const { view, editor } = landOn(page(), pasted, "hero");
    const shown = () =>
      document
        .querySelector("[data-light-text-hint]")
        ?.getAttribute("data-light-text-hint");
    expect(shown()).toBe("m");
    fireEvent.click(
      screen.getByRole("button", { name: LIGHT_TEXT_WORDS.action })
    );
    const fixed = vi.mocked(editor.apply).mock.results[0]
      ?.value as BlockDocument;
    view.rerender(<Canvas editor={editorAt(fixed, 2, "hero")} />);
    expect(shown()).toBe("t");
  });

  it("keeps the other pasted texts when the first fix's toast Undo is pressed", () => {
    const pasted = page(
      section("hero", "#111827", [
        section("light", "#1f2937", [text("m", "Inner")]),
        text("t", "Outer"),
      ])
    );
    const { view, editor } = landOn(page(), pasted, "hero");
    const shown = () =>
      document
        .querySelector("[data-light-text-hint]")
        ?.getAttribute("data-light-text-hint");
    fireEvent.click(
      screen.getByRole("button", { name: LIGHT_TEXT_WORDS.action })
    );
    const [, options] = toastSuccess.mock.calls[0] as [
      string,
      { action: { onClick: () => void } },
    ];
    const lit = vi.mocked(editor.apply).mock.results[0]?.value as BlockDocument;
    const now = editorAt(lit, 2, "hero");
    view.rerender(<Canvas editor={now} />);
    // Undo the first fix from its toast: the inner text is offered again.
    options.action.onClick();
    const undone = vi.mocked(now.apply).mock.results[0]?.value as BlockDocument;
    const back = editorAt(undone, 3, "m");
    view.rerender(<Canvas editor={back} />);
    expect(shown()).toBe("m");
    // Fixed again, the outer text still comes next.
    fireEvent.click(
      screen.getByRole("button", { name: LIGHT_TEXT_WORDS.action })
    );
    const again = vi.mocked(back.apply).mock.results[0]?.value as BlockDocument;
    view.rerender(<Canvas editor={editorAt(again, 4, "hero")} />);
    expect(shown()).toBe("t");
  });

  it("asks for a fix lazily, not once per text in a large paste", () => {
    const many = Array.from({ length: 30 }, (_, at) => text(`p${at}`, "Words"));
    fixAsks.count = 0;
    landOn(
      page(),
      page(section("hero", "#111827", [text("t", "First"), ...many])),
      "hero"
    );
    expect(hint()).not.toBeNull();
    // The first text can be helped, so a handful of asks, not one per text.
    expect(fixAsks.count).toBeLessThan(10);
  });

  it("clears a showing hint when the editor switches to another document", () => {
    const after = page(section("hero", "#111827", [text("t")]));
    const { view } = landOn(page(section("hero", "#111827", [])), after, "t");
    expect(hint()).not.toBeNull();
    // To a header and back: the old page's hint doesn't come back with it.
    const header = page(section("bar", "#ffffff", [text("logo", "Logo")]));
    view.rerender(<Canvas editor={editorAt(header, 0, null)} />);
    view.rerender(<Canvas editor={editorAt(after, 1, "t")} />);
    expect(hint()).toBeNull();
  });
});

describe("where the Use light text hint is placed", () => {
  it("is drawn above the block at once where the shown canvas already ends under it", () => {
    const below = landBelow();
    cleanup();
    // The same block landing on a page already scrolled to its foot: placed
    // from the shown band when it first appears, before anything moves.
    band.rect = endingAt(below);
    landOn(
      page(section("hero", "#111827", [])),
      page(section("hero", "#111827", [text("t")])),
      "t"
    );
    expect(hintStyle().transform).toBe("translateY(-100%)");
  });

  it("goes above the block where the canvas shown ends just under it", () => {
    const below = landBelow();
    // The page scrolled so the block sits at the foot of the shown band: the
    // hint below would be off screen, so it is drawn above the block.
    moveBand(endingAt(below));
    expect(hintStyle().transform).toBe("translateY(-100%)");
    expect(Number.parseFloat(hintStyle().top)).toBeLessThan(below);
  });

  it("follows the band as it moves, though the page does not", () => {
    const below = landBelow();
    moveBand(endingAt(below));
    expect(hintStyle().transform).toBe("translateY(-100%)");
    // Scrolled back: room below again, and the hint returns there.
    moveBand(endingAt(below + 1000));
    expect(hintStyle().transform).toBe("");
    expect(Number.parseFloat(hintStyle().top)).toBe(below);
  });

  it("stays below the block while none of the canvas is on screen", () => {
    const below = landBelow();
    moveBand(endingAt(below));
    expect(hintStyle().transform).toBe("translateY(-100%)");
    moveBand({ x: 0, y: below, width: 640, height: 0 });
    expect(hintStyle().transform).toBe("");
    expect(Number.parseFloat(hintStyle().top)).toBe(below);
  });
});
