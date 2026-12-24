// @vitest-environment jsdom
/**
 * "Word style" in the text toolbar: the site's word styles offered as None
 * and each style by name with what it does, a choice marking the selected
 * words only, None taking it off, and nowhere in the toolbar to type a size
 * for a few words.
 */
import type { BlockDocument, SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CANVAS_ROOT_CLASS } from "./canvas";
import { CanvasInputsHost, usePublishCanvasInputs } from "./canvas-inputs";
import {
  FORMAT_BAR_WORDS,
  TextControls,
  useFormatBarState,
  useTextActions,
} from "./format-bar";
import {
  formatBar,
  RICH_TEXT_FORMAT_ACTIONS,
  TEXT_FORMAT_ACTIONS,
  type FormatSelection,
  type FormatTarget,
} from "./format-bar-state";
import {
  WordStyleChoices,
  wordStyleChoicesOf,
  wordStylePreviewCss,
} from "./format-word-style";

afterEach(() => {
  const open = formatBar.get().target;
  if (open !== null) formatBar.close(open.element);
  cleanup();
  document.body.innerHTML = "";
});

const SITE: SiteTokenSet = {
  tokens: [
    {
      name: "color.brand",
      label: "Brand",
      kind: "color",
      values: { light: "#0f8f86", dark: "#4fd1c5" },
    },
  ],
  wordStyles: [
    {
      id: "accent",
      name: "Accent",
      size: 112,
      color: { $token: "color.brand" },
    },
    { id: "small-print", name: "Small print", size: 78, color: "#666666" },
    { id: "big-number", name: "Big number", size: 190, weight: 800 },
  ],
};

const PAGE = {
  formatVersion: 1,
  kind: "page",
  nodes: [],
} as unknown as BlockDocument;

/** The canvas, handing the site's sheet to the toolbar as the editor does. */
function Canvas({ tokens }: { tokens: SiteTokenSet }): React.JSX.Element {
  const root = React.useRef<HTMLDivElement>(null);
  const sheet = React.useMemo(
    () => ({ tokens, breakpoints: { viewport: [], container: [] } }),
    [tokens]
  );
  usePublishCanvasInputs(root, PAGE, sheet as never, undefined);
  return <div ref={root} className={CANVAS_ROOT_CLASS} />;
}

/** The text half of the toolbar, as the block toolbar draws it. */
function TextBar(): React.JSX.Element | null {
  const state = useFormatBarState();
  const text = useTextActions(state.target);
  if (state.target === null) return null;
  return (
    <div role="toolbar" aria-label={FORMAT_BAR_WORDS.bar}>
      <TextControls
        state={state}
        target={state.target}
        text={text}
        stopAt={index => ({
          tabbable: index === 0,
          onFocusHere: () => undefined,
        })}
      />
    </div>
  );
}

function serve(
  selection: Partial<FormatSelection>,
  actions = TEXT_FORMAT_ACTIONS,
  tokens: SiteTokenSet = SITE
) {
  const element = document.createElement("p");
  document.body.append(element);
  const session = {
    format: vi.fn(),
    link: vi.fn(),
    focus: vi.fn(),
    clearFormatting: vi.fn(),
    wordStyle: vi.fn(),
    selection: vi.fn(() => undefined),
  };
  render(
    <CanvasInputsHost>
      <Canvas tokens={tokens} />
      <TextBar />
    </CanvasInputsHost>
  );
  const target: FormatTarget = { element, session, actions, finish: vi.fn() };
  act(() => {
    formatBar.open(target);
    formatBar.selected({
      collapsed: false,
      bold: false,
      italic: false,
      link: null,
      ...selection,
    });
  });
  return { session };
}

const buttonNames = (): string[] =>
  [...screen.getByRole("toolbar").querySelectorAll("button")].map(
    button => button.getAttribute("aria-label") ?? button.textContent ?? ""
  );

