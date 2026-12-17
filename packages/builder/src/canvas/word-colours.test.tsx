// @vitest-environment jsdom
/**
 * The colours selected words can be given, as the bar over the canvas offers
 * them: the site's own by name, in the site's order, stored as references to
 * them, with the way back to none. The list takes the focus without ending
 * the edit, and choosing or Escape goes back to the words.
 *
 * The controls are drawn as `format-bar.test` draws them, under the canvas
 * inputs a canvas publishes; what each colour does to a real passage is
 * asserted against the shared editor in the admin.
 */
import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HiddenColours } from "../panels/design/built-in-colours";
import { CANVAS_ROOT_CLASS } from "../shell-state";

import { CanvasInputsHost, usePublishCanvasInputs } from "./canvas-inputs";
import {
  FORMAT_BAR_WORDS,
  TextControls,
  useFormatBarState,
  useTextActions,
} from "./format-bar";
import {
  createFormatBarStore,
  formatBar,
  RICH_TEXT_FORMAT_ACTIONS,
  TEXT_FORMAT_ACTIONS,
  type FormatAction,
  type FormatSelection,
  type FormatTarget,
  type FormatInlineStyles,
} from "./format-bar-state";
import { useWordColourForms } from "./word-colours";

// jsdom lays nothing out, so it has no scrolling into view.
Element.prototype.scrollIntoView ??= () => undefined;

afterEach(() => {
  const open = formatBar.get().target;
  if (open !== null) act(() => formatBar.close(open.element));
  formatBar.setHoldsFocus(false);
  act(() => formatBar.setCustomColours(false));
  cleanup();
  document.body.innerHTML = "";
});

/** Two colours of the site's own, ordered by its authors against the set's order. */
const TOKENS: SiteTokenSet = {
  tokens: [
    {
      id: "color.brand",
      name: "color.brand",
      label: "Brand",
      kind: "color",
      values: { light: "#112233", dark: "#ddeeff" },
    },
    {
      id: "highlight.sun",
      name: "highlight.sun",
      label: "Sun",
      kind: "color",
      values: { light: "#ffee00" },
    },
    {
      id: "space.wide",
      name: "space.wide",
      label: "Wide",
      kind: "dimension",
      values: { light: "64px" },
    },
  ],
  order: ["highlight.sun", "color.brand"],
};

const PAGE = { formatVersion: 1, kind: "page", nodes: [] } as never;

/** What a canvas hands its inputs to, with the site's sheet given. */
function Publisher({ siteStyles }: { siteStyles: unknown }) {
  const root = React.useRef<HTMLDivElement>(null);
  usePublishCanvasInputs(root, PAGE, siteStyles as never, undefined);
  return <div ref={root} className={CANVAS_ROOT_CLASS} />;
}

/** The text controls for the passage served, in a toolbar of their own. */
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

function drawBar({
  siteStyles = { tokens: TOKENS },
  hidden = new Set<string>(),
}: { siteStyles?: unknown; hidden?: ReadonlySet<string> } = {}) {
  return render(
    <HiddenColours.Provider value={hidden}>
      <CanvasInputsHost>
        <Publisher siteStyles={siteStyles} />
        <TextBar />
      </CanvasInputsHost>
    </HiddenColours.Provider>
  );
}

const PLAIN: FormatSelection = {
  collapsed: false,
  bold: false,
  italic: false,
  link: null,
  styles: { color: null, "background-color": null },
};

/**
 * Serve a passage whose editor can set a colour, unless told otherwise: a
 * Text's or a Heading's, unless given a Rich text's actions.
 */
function serve(
  selection: FormatSelection = PLAIN,
  sets = true,
  actions: readonly FormatAction[] = TEXT_FORMAT_ACTIONS
) {
  const element = document.createElement("p");
  element.tabIndex = 0;
  document.body.append(element);
  const setStyle = vi.fn();
  const session = {
    format: vi.fn(),
    link: vi.fn(),
    focus: vi.fn(() => element.focus()),
    selection: vi.fn(() => undefined),
    ...(sets ? { setStyle } : {}),
  };
  const target: FormatTarget = {
    element,
    session,
    actions,
    finish: vi.fn(),
  };
  act(() => {
    formatBar.open(target);
    formatBar.selected(selection);
  });
  return { element, session, setStyle };
}

const buttonNames = (): string[] =>
  [...screen.getByRole("toolbar").querySelectorAll("button")].map(
    button => button.getAttribute("aria-label") ?? button.textContent ?? ""
  );

const press = (name: string): void => {
  fireEvent.click(screen.getByRole("button", { name }));
};

const rowNames = (): string[] =>
  screen.getAllByRole("option").map(row => row.textContent ?? "");

