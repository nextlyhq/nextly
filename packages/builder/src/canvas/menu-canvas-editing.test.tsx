// @vitest-environment jsdom
/**
 * A Menu being edited on the canvas: a click on a link selects the Menu and
 * opens that link's row in its panel; the row open in the panel shows its
 * dropdown open on the canvas; and "Preview: Open" shows the phone menu
 * open there, the canvas's own Close reading back as Closed.
 *
 * The Menu is drawn by its real block, as the canvas draws it (every block
 * addressed by its node), and the browser's popover is stood in for, which
 * jsdom lacks: what is checked is which list the canvas asks to open.
 */
import {
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  registerBlocks,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import {
  createBlockResolver,
  createStandaloneContext,
  menuLabelProp,
  PageRenderer,
} from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { act, cleanup, render } from "@testing-library/react";
import { renderToReadableStream } from "react-dom/server";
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

import type { EditorState } from "../store/editor-state";
import { CANVAS_ROOT_CLASS } from "../shell-state";

import {
  HoveredBlockProvider,
  useMenuShownHolders,
  type MenuShown,
} from "./hovered-block";
import { MenuCanvasEditing } from "./menu-canvas-editing";

/** Which popovers are open, as the browser would hold them. */
const shown = new Set<Element>();

beforeAll(() => {
  const proto = window.HTMLElement.prototype as unknown as Record<
    string,
    unknown
  >;
  proto.showPopover = function showPopover(this: HTMLElement) {
    // As the browser does: a control marked to take focus as it opens takes it.
    this.querySelector<HTMLElement>("[autofocus]")?.focus();
    shown.add(this);
    this.dispatchEvent(
      Object.assign(new Event("toggle"), { newState: "open" })
    );
  };
  proto.hidePopover = function hidePopover(this: HTMLElement) {
    shown.delete(this);
    this.dispatchEvent(
      Object.assign(new Event("toggle"), { newState: "closed" })
    );
  };
  const matches = window.Element.prototype.matches;
  window.Element.prototype.matches = function (
    this: Element,
    selector: string
  ) {
    if (selector === ":popover-open") return shown.has(this);
    return matches.call(this, selector);
  } as typeof matches;
});

beforeEach(() => {
  registerBlocks(coreBlocks as never, { source: "menu-canvas-editing-test" });
});

afterEach(() => {
  cleanup();
  clearBlocks();
  shown.clear();
  document.body.innerHTML = "";
  // Each test's stand-in for the wide-screen rules goes with it.
  document.head
    .querySelectorAll("style[data-test-wide]")
    .forEach(style => style.remove());
});

const DOCUMENT: BlockDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [
    {
      id: "m",
      type: "core/menu",
      version: 1,
      props: {
        // "☰" at every width, so the Menu draws its phone panel here, where
        // no screen sizes are known.
        phoneMenuOn: "always",
        links: [
          { id: "home", label: "Home", href: "/" },
          {
            id: "services",
            label: "Services",
            href: "/services",
            children: [{ id: "repairs", label: "Repairs", href: "/repairs" }],
          },
          {
            id: "more",
            label: "More",
            children: [{ id: "parts", label: "Parts", href: "/parts" }],
          },
        ],
      },
    },
    { id: "t", type: "core/paragraph", version: 1, props: { text: "Hi" } },
  ],
} as BlockDocument;

/** Whether "Parts" has been moved out of its dropdown, to the top. */
let moved = false;

/** The page as stored now: "Parts" moved out where it has been. */
function stored(): BlockDocument {
  if (!moved) return DOCUMENT;
  const [menu, text] = DOCUMENT.nodes;
  const links = (menu?.props?.links ?? []) as Record<string, unknown>[];
  return {
    ...DOCUMENT,
    nodes: [
      {
        ...menu,
        props: {
          ...menu?.props,
          links: [
            ...links.map(link =>
              link.id === "more" ? { ...link, children: [] } : link
            ),
            { id: "parts", label: "Parts", href: "/parts" },
          ],
        },
      },
      text,
    ],
  } as BlockDocument;
}

