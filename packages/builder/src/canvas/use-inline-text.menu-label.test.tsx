// @vitest-environment jsdom
/**
 * A Menu link's label edited in place on the canvas: a double-click opens
 * the words the link shows, Enter or Escape keeps what was typed as one
 * step to undo, and the label left as it opened writes nothing, so a link
 * showing its page's title keeps following the page.
 *
 * Driven through the real editor state and the real Menu block's schema, the
 * links drawn as the canvas draws them: each label marked with the name the
 * Menu gives it there.
 */
import {
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { menuLabelProp } from "@nextlyhq/blocks-react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useEditorState, type EditorState } from "../store/editor-state";
import { linksOf } from "../inspector/content/menu-link-edits";

import { useInlineText, type UseInlineTextResult } from "./use-inline-text";

beforeEach(async () => {
  const { menu } = await import("@nextlyhq/blocks-react/blocks");
  registerBlocks([menu] as never, { source: "inline-menu-label-test" });
});

afterEach(() => {
  cleanup();
  clearBlocks();
});

/** The titles of the pages the links pick, as the page reads them. */
const TITLES: Record<string, string> = { about: "About", team: "Team" };

let editor: EditorState | null = null;
/** Each press of the button a label-only top opens its dropdown with. */
const toggled: string[] = [];
let inline: UseInlineTextResult | null = null;

/** The editor, and the menu drawn from its document as the canvas draws it. */
function Canvas({ initial }: { initial: BlockDocument }) {
  const state = useEditorState({ initialDocument: initial });
  editor = state;
  inline = useInlineText(state);
  const node = state.document.nodes[0];
  return (
    <nav data-nx-node="m">
      {/* A top with no page of its own: its words in the button that opens
          its dropdown. */}
      <button type="button" onClick={() => toggled.push("more")}>
        <span data-nx-prop={menuLabelProp("more")}>More</span>
      </button>
      {/* The same words in the fold the phone menu shows in its place. */}
      <details data-nx-menu-fold="">
        <summary>
          <span data-nx-prop={menuLabelProp("more")} data-fold="">
            More
          </span>
        </summary>
      </details>
      {linksOf(node?.props.links)
        .flatMap(link => [link, ...link.children])
        // A link to a page that is gone is left out, as the Menu leaves it out.
        .filter(link => link.entryId !== "gone")
        .map(link => (
          <a key={link.id} href="#" data-nx-prop={menuLabelProp(link.id)}>
            {link.label === ""
              ? (TITLES[link.entryId ?? ""] ?? "")
              : link.label}
          </a>
        ))}
    </nav>
  );
}

function mount(
  extra: Partial<BlockNode> = {},
  first: Record<string, unknown>[] = []
): void {
  const initial = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "m",
        type: "core/menu",
        version: 1,
        props: {
          links: [
            ...first,
            { id: "home", label: "Home", href: "/" },
            { id: "more", label: "More", children: [] },
            {
              id: "about",
              label: "",
              entryCollection: "pages",
              entryId: "about",
              children: [
                {
                  id: "team",
                  label: "",
                  entryCollection: "pages",
                  entryId: "team",
                },
              ],
            },
          ],
        },
        ...extra,
      } as BlockNode,
    ],
  } as BlockDocument;
  render(<Canvas initial={initial} />);
}

const label = (id: string) =>
  document.querySelector<HTMLElement>(`[data-nx-prop="${menuLabelProp(id)}"]`)!;

/** The labels as stored, by link. */
const stored = () =>
  Object.fromEntries(
    linksOf(editor?.document.nodes[0]?.props.links)
      .flatMap(link => [link, ...link.children])
      .map(link => [link.id, link.label])
  );

/** A double-click on a link's label, as the canvas hands it on. */
function doubleClick(id: string): void {
  act(() => {
    inline?.onDoubleClick({ target: label(id) });
  });
}

function type(id: string, words: string): void {
  label(id).textContent = words;
}

function press(id: string, key: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    label(id).dispatchEvent(event);
  });
  return event;
}