describe("the bar's color buttons", () => {
  it("follow Link where the editor can set a color and the site has some", () => {
    serve();
    drawBar();
    expect(buttonNames()).toEqual([
      "Bold",
      "Italic",
      "Link",
      "Text color",
      "Highlight",
    ]);
  });

  it("are not drawn where the editor cannot set one", () => {
    serve(PLAIN, false);
    drawBar();
    expect(buttonNames()).toEqual(["Bold", "Italic", "Link"]);
  });

  it("are not drawn where the host serves no site styles to define one", () => {
    serve();
    drawBar({ siteStyles: false });
    expect(buttonNames()).toEqual(["Bold", "Italic", "Link"]);
  });

  it("say which the selected words have, words of two colors included", () => {
    serve({
      ...PLAIN,
      styles: { color: "mixed", "background-color": null },
    });
    drawBar();
    const pressed = (name: string) =>
      screen.getByRole("button", { name }).getAttribute("aria-pressed");
    expect(pressed("Text color")).toBe("true");
    expect(pressed("Highlight")).toBe("false");
  });

  it("never take the focus out of the words on a press", () => {
    serve();
    drawBar();
    const down = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    screen.getByRole("button", { name: "Highlight" }).dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
  });
});

describe("a color's choices", () => {
  it("are the way back, then the site's colors by name in the site's order, and nothing else of the site's", () => {
    serve();
    drawBar();
    press("Text color");
    const rows = rowNames();
    expect(rows[0]).toBe("The text's own color");
    // The order the site's authors gave, not the one the set holds.
    expect(rows.slice(1, 3)).toEqual(["Sun", "Brand"]);
    expect(rows).not.toContain("Wide");
  });

  it("store a reference to the site's color, never the color, and go back to the words", () => {
    const { setStyle, session } = serve();
    drawBar();
    press("Text color");
    fireEvent.click(screen.getByRole("option", { name: "Brand" }));
    expect(setStyle.mock.calls).toEqual([["color", "site-color(color.brand)"]]);
    expect(session.focus).toHaveBeenCalledTimes(1);
    expect(formatBar.get().colouring).toBeNull();
    expect(formatBar.holdsFocus()).toBe(false);
    expect(buttonNames()).toContain("Text color");
  });

  it("set what is behind the words from Highlight, and take it off with No highlight", () => {
    const { setStyle } = serve({
      ...PLAIN,
      styles: {
        color: null,
        "background-color": "site-color(highlight.sun)",
      },
    });
    drawBar();
    press("Highlight");
    expect(rowNames()[0]).toBe("No highlight");
    expect(
      screen.getByRole("option", { name: "Sun" }).hasAttribute("data-current")
    ).toBe(true);
    fireEvent.click(screen.getByRole("option", { name: "No highlight" }));
    expect(setStyle.mock.calls).toEqual([["background-color", null]]);
  });

  it("mark no row for words that differ", () => {
    serve({ ...PLAIN, styles: { color: "mixed", "background-color": null } });
    drawBar();
    press("Text color");
    expect(
      screen
        .getAllByRole("option")
        .filter(row => row.hasAttribute("data-current"))
    ).toEqual([]);
  });

  it("leave out a color the site hides, unless the words have it", () => {
    const hidden = new Set(["highlight.sun", "color.brand"]);
    serve({
      ...PLAIN,
      styles: { color: "site-color(color.brand)", "background-color": null },
    });
    drawBar({ hidden });
    press("Text color");
    expect(rowNames()).toContain("Brand");
    expect(rowNames()).not.toContain("Sun");
  });

  it("take the focus only once the bar holds it, so the words' blur does not end the edit", () => {
    const { element } = serve();
    drawBar();
    element.focus();
    const held: boolean[] = [];
    element.addEventListener("blur", () => held.push(formatBar.holdsFocus()));
    press("Text color");
    expect(screen.getByRole("toolbar").contains(document.activeElement)).toBe(
      true
    );
    expect(held).toEqual([true]);
  });

  it("are reached and chosen with the keyboard, and Escape leaves the words as they were", () => {
    const { setStyle, session, element } = serve();
    drawBar();
    press("Text color");
    const first = document.activeElement as HTMLElement;
    fireEvent.keyDown(first, { key: "Escape" });
    expect(setStyle).not.toHaveBeenCalled();
    expect(session.focus).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(element);
    expect(formatBar.get().colouring).toBeNull();

    press("Text color");
    const list = document.activeElement as HTMLElement;
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(setStyle.mock.calls).toEqual([
      ["color", "site-color(highlight.sun)"],
    ]);
  });
});