async function canvasHtml(): Promise<string> {
  const stream = await renderToReadableStream(
    <PageRenderer
      document={stored()}
      blocks={createBlockResolver(coreBlocks)}
      nodeAttribute
      context={createStandaloneContext({ diagnostics: true })}
    />
  );
  await stream.allReady;
  return await new Response(stream).text();
}

let holders: MenuShown | undefined;
function Holders(): null {
  holders = useMenuShownHolders();
  return null;
}

/** The canvas, the Menu drawn in it, and the overlay over it. */
async function mount(selectedId: string | null = "m") {
  const root = document.createElement("div");
  root.className = CANVAS_ROOT_CLASS;
  // The page as the canvas draws it, in a part of its own, so a test can
  // draw it again as the canvas does after an edit.
  const pagePart = document.createElement("div");
  pagePart.innerHTML = await canvasHtml();
  root.append(pagePart);
  // As wide screens draw it: each dropdown a popover, its fold hidden.
  const wide = document.createElement("style");
  wide.textContent = "[data-nx-menu-fold]{display:none}";
  wide.setAttribute("data-test-wide", "");
  document.head.append(wide);
  const layer = document.createElement("div");
  root.append(layer);
  document.body.append(root);
  const editor = {
    document: DOCUMENT,
    selectedId,
    select: vi.fn(),
    askSetting: vi.fn(),
  } satisfies Pick<
    EditorState,
    "document" | "selectedId" | "select" | "askSetting"
  >;
  const drawn = (document: BlockDocument) => (
    <HoveredBlockProvider>
      <Holders />
      <MenuCanvasEditing editor={{ ...editor, document }} />
    </HoveredBlockProvider>
  );
  const view = render(drawn(DOCUMENT), { container: layer });
  return {
    root,
    editor,
    wide,
    redraw: (document: BlockDocument) => view.rerender(drawn(document)),
    /** The Menu drawn again, new elements in place of the old. */
    redrawPage: async () => {
      const html = await canvasHtml();
      await act(async () => {
        pagePart.innerHTML = html;
        // Let the canvas's watcher hear it.
        await new Promise(resolve => setTimeout(resolve, 0));
      });
    },
  };
}

const label = (root: HTMLElement, id: string) =>
  [...root.querySelectorAll<HTMLElement>("[data-nx-prop]")].find(
    each => each.getAttribute("data-nx-prop") === menuLabelProp(id)
  )!;

const dropdownOf = (root: HTMLElement, id: string) =>
  label(root, id)
    .closest("[data-nx-menu-sub]")!
    .querySelector(":scope > [data-nx-menu-dropdown]")!;

function click(element: Element, detail = 1, keys: MouseEventInit = {}): void {
  act(() => {
    element.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        detail,
        ...keys,
      })
    );
  });
}

describe("a click on a menu link on the canvas", () => {
  it("selects the Menu and opens that link's row in Content › Links", async () => {
    const { root, editor } = await mount(null);
    click(label(root, "services"));
    expect(editor.askSetting).toHaveBeenCalledWith("m", {
      tab: "content",
      id: "links",
      item: "services",
      // Focus stays on the canvas, where a double-click may be editing.
      focus: false,
    });
    // A sub-link's own row, and a label-only top's, by the same click.
    click(label(root, "repairs"));
    expect(editor.askSetting).toHaveBeenLastCalledWith("m", {
      tab: "content",
      id: "links",
      item: "repairs",
      focus: false,
    });
    click(label(root, "more"));
    expect(editor.askSetting).toHaveBeenLastCalledWith("m", {
      tab: "content",
      id: "links",
      item: "more",
      focus: false,
    });
  });

  it("asks once for a double-click, whose second click edits the label in place", async () => {
    const { root, editor } = await mount(null);
    click(label(root, "home"), 1);
    click(label(root, "home"), 2);
    expect(editor.askSetting).toHaveBeenCalledTimes(1);
  });

  it("leaves a Shift, Ctrl or Cmd click to the canvas's own selection", async () => {
    const { root, editor } = await mount("t");
    for (const keys of [
      { shiftKey: true },
      { ctrlKey: true },
      { metaKey: true },
    ]) {
      click(label(root, "home"), 1, keys);
    }
    expect(editor.askSetting).not.toHaveBeenCalled();
  });

  it("asks nothing for a click elsewhere in the Menu, or on another block", async () => {
    const { root, editor } = await mount(null);
    click(root.querySelector("nav")!);
    click(root.querySelector('[data-nx-node="t"]')!);
    expect(editor.askSetting).not.toHaveBeenCalled();
  });
});