describe("a Menu link's label, edited on the canvas", () => {
  it("opens on a double-click, in the words the link shows", () => {
    mount();
    doubleClick("home");
    expect(inline?.editing).toMatchObject({
      nodeId: "m",
      prop: menuLabelProp("home"),
    });
    expect(label("home").getAttribute("contenteditable")).toBe(
      "plaintext-only"
    );
    expect(document.activeElement).toBe(label("home"));
  });

  it("keeps the label typed on Enter, as one step to undo", () => {
    mount();
    const before = editor?.undoDepth ?? 0;
    doubleClick("home");
    type("home", "Start");
    expect(press("home", "Enter").defaultPrevented).toBe(true);
    expect(stored()).toMatchObject({ home: "Start", about: "", team: "" });
    expect(editor?.undoDepth).toBe(before + 1);
    expect(inline?.editing).toBeNull();
    act(() => editor?.undo());
    expect(stored()).toMatchObject({ home: "Home" });
  });

  it("keeps the label typed on Escape too, as every canvas text does, and writes nothing with nothing typed", () => {
    mount();
    const before = editor?.undoDepth ?? 0;
    doubleClick("home");
    press("home", "Escape");
    expect(inline?.editing).toBeNull();
    expect(editor?.undoDepth).toBe(before);
    doubleClick("home");
    type("home", "Start");
    press("home", "Escape");
    expect(stored()).toMatchObject({ home: "Start" });
    expect(editor?.undoDepth).toBe(before + 1);
  });

  it("writes nothing for a label left as it opened, so a page's title is still followed", () => {
    mount();
    const before = editor?.undoDepth ?? 0;
    // The link shows its page's title, stored as no label at all.
    doubleClick("about");
    expect(label("about").textContent).toBe("About");
    press("about", "Enter");
    expect(stored()).toMatchObject({ about: "" });
    expect(editor?.undoDepth).toBe(before);
  });

  it("edits a sub-link's label, and a label cleared goes back to the page's title", () => {
    mount();
    doubleClick("team");
    type("team", "Our people");
    press("team", "Enter");
    expect(stored()).toMatchObject({ team: "Our people" });
    doubleClick("team");
    type("team", "");
    press("team", "Enter");
    expect(stored()).toMatchObject({ team: "" });
  });

  it("opens nothing on a locked Menu", () => {
    mount({ locked: true });
    doubleClick("home");
    expect(inline?.editing).toBeNull();
    expect(label("home").hasAttribute("contenteditable")).toBe(false);
  });

  it("keeps a label-only top's dropdown as it is while its words are typed", () => {
    mount();
    toggled.length = 0;
    doubleClick("more");
    const placing = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      label("more").dispatchEvent(placing);
    });
    // The click places the caret; the button's own press is refused.
    expect(placing.defaultPrevented).toBe(true);
    type("more", "Shop");
    press("more", "Enter");
    expect(stored()).toMatchObject({ more: "Shop" });
  });

  it("opens the copy of a label the canvas shows, from the keyboard", () => {
    mount();
    // The phone menu: the button is hidden, the fold's words are drawn.
    const fold = document.querySelector<HTMLElement>("[data-fold]")!;
    fold.getClientRects = () =>
      ({
        length: 1,
        item: () => null,
        [Symbol.iterator]: [][Symbol.iterator],
      }) as unknown as DOMRectList;
    act(() => {
      inline?.begin("m", menuLabelProp("more"));
    });
    expect(fold.getAttribute("contenteditable")).toBe("plaintext-only");
    expect(document.activeElement).toBe(fold);
  });

  it("shows the page's title again when a label that follows it is cleared, writing nothing", () => {
    mount();
    const before = editor?.undoDepth ?? 0;
    doubleClick("about");
    type("about", "");
    press("about", "Enter");
    expect(stored()).toMatchObject({ about: "" });
    expect(editor?.undoDepth).toBe(before);
    expect(label("about").textContent).toBe("About");
  });

  it("opens the first label the Menu draws from the keyboard, past a link it leaves out", () => {
    mount({}, [
      { id: "lost", label: "", entryCollection: "pages", entryId: "gone" },
    ]);
    act(() => {
      inline?.begin("m");
    });
    expect(inline?.editing?.prop).not.toBe(menuLabelProp("lost"));
    const editing = document.querySelector("[contenteditable]");
    expect(editing).not.toBeNull();
    expect(editing?.getAttribute("data-nx-prop")).toBe(inline?.editing?.prop);
  });

  it("declines a keyboard edit of a label in the phone menu while it is shut, and opens one in it while it is open", () => {
    mount();
    // The links in a phone menu, drawn shut: no label in it is drawn.
    const panel = document.createElement("div");
    panel.setAttribute("popover", "auto");
    document.querySelector('[data-nx-node="m"]')!.append(panel);
    for (const link of document.querySelectorAll("a[data-nx-prop]")) {
      panel.append(link);
    }
    let open = false;
    const matches = window.Element.prototype.matches;
    window.Element.prototype.matches = function (
      this: Element,
      selector: string
    ) {
      if (selector === ":popover-open") return this === panel && open;
      return matches.call(this, selector);
    } as typeof matches;
    try {
      act(() => {
        inline?.begin("m", menuLabelProp("home"));
      });
      expect(inline?.editing).toBeNull();
      expect(label("home").hasAttribute("contenteditable")).toBe(false);
      // Open, the same edit goes in.
      open = true;
      act(() => {
        inline?.begin("m", menuLabelProp("home"));
      });
      expect(label("home").getAttribute("contenteditable")).toBe(
        "plaintext-only"
      );
    } finally {
      window.Element.prototype.matches = matches;
    }
  });
});