describe("Word style in the text toolbar", () => {
  it("sits after Link and before Clear formatting, for a Text and a Rich text", () => {
    serve({});
    expect(buttonNames()).toEqual([
      "Bold",
      "Italic",
      "Link",
      "Word style",
      "Clear formatting",
    ]);
    cleanup();
    serve({}, RICH_TEXT_FORMAT_ACTIONS);
    expect(buttonNames().slice(0, 5)).toEqual([
      "Bold",
      "Italic",
      "Link",
      "Word style",
      "Clear formatting",
    ]);
  });

  it("lists None and the site's word styles, each with what it does", () => {
    serve({ wordStyles: [null] });
    fireEvent.click(screen.getByRole("button", { name: "Word style" }));
    const choices = screen.getAllByRole("menuitemradio");
    expect(choices.map(choice => choice.textContent)).toEqual([
      "Noneas the text around it",
      "Accenta bit bigger, Brand color",
      "Small printsmaller, own color",
      "Big numbermuch bigger, bold",
    ]);
    expect(choices.map(choice => choice.getAttribute("aria-checked"))).toEqual([
      "true",
      "false",
      "false",
      "false",
    ]);
  });

  it("marks the selected words with the chosen style, and closes", () => {
    const { session } = serve({ wordStyles: [null] });
    fireEvent.click(screen.getByRole("button", { name: "Word style" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Accent/ }));
    expect(session.wordStyle).toHaveBeenCalledWith("accent");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(formatBar.get().styling).toBe(false);
  });

  it("takes the style off with None, and says the words' own style is on", () => {
    const { session } = serve({ wordStyles: ["small-print"] });
    fireEvent.click(screen.getByRole("button", { name: "Word style" }));
    expect(
      screen
        .getByRole("menuitemradio", { name: /^Small print/ })
        .getAttribute("aria-checked")
    ).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^None/ }));
    expect(session.wordStyle).toHaveBeenCalledWith(null);
  });

  it("says no choice is on where the selected words wear different styles", () => {
    serve({ wordStyles: [null, "accent"] });
    fireEvent.click(screen.getByRole("button", { name: "Word style" }));
    expect(
      screen
        .getAllByRole("menuitemradio")
        .map(choice => choice.getAttribute("aria-checked"))
    ).toEqual(["false", "false", "false", "false"]);
  });

  it("opens nothing for a caret alone, and says to select words", () => {
    const { session } = serve({ collapsed: true });
    const button = screen.getByRole("button", { name: "Word style" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("title")).toBe(
      "Select words to give them a word style"
    );
    fireEvent.click(button);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(session.wordStyle).not.toHaveBeenCalled();
  });

  it("goes back to the words on Escape, choosing nothing", () => {
    const { session } = serve({});
    fireEvent.click(screen.getByRole("button", { name: "Word style" }));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(session.wordStyle).not.toHaveBeenCalled();
    expect(session.focus).toHaveBeenCalled();
  });

  it("says where word styles are made, for a site with none yet", () => {
    serve({}, TEXT_FORMAT_ACTIONS, { tokens: [] });
    fireEvent.click(screen.getByRole("button", { name: "Word style" }));
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(1);
    expect(screen.getByRole("note").textContent).toBe(
      "No word styles yet. A designer makes them in Design › Text."
    );
  });

  it("is not drawn where the editor has no word style verb", () => {
    serve({});
    cleanup();
    const element = document.createElement("p");
    document.body.append(element);
    render(<TextBar />);
    act(() => {
      formatBar.open({
        element,
        session: {
          format: vi.fn(),
          link: vi.fn(),
          focus: vi.fn(),
          selection: () => undefined,
        },
        actions: TEXT_FORMAT_ACTIONS,
        finish: vi.fn(),
      });
    });
    expect(buttonNames()).not.toContain("Word style");
  });
});

describe("the word-style choices and the toolbar around them", () => {
  it("keep the left and right arrows, so the toolbar doesn't move its focus under the open list", () => {
    const toolbarKeys = vi.fn();
    render(
      <div role="toolbar" onKeyDown={event => toolbarKeys(event.key)}>
        <WordStyleChoices
          choices={wordStyleChoicesOf(SITE)}
          current={[null]}
          onChoose={() => undefined}
          onClose={() => undefined}
          classPrefix="nx-format-bar"
        />
      </div>
    );
    const none = screen.getByRole("menuitemradio", { name: /^None/ });
    for (const key of ["ArrowLeft", "ArrowRight"]) {
      fireEvent.keyDown(none, { key });
    }
    expect(toolbarKeys).not.toHaveBeenCalled();
    // Up and down still move along the list.
    fireEvent.keyDown(none, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toMatch(/^Accent/);
  });
});

describe("the toolbar offers no typed size for a few words", () => {
  it("has no field, number or size anywhere in it, open or closed", () => {
    serve({}, RICH_TEXT_FORMAT_ACTIONS);
    const bar = screen.getByRole("toolbar");
    const look = (): void => {
      expect(bar.querySelectorAll("input, select, textarea")).toHaveLength(0);
      expect(bar.textContent).not.toMatch(/\b(px|pt|rem|size)\b/i);
    };
    look();
    fireEvent.click(screen.getByRole("button", { name: "Word style" }));
    look();
  });
});

describe("the word styles away from the canvas", () => {
  it("are drawn in a scope by the site sheet's own rules, its colors declared there in each theme", () => {
    const css = wordStylePreviewCss(
      {
        ...SITE,
        wordStyles: [
          ...(SITE.wordStyles ?? []),
          {
            id: "lead",
            name: "Lead",
            size: 120,
            color: "var(--site-color-brand)",
          },
        ],
      },
      ".page"
    );
    // The site's colors, declared on the page alone, the admin's dark theme
    // reading their dark values.
    expect(css).toContain(".page{");
    expect(css).toContain("--site-color-brand:#0f8f86");
    const darkBlock = css
      .split("\n")
      .find(rule => rule.startsWith(".dark .page{"));
    expect(darkBlock).toContain("--site-color-brand:#4fd1c5");
    // The sheet's own rules, scoped: a site color and a var() color alike.
    expect(css).toContain(
      ".page .nx-w-accent{color:var(--site-color-brand);font-size:1.12em}"
    );
    expect(css).toContain(
      ".page .nx-w-lead{color:var(--site-color-brand);font-size:1.2em}"
    );
    expect(css).toContain(
      ".page .nx-w-small-print{color:#666666;font-size:0.78em}"
    );
    // Bold words inside the class's element stay bolder than the style.
    expect(css).toContain(
      ".page .nx-w-big-number :is(strong,b){font-weight:bolder}"
    );
    expect(wordStylePreviewCss({ tokens: [] }, ".page")).toBe("");
  });

  it("are offered as None first, then the site's own order", () => {
    expect(wordStyleChoicesOf(SITE).map(choice => choice.id)).toEqual([
      null,
      "accent",
      "small-print",
      "big-number",
    ]);
  });
});