describe("a color that is not the site's", () => {
  const custom = () => screen.queryByRole("button", { name: "Custom color…" });

  it.each([
    ["a Text or a Heading", TEXT_FORMAT_ACTIONS],
    ["a Rich text", RICH_TEXT_FORMAT_ACTIONS],
  ])(
    "is offered for both colors in %s while the site allows it, and only then",
    (_name, actions) => {
      serve(PLAIN, true, actions);
      drawBar();
      for (const name of ["Text color", "Highlight"]) {
        press(name);
        expect(screen.getByRole("option", { name: "Brand" })).not.toBeNull();
        expect(custom()).toBeNull();
        act(() => formatBar.setCustomColours(true));
        expect(custom()).not.toBeNull();
        act(() => formatBar.setCustomColours(false));
        expect(custom()).toBeNull();
        act(() => formatBar.setColouring(null));
      }
    }
  );

  it("is given to the words once applied, from the color they have", () => {
    act(() => formatBar.setCustomColours(true));
    const { setStyle, session } = serve(
      { ...PLAIN, styles: { color: "#3b82f6", "background-color": null } },
      true,
      RICH_TEXT_FORMAT_ACTIONS
    );
    drawBar();
    press("Text color");
    press("Custom color…");
    const field = screen.getByLabelText<HTMLInputElement>("Hex colour");
    expect(field.value.toLowerCase()).toBe("#3b82f6");
    fireEvent.change(field, { target: { value: "#ff0000" } });
    fireEvent.blur(field);
    // The words are behind the picker: nothing is theirs until it is applied.
    expect(setStyle).not.toHaveBeenCalled();
    press("Apply");
    expect(setStyle).toHaveBeenCalledTimes(1);
    expect(setStyle.mock.calls[0]?.[0]).toBe("color");
    expect(String(setStyle.mock.calls[0]?.[1]).toLowerCase()).toBe("#ff0000");
    expect(session.focus).toHaveBeenCalledTimes(1);
    expect(formatBar.get().colouring).toBeNull();
  });

  it("stays allowed as passages open and close, which the site decides and they do not", () => {
    const store = createFormatBarStore();
    const element = document.createElement("p");
    store.setCustomColours(true);
    store.open({
      element,
      session: {} as never,
      actions: RICH_TEXT_FORMAT_ACTIONS,
      finish: () => undefined,
    });
    expect(store.get().customColours).toBe(true);
    store.close(element);
    expect(store.get().customColours).toBe(true);
  });
});

describe("which color's choices are open", () => {
  it("is kept only while the passage's text controls are drawn", () => {
    const store = createFormatBarStore();
    const element = document.createElement("p");
    store.open({
      element,
      session: {} as never,
      actions: TEXT_FORMAT_ACTIONS,
      finish: () => undefined,
    });
    store.setColouring("highlight");
    expect(store.get().colouring).toBeNull();

    const release = store.drawn(element);
    store.setColouring("highlight");
    expect(store.get().colouring).toBe("highlight");
    release();
    expect(store.get().colouring).toBeNull();
  });
});

describe("how an editor holds the site's colors on words", () => {
  const formsUnder = (siteStyles: unknown) =>
    renderHook(() => useWordColourForms(null), {
      wrapper: ({ children }) => (
        <CanvasInputsHost>
          <Publisher siteStyles={siteStyles} />
          {children}
        </CanvasInputsHost>
      ),
    }).result.current;

  it("draw a color under the same property the page is given its value in", () => {
    const { forms, properties } = formsUnder({
      tokens: { ...TOKENS, prefix: "--acme-" },
    });
    const drawn = forms?.draw("color: site-color(color.brand)") ?? "";
    expect(drawn).toContain("var(--acme-color-brand,");
    expect(properties).toMatchObject({
      "--acme-color-brand": "#112233",
      "--acme-highlight-sun": "#ffee00",
    });
    expect(forms?.store(drawn)).toBe("color: site-color(color.brand)");
  });

  it("keep a paste's site colors alone while the site allows no other", () => {
    const { forms } = formsUnder({ tokens: TOKENS });
    expect(forms?.keepPasted("color: #ff0000; font-size: 40px")).toBe("");
    expect(
      forms?.keepPasted("color: site-color(color.brand); font-size: 40px")
    ).toBe("color: site-color(color.brand);");
  });

  it("keep a paste's own colors too while the site allows them", () => {
    const { forms } = formsUnder({ tokens: TOKENS });
    const copied =
      "color: #ff0000; background-color: site-color(color.brand); font-size: 40px";
    act(() => formatBar.setCustomColours(true));
    expect(forms?.keepPasted(copied)).toBe(
      "color: #ff0000;background-color: site-color(color.brand);"
    );
    act(() => formatBar.setCustomColours(false));
    expect(forms?.keepPasted(copied)).toBe(
      "background-color: site-color(color.brand);"
    );
  });

  it("is left to the editor where the host serves no site styles", () => {
    expect(formsUnder(undefined).forms).toBeUndefined();
  });

  it("is said to the passages opened on the canvas only while something says it", () => {
    const store = createFormatBarStore();
    const formsOf = (): FormatInlineStyles => ({
      draw: style => style,
      store: style => style,
      keepPasted: () => "",
    });
    const [first, second] = [formsOf(), formsOf()];
    expect(store.wordForms()).toBeUndefined();
    const release = store.serveWordForms(first);
    expect(store.wordForms()).toBe(first);
    // A later bar's own stay when the earlier one goes.
    const releaseSecond = store.serveWordForms(second);
    release();
    expect(store.wordForms()).toBe(second);
    releaseSecond();
    expect(store.wordForms()).toBeUndefined();
  });
});