describe("the row open in the panel", () => {
  it("shows its dropdown open on the canvas, and closes it with the row", async () => {
    const { root } = await mount();
    act(() => holders?.link.set({ menu: "m", link: "services" }));
    expect(shown.has(dropdownOf(root, "services"))).toBe(true);
    // A sub-link's row: the dropdown it sits in.
    act(() => holders?.link.set({ menu: "m", link: "parts" }));
    expect(shown.has(dropdownOf(root, "services"))).toBe(false);
    expect(shown.has(dropdownOf(root, "parts"))).toBe(true);
    act(() => holders?.link.set(null));
    expect(shown.size).toBe(0);
  });

  it("opens nothing for a link with no sub-links, or while another block is selected", async () => {
    const { root } = await mount("t");
    act(() => holders?.link.set({ menu: "m", link: "services" }));
    expect(shown.size).toBe(0);
    cleanup();
    document.body.innerHTML = "";
    const again = await mount();
    act(() => holders?.link.set({ menu: "m", link: "home" }));
    expect(shown.size).toBe(0);
    void root;
    void again;
  });

  it("opens the fold where the dropdowns are drawn as folds, in the phone menu", async () => {
    const { root, wide } = await mount();
    // As the phone menu draws them: the folds shown, the popovers not.
    wide.textContent = "[data-nx-menu-fold]{display:block !important}";
    act(() => holders?.link.set({ menu: "m", link: "services" }));
    const fold = label(root, "services")
      .closest("[data-nx-menu-sub]")!
      .querySelector("[data-nx-menu-fold]")!;
    expect(fold.hasAttribute("open")).toBe(true);
    expect(shown.size).toBe(0);
    act(() => holders?.link.set(null));
    expect(fold.hasAttribute("open")).toBe(false);
  });
});

describe("the phone menu's preview", () => {
  it("opens the phone menu on the canvas, and reads the canvas's Close back as Closed", async () => {
    const { root } = await mount();
    const panel = root.querySelector("[data-nx-menu-panel]");
    // The default site has its sizes: the Menu draws its panel.
    expect(panel).not.toBeNull();
    act(() => holders?.phone.set("m"));
    expect(shown.has(panel!)).toBe(true);
    act(() => (panel as HTMLElement).hidePopover());
    expect(holders?.phone.get()).toBeNull();
    act(() => holders?.phone.set("m"));
    act(() => holders?.phone.set(null));
    expect(shown.has(panel!)).toBe(false);
  });
});

