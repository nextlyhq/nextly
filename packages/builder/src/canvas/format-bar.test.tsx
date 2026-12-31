// @vitest-environment jsdom
/**
 * The text buttons, as a Text is offered them: "B", "I" and "Link",
 * "Turn into" once a host can turn a block into another, and no headings,
 * lists or quotes. Its buttons press the editor's own verbs, its address
 * field refuses an address that would run script, and a paste that lost
 * formatting leaves the notice under the words.
 *
 * The controls are drawn here as the block toolbar draws them while words
 * are edited; the toolbar itself, its keyboard and where it is placed, are
 * asserted in `block-toolbar-text.test`.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CANVAS_ROOT_CLASS } from "./canvas";
import {
  FORMAT_BAR_WORDS,
  FormatNotice,
  TextControls,
  useFormatBarState,
  useTextActions,
} from "./format-bar";
import type { BlockDocument } from "@nextlyhq/blocks-engine";

import {
  BlockActionsContext,
  type BlockActions,
} from "../shell/block-actions-context";
import type { TurnIntoOffer } from "./turn-into-verb";

import {
  createFormatBarStore,
  formatBar,
  TEXT_FORMAT_ACTIONS,
  type FormatTarget,
  type FormatTurnInto,
} from "./format-bar-state";

afterEach(() => {
  const open = formatBar.get().target;
  if (open !== null) formatBar.close(open.element);
  cleanup();
  document.body.innerHTML = "";
});

/** The canvas the bar is drawn over, holding the words it serves. */
let canvas: HTMLElement;

/**
 * The text controls for the passage served, in a toolbar of their own, with
 * the notice beside them: the block toolbar's text half, without the block
 * it is drawn over.
 */
function TextBar(): React.JSX.Element | null {
  const state = useFormatBarState();
  const text = useTextActions(state.target);
  if (state.target === null) return null;
  return (
    <>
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
      <FormatNotice />
    </>
  );
}

/**
 * Draws the controls in the canvas, as the overlay does, under the editor's
 * "Turn into" verbs when given.
 */
function drawBar(turnIntoIn?: BlockActions["turnIntoIn"]) {
  const layer = document.createElement("div");
  canvas.append(layer);
  return render(
    <BlockActionsContext.Provider
      value={
        turnIntoIn === undefined
          ? null
          : ({ turnIntoIn } as unknown as BlockActions)
      }
    >
      <TextBar />
    </BlockActionsContext.Provider>,
    { container: layer }
  );
}

function serve(extra: Partial<FormatTarget> = {}) {
  canvas = document.createElement("div");
  canvas.className = CANVAS_ROOT_CLASS;
  document.body.append(canvas);
  const element = document.createElement("p");
  canvas.append(element);
  const session = {
    format: vi.fn(),
    link: vi.fn(),
    focus: vi.fn(),
    selection: vi.fn(() => undefined),
  };
  const finish = vi.fn();
  const target: FormatTarget = {
    element,
    session,
    actions: TEXT_FORMAT_ACTIONS,
    finish,
    ...extra,
  };
  act(() => {
    formatBar.open(target);
    formatBar.selected({
      collapsed: false,
      bold: false,
      italic: true,
      link: null,
    });
  });
  return { session, finish, element };
}

describe("the bar a Text is offered", () => {
  it("shows B, I and Link, and no headings, lists or quotes", () => {
    serve();
    drawBar();
    const bar = screen.getByRole("toolbar", { name: FORMAT_BAR_WORDS.bar });
    const names = [...bar.querySelectorAll("button")].map(button => [
      button.textContent,
      button.getAttribute("aria-label") ?? button.textContent,
    ]);
    expect(names).toEqual([
      ["B", "Bold"],
      ["I", "Italic"],
      ["Link", "Link"],
    ]);
    for (const absent of [
      /H2/,
      /H3/,
      /bullet/i,
      /number/i,
      /quote/i,
      /Turn into/,
    ]) {
      expect(screen.queryByRole("button", { name: absent })).toBeNull();
    }
  });

  it("draws Turn into once the host can turn the block into another", () => {
    const { turnInto, verbs } = turning();
    serve({ turnInto });
    drawBar(verbs);
    const button = screen.getByRole("button", { name: "Turn into" });
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("presses the editor's own bold and italic, and says which are on", () => {
    const { session } = serve();
    drawBar();
    const bold = screen.getByRole("button", { name: "Bold" });
    const italic = screen.getByRole("button", { name: "Italic" });
    expect(bold.getAttribute("aria-pressed")).toBe("false");
    expect(italic.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(bold);
    fireEvent.click(italic);
    expect(session.format.mock.calls).toEqual([["bold"], ["italic"]]);
  });

  it("never takes the focus out of the words on a press", () => {
    serve();
    drawBar();
    const press = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    screen.getByRole("button", { name: "Bold" }).dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });
});

describe("Clear formatting", () => {
  it("is offered after Link where the editor can clear, and presses its verb, keeping the caret", () => {
    const clearFormatting = vi.fn();
    serve();
    const target = formatBar.get().target;
    if (target === null) throw new Error("no passage served");
    act(() => {
      formatBar.open({
        ...target,
        session: { ...target.session, clearFormatting },
      });
    });
    drawBar();
    const bar = screen.getByRole("toolbar", { name: FORMAT_BAR_WORDS.bar });
    const names = [...bar.querySelectorAll("button")].map(
      button => button.getAttribute("aria-label") ?? button.textContent
    );
    expect(names).toEqual(["Bold", "Italic", "Link", "Clear formatting"]);
    const clear = screen.getByRole("button", { name: "Clear formatting" });
    // An icon, named in words, with no state of its own to say.
    expect(clear.textContent).toBe("");
    expect(clear.hasAttribute("aria-pressed")).toBe(false);
    const press = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    clear.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    fireEvent.click(clear);
    expect(clearFormatting).toHaveBeenCalledTimes(1);
  });
});

describe("a link", () => {
  it("refuses an address that would run script, and applies a real one", () => {
    const { session } = serve();
    drawBar();
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    const address = screen.getByRole("textbox", {
      name: FORMAT_BAR_WORDS.address,
    });
    expect(document.activeElement).toBe(address);

    fireEvent.change(address, { target: { value: "javascript:alert(1)" } });
    fireEvent.submit(address);
    expect(session.link).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe(
      FORMAT_BAR_WORDS.badAddress
    );

    fireEvent.change(address, { target: { value: " https://example.com/a " } });
    fireEvent.click(
      screen.getByRole("checkbox", { name: FORMAT_BAR_WORDS.newTab })
    );
    fireEvent.submit(address);
    expect(session.link).toHaveBeenCalledWith("https://example.com/a", {
      newTab: true,
    });
    expect(session.focus).toHaveBeenCalled();
    expect(formatBar.get().linking).toBe(false);
  });

  it("takes an address on this site, which the browser's own URL check would refuse", () => {
    const { session } = serve();
    drawBar();
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    const address = screen.getByRole("textbox", {
      name: FORMAT_BAR_WORDS.address,
    }) as HTMLInputElement;
    for (const relative of ["/about", "#team"]) {
      fireEvent.change(address, { target: { value: relative } });
      expect(address.checkValidity()).toBe(true);
    }
    fireEvent.submit(address);
    expect(session.link).toHaveBeenCalledWith("#team", { newTab: false });
  });

  it("takes a link off with Remove link", () => {
    const { session } = serve();
    drawBar();
    act(() => {
      formatBar.selected({
        collapsed: false,
        bold: false,
        italic: false,
        link: { url: "/about", newTab: false },
      });
      formatBar.setLinking(true);
    });
    expect(
      (
        screen.getByRole("textbox", {
          name: FORMAT_BAR_WORDS.address,
        }) as HTMLInputElement
      ).value
    ).toBe("/about");
    fireEvent.click(
      screen.getByRole("button", { name: FORMAT_BAR_WORDS.removeLink })
    );
    expect(session.link).toHaveBeenCalledWith(null);
  });

  it("closes on Escape and gives the words their caret back", () => {
    const { session } = serve();
    drawBar();
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(formatBar.get().linking).toBe(false);
    expect(session.focus).toHaveBeenCalled();
    expect(formatBar.holdsFocus()).toBe(false);
  });
});

/** The page a "Turn into" is judged on, and the one the finished edit leaves. */
const TYPED = { formatVersion: 1, kind: "page", nodes: [] } as BlockDocument;
const WRITTEN = {
  ...TYPED,
  nodes: [{ id: "t1", type: "core/text", version: 2, props: {} }],
} as BlockDocument;

/**
 * A passage's "Turn into" and the editor's verbs for it: Rich text open,
 * Heading open and saying what goes.
 */
function turning(heading: Partial<TurnIntoOffer> = {}) {
  const offers: TurnIntoOffer[] = [
    {
      id: "turn-into-rich-text",
      to: "core/rich-text",
      name: "Rich text",
      label: "Turn into Rich text",
      enabled: true,
    },
    {
      id: "turn-into-heading",
      to: "core/heading",
      name: "Heading",
      label: "Turn into Heading",
      enabled: true,
      note: "Only bold, italic, links and colors are kept",
      ...heading,
    },
  ];
  const finish = vi.fn((): BlockDocument | null => WRITTEN);
  const turnInto: FormatTurnInto = {
    nodeId: "t1",
    typedPage: () => TYPED,
    finish,
  };
  const choices = vi.fn((_page: BlockDocument, _id: string) => offers);
  const run = vi.fn();
  return { turnInto, finish, verbs: { choices, run }, choices, run };
}

describe("Turn into, in the bar", () => {
  it("is not drawn without the editor's verbs", () => {
    serve({ turnInto: turning().turnInto });
    drawBar();
    expect(screen.queryByRole("button", { name: "Turn into" })).toBeNull();
  });

  it("opens the choices, judged on the words typed, each saying what it removes", () => {
    const { turnInto, verbs, choices } = turning();
    serve({ turnInto });
    drawBar(verbs);
    fireEvent.click(screen.getByRole("button", { name: "Turn into" }));
    const menu = screen.getByRole("menu", { name: "Turn into" });
    const items = [...menu.querySelectorAll("[role='menuitem']")].map(
      item => item.textContent
    );
    expect(items).toEqual([
      "Rich text",
      "HeadingOnly bold, italic, links and colors are kept",
    ]);
    expect(choices.mock.calls[0]?.[0]).toBe(TYPED);
    expect(choices.mock.calls[0]?.[1]).toBe("t1");
  });

  it("finishes the edit, then turns the block in the page it left", () => {
    const { turnInto, verbs, run, finish } = turning();
    serve({ turnInto });
    drawBar(verbs);
    fireEvent.click(screen.getByRole("button", { name: "Turn into" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Heading/ }));
    expect(finish).toHaveBeenCalled();
    expect(run.mock.calls[0]?.[0]).toBe(WRITTEN);
    expect(run.mock.calls[0]?.slice(1)).toEqual(["t1", "core/heading"]);
    expect(formatBar.get().turning).toBe(false);
  });

  it("turns nothing when the words typed could not be written", () => {
    const { turnInto, verbs, run, finish } = turning();
    finish.mockReturnValue(null);
    serve({ turnInto });
    drawBar(verbs);
    fireEvent.click(screen.getByRole("button", { name: "Turn into" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Heading/ }));
    expect(run).not.toHaveBeenCalled();
  });

  it("dims a choice that is not open, and says why", () => {
    const { turnInto, verbs } = turning({
      enabled: false,
      reason: "Intro is locked, so nothing about it may change.",
    });
    serve({ turnInto });
    drawBar(verbs);
    fireEvent.click(screen.getByRole("button", { name: "Turn into" }));
    const heading = screen.getByRole("menuitem", { name: /^Heading/ });
    expect((heading as HTMLButtonElement).disabled).toBe(true);
    expect(heading.textContent).toContain("Intro is locked");
  });

  it("keeps the focus in the choices when none is open, so Escape still goes back", () => {
    const { turnInto, verbs, choices } = turning();
    choices.mockReturnValue(
      ["core/rich-text", "core/heading"].map(to => ({
        id: "turn-into-heading" as const,
        to,
        name: to,
        label: to,
        enabled: false,
        reason: "Only Text can sit here.",
      }))
    );
    const { session } = serve({ turnInto });
    drawBar(verbs);
    fireEvent.click(screen.getByRole("button", { name: "Turn into" }));
    const menu = screen.getByRole("menu");
    expect(document.activeElement).toBe(menu);
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(session.focus).toHaveBeenCalled();
  });

  it("goes back to the words on Escape", () => {
    const { turnInto, verbs } = turning();
    const { session } = serve({ turnInto });
    drawBar(verbs);
    fireEvent.click(screen.getByRole("button", { name: "Turn into" }));
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(session.focus).toHaveBeenCalled();
  });
});

describe("the notice a paste leaves", () => {
  it("says what a Text keeps, in one line, and goes when dismissed", () => {
    serve();
    drawBar();
    act(() => formatBar.setDropped(true));
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain(
      "Text keeps words, bold, italic, links and site colors; use Rich text for headings and lists"
    );
    expect(
      screen.queryByRole("button", { name: "Turn into Rich text" })
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: FORMAT_BAR_WORDS.dismiss })
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says the colors picked in the editor stay while the site allows custom ones", () => {
    serve();
    drawBar();
    act(() => {
      formatBar.setDropped(true);
      formatBar.setCustomColours(true);
    });
    expect(screen.getByRole("status").textContent).toContain(
      "Text keeps words, bold, italic, links and colors picked in the editor; use Rich text for headings and lists"
    );
    act(() => formatBar.setCustomColours(false));
    expect(screen.getByRole("status").textContent).toContain(
      "links and site colors;"
    );
  });

  it("offers Turn into Rich text once the host can, and turns the block", () => {
    const { turnInto, verbs, run } = turning();
    serve({ turnInto });
    drawBar(verbs);
    act(() => formatBar.setDropped(true));
    fireEvent.click(
      screen.getByRole("button", { name: "Turn into Rich text" })
    );
    expect(run.mock.calls[0]?.[0]).toBe(WRITTEN);
    expect(run.mock.calls[0]?.slice(1)).toEqual(["t1", "core/rich-text"]);
  });
});

describe("the store", () => {
  it("serves one passage at a time, and a stale close keeps the newer", () => {
    const store = createFormatBarStore();
    const first = document.createElement("p");
    const second = document.createElement("p");
    const target = (element: HTMLElement): FormatTarget => ({
      element,
      session: {
        format: vi.fn(),
        link: vi.fn(),
        focus: vi.fn(),
        selection: vi.fn(),
      },
      actions: TEXT_FORMAT_ACTIONS,
      finish: vi.fn(),
    });
    store.open(target(first));
    store.open(target(second));
    store.close(first);
    expect(store.get().target?.element).toBe(second);
    store.close(second);
    expect(store.get().target).toBeNull();
  });

  it("opens the address field and the choices only while the text controls are drawn, and closes them when they go", () => {
    const store = createFormatBarStore();
    const element = document.createElement("p");
    store.open({
      element,
      session: {
        format: vi.fn(),
        link: vi.fn(),
        focus: vi.fn(),
        selection: vi.fn(),
      },
      actions: TEXT_FORMAT_ACTIONS,
      finish: vi.fn(),
    });
    store.setLinking(true);
    store.setTurning(true);
    expect([store.get().linking, store.get().turning]).toEqual([false, false]);

    const first = store.drawn(element);
    const second = store.drawn(element);
    store.setLinking(true);
    expect(store.get().linking).toBe(true);
    // One of two surfaces gone: the field stays open in the other.
    first();
    first();
    expect(store.get().linking).toBe(true);
    second();
    expect(store.get().linking).toBe(false);
    store.setLinking(true);
    expect(store.get().linking).toBe(false);
  });

  it("opens one thing in place of the buttons at a time, and nothing comes back as it closes", () => {
    const store = createFormatBarStore();
    const element = document.createElement("p");
    store.open({
      element,
      session: {
        format: vi.fn(),
        link: vi.fn(),
        focus: vi.fn(),
        selection: vi.fn(),
      },
      actions: TEXT_FORMAT_ACTIONS,
      finish: vi.fn(),
    });
    store.drawn(element);
    const open = () => {
      const { linking, turning, colouring } = store.get();
      return { linking, turning, colouring };
    };
    const none = { linking: false, turning: false, colouring: null };
    store.setColouring("colour");
    store.setLinking(true);
    expect(open()).toEqual({ ...none, linking: true });
    store.setTurning(true);
    expect(open()).toEqual({ ...none, turning: true });
    store.setColouring("highlight");
    expect(open()).toEqual({ ...none, colouring: "highlight" });
    // Closing one that is not open leaves the one that is.
    store.setLinking(false);
    expect(open()).toEqual({ ...none, colouring: "highlight" });
    store.setColouring(null);
    expect(open()).toEqual(none);
  });
});