describe("what the canvas shows open, while the page is drawn again", () => {
  it("keeps the open dropdown open as the document changes, with no blink", async () => {
    const { root, redraw } = await mount();
    act(() => holders?.link.set({ menu: "m", link: "services" }));
    const dropdown = dropdownOf(root, "services");
    const toggles: string[] = [];
    dropdown.addEventListener("toggle", event =>
      toggles.push((event as Event & { newState?: string }).newState ?? "")
    );
    // A label typed in the open row: a new document, the same dropdown.
    redraw({ ...DOCUMENT });
    redraw({ ...DOCUMENT });
    expect(shown.has(dropdown)).toBe(true);
    expect(toggles).toEqual([]);
  });

  it("opens the open row's dropdown again on the Menu drawn anew", async () => {
    const { root, redrawPage } = await mount();
    act(() => holders?.link.set({ menu: "m", link: "services" }));
    const before = dropdownOf(root, "services");
    expect(shown.has(before)).toBe(true);
    await redrawPage();
    const after = dropdownOf(root, "services");
    expect(after).not.toBe(before);
    expect(shown.has(after)).toBe(true);
  });

  it("opens the phone menu again on the Menu drawn anew, and hears its Close", async () => {
    const { root, redrawPage } = await mount();
    act(() => holders?.phone.set("m"));
    const before = root.querySelector<HTMLElement>("[data-nx-menu-panel]")!;
    await redrawPage();
    const after = root.querySelector<HTMLElement>("[data-nx-menu-panel]")!;
    expect(after).not.toBe(before);
    expect(shown.has(after)).toBe(true);
    expect(holders?.phone.get()).toBe("m");
    act(() => after.hidePopover());
    expect(holders?.phone.get()).toBeNull();
  });

  it("leaves the cursor where the author chose Open, not in the canvas's Close", async () => {
    const { root } = await mount();
    const chooser = document.createElement("button");
    document.body.append(chooser);
    chooser.focus();
    act(() => holders?.phone.set("m"));
    expect(shown.has(root.querySelector("[data-nx-menu-panel]")!)).toBe(true);
    expect(document.activeElement).toBe(chooser);
  });

  it("closes the dropdown a link has moved out of, while its row stays open", async () => {
    const { root, redrawPage } = await mount();
    act(() => holders?.link.set({ menu: "m", link: "parts" }));
    const dropdown = dropdownOf(root, "parts");
    expect(shown.has(dropdown)).toBe(true);
    // "Move out of dropdown": the link is now a top link of its own.
    moved = true;
    await redrawPage();
    expect([...shown]).toEqual([]);
    moved = false;
  });

  it("moves the open row's dropdown from popover to fold when the Menu starts showing ☰ at this width", async () => {
    const { root, wide } = await mount();
    act(() => holders?.link.set({ menu: "m", link: "services" }));
    const item = label(root, "services").closest("[data-nx-menu-sub]")!;
    const fold = item.querySelector("[data-nx-menu-fold]")!;
    expect(shown.has(dropdownOf(root, "services"))).toBe(true);
    // "Show ☰ menu on" changed: the same item, now drawn as a fold.
    wide.textContent = "[data-nx-menu-fold]{display:block !important}";
    await act(async () => {
      root.querySelector("nav")!.setAttribute("data-nx-menu-phone", "991");
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(shown.has(dropdownOf(root, "services"))).toBe(false);
    expect(fold.hasAttribute("open")).toBe(true);
  });

  it("shows nothing another Menu's panel holds open", async () => {
    const { root } = await mount();
    // A panel kept mounted for another Menu, its row and preview still open.
    act(() => holders?.link.set({ menu: "other", link: "services" }));
    act(() => holders?.phone.set("other"));
    expect(shown.has(dropdownOf(root, "services"))).toBe(false);
    expect(shown.has(root.querySelector("[data-nx-menu-panel]")!)).toBe(false);
  });

  it("hears the canvas's own ☰ opening the phone menu, so Preview says Open, and Closed shuts it", async () => {
    const { root } = await mount();
    const panel = root.querySelector<HTMLElement>("[data-nx-menu-panel]")!;
    // The author presses ☰ on the canvas: the browser opens the panel.
    act(() => panel.showPopover());
    expect(holders?.phone.get()).toBe("m");
    // Preview: Closed.
    act(() => holders?.phone.set(null));
    expect(shown.has(panel)).toBe(false);
  });
});
