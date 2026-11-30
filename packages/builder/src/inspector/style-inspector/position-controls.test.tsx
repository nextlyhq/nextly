// @vitest-environment jsdom
/**
 * Position in the Style tab, with a real editor: the standard names and each
 * one's line, Overlap order, Absolute making an unpositioned parent the
 * block's frame in one undoable step, and "Pin to".
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  findNode,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type BreakpointSet,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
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

import { useEditorState, type EditorState } from "../../editor-state";
import { POSITION_WORDS } from "../../glossary/words";
import { InspectorPanel } from "../inspector-panel";

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => {};
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));

afterEach(() => {
  cleanup();
  clearBlocks();
});

const BREAKPOINTS: BreakpointSet = {
  viewport: [{ id: BASE_BREAKPOINT, label: "Desktop" }],
  container: [],
} as BreakpointSet;

function block(
  id: string,
  type: string,
  extra: Partial<BlockNode> = {}
): BlockNode {
  const definition = coreBlocks.find(each => each.name === type);
  if (definition === undefined) throw new Error(`${type} is not a core block`);
  return { id, type, version: definition.version, props: {}, ...extra };
}

/** A Section holding a Text, each styled as given. */
function pageOf(
  badgeStyles?: BlockNode["styles"],
  sectionStyles?: BlockNode["styles"]
): BlockDocument {
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      block("section", "core/section", {
        ...(sectionStyles === undefined ? {} : { styles: sectionStyles }),
        slots: {
          children: [
            block("badge", "core/text", {
              props: { text: "New" },
              ...(badgeStyles === undefined ? {} : { styles: badgeStyles }),
            }),
          ],
        },
      }),
    ],
  } as BlockDocument;
}

let editorRef: EditorState | null = null;
const editor = (): EditorState => editorRef!;

function Host({ page }: { page: BlockDocument }): React.JSX.Element {
  const state = useEditorState({ initialDocument: page });
  editorRef = state;
  return (
    <InspectorPanel
      editor={state}
      breakpoints={BREAKPOINTS}
      breakpoint={BASE_BREAKPOINT}
    />
  );
}

/** The Text selected, its Style tab open on Position. */
function mount(page: BlockDocument): void {
  render(<Host page={page} />);
  act(() => editor().select("badge"));
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
  const header = document.querySelector<HTMLElement>(
    '[role="tabpanel"]:not([hidden]) [data-section="position"] [data-slot="accordion-trigger"]'
  );
  if (header !== null && header.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(header);
  }
}

/** The Position group. */
function group(): HTMLElement {
  const found = document.querySelector<HTMLElement>(
    '[data-property="position"]'
  );
  if (found === null) throw new Error("no Position group");
  return found;
}

/** Choose a scheme from the Position group's Type list. */
function chooseScheme(name: string): void {
  fireEvent.click(within(group()).getByRole("combobox", { name: "Type" }));
  fireEvent.click(screen.getByRole("option", { name }));
}

/** A block's scheme on every device, as stored. */
function schemeOf(id: string): unknown {
  const styles = findNode(editor().document.nodes, id)?.styles as
    | { base?: { base?: { position?: { type?: unknown } } } }
    | undefined;
  return styles?.base?.base?.position?.type;
}

/** The Text's stored offsets on every device. */
function insetOf(): unknown {
  const styles = findNode(editor().document.nodes, "badge")?.styles as
    | { base?: { base?: { position?: { inset?: unknown } } } }
    | undefined;
  return styles?.base?.base?.position?.inset;
}

function hint(): string | null | undefined {
  return group().querySelector("[data-position-hint]")?.textContent;
}

describe("Position's choices", () => {
  it("read Default, Relative, Absolute, Fixed and Sticky", () => {
    mount(pageOf());
    fireEvent.click(within(group()).getByRole("combobox", { name: "Type" }));
    const names = screen.getAllByRole("option").map(each => each.textContent);
    for (const name of ["Default", "Relative", "Absolute", "Fixed", "Sticky"]) {
      expect(names).toContain(name);
    }
    expect(names).not.toContain("Normal flow");
    expect(names).not.toContain("Fixed to the window");
  });

  it("say in one line what the chosen one does", () => {
    mount(pageOf());
    // Nothing set draws as Default, so Default's line is shown.
    expect(hint()).toBe(POSITION_WORDS.defaultHint);
    for (const [name, line] of [
      ["Relative", POSITION_WORDS.relativeHint],
      ["Fixed", POSITION_WORDS.fixedHint],
      ["Sticky", POSITION_WORDS.stickyHint],
      ["Absolute", "Placed on top of its parent, out of the flow."],
    ] as const) {
      chooseScheme(name);
      expect(hint()).toBe(line);
    }
  });
});

describe("Overlap order", () => {
  it("names the z-index, with which way its numbers go", () => {
    // Positioned, so a z-index has an effect and is offered.
    mount(
      pageOf({
        base: { [BASE_BREAKPOINT]: { position: { type: "relative" } } },
      })
    );
    const section = screen.getByRole("button", { name: /^CSS properties/ });
    if (section.getAttribute("aria-expanded") === "false") {
      fireEvent.click(section);
    }
    fireEvent.click(screen.getByRole("button", { name: "+ Add CSS property" }));
    // Offered by its CSS name, with its plain name beside it.
    const option = screen.getByRole("option", { name: /^z-index / });
    expect(option.textContent).toContain("Overlap order");
    expect(option.textContent).not.toContain("Layer order");
    fireEvent.click(option);
    // Its row says which way its numbers go.
    expect(document.querySelector("[data-overlap-hint]")?.textContent).toBe(
      "Higher numbers sit in front."
    );
  });
});

describe("choosing Absolute", () => {
  it("makes an unpositioned parent the block's frame, and says so", () => {
    mount(pageOf());
    chooseScheme("Absolute");
    expect(schemeOf("badge")).toBe("absolute");
    expect(schemeOf("section")).toBe("relative");
    expect(group().querySelector("[data-position-frame]")?.textContent).toBe(
      "Its parent Section is now its frame. Undo puts it back."
    );
  });

  it("is one step: a single Undo puts both back", () => {
    mount(pageOf());
    chooseScheme("Absolute");
    // Both written, by one edit.
    expect(schemeOf("badge")).toBe("absolute");
    expect(schemeOf("section")).toBe("relative");
    act(() => editor().undo());
    expect(schemeOf("badge")).toBeUndefined();
    expect(schemeOf("section")).toBeUndefined();
    // And the note goes with it.
    expect(group().querySelector("[data-position-frame]")).toBeNull();
  });

  it("leaves a parent that is positioned already, and says nothing", () => {
    mount(
      pageOf(undefined, {
        base: { [BASE_BREAKPOINT]: { position: { type: "sticky" } } },
      })
    );
    chooseScheme("Absolute");
    expect(schemeOf("badge")).toBe("absolute");
    expect(schemeOf("section")).toBe("sticky");
    expect(group().querySelector("[data-position-frame]")).toBeNull();
  });
});

describe("Pin to", () => {
  const absolute = {
    base: { [BASE_BREAKPOINT]: { position: { type: "absolute" } } },
  };

  it("is offered only while the block is Absolute", () => {
    mount(pageOf());
    expect(
      within(group()).queryByRole("radiogroup", { name: "Pin to" })
    ).toBeNull();
    chooseScheme("Absolute");
    expect(
      within(group()).getByRole("radiogroup", { name: "Pin to" })
    ).toBeTruthy();
  });

  it("pins to the bottom right, writing the offsets, and reads it back", () => {
    mount(pageOf(absolute));
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    fireEvent.click(within(pin).getByRole("radio", { name: "Bottom right" }));
    expect(insetOf()).toEqual({
      blockStart: "auto",
      inlineEnd: "0",
      blockEnd: "0",
      inlineStart: "auto",
    });
    expect(
      within(pin)
        .getByRole("radio", { name: "Bottom right" })
        .getAttribute("aria-checked")
    ).toBe("true");
    expect(pin.parentElement?.textContent).toContain("Bottom right");
  });

  it("is one step, and keeps the four offsets below it", () => {
    mount(pageOf(absolute));
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    fireEvent.click(within(pin).getByRole("radio", { name: "Top left" }));
    act(() => editor().undo());
    expect(insetOf()).toBeUndefined();
    // The offsets stay, drawn after the picker.
    const fields = [
      ...group().querySelectorAll<HTMLElement>(".nx-inspector__field"),
    ];
    expect(fields.length).toBeGreaterThanOrEqual(5);
    expect(
      pin.compareDocumentPosition(fields[fields.length - 1]!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("reads Custom for offsets set another way", () => {
    mount(
      pageOf({
        base: {
          [BASE_BREAKPOINT]: {
            position: {
              type: "absolute",
              inset: { blockEnd: "12px", inlineEnd: "0" },
            },
          },
        },
      })
    );
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    expect(pin.parentElement?.textContent).toContain("Custom");
    expect(
      within(pin)
        .getAllByRole("radio")
        .some(each => each.getAttribute("aria-checked") === "true")
    ).toBe(false);
  });
});

describe("Absolute in a block style", () => {
  /** The Text's own block style, edited on its own, with no parent. */
  function mountLook(styles: Record<string, unknown>) {
    const look = {
      id: "look:core/text:badge",
      slug: "text-badge",
      label: "Badge",
      orderIndex: 0,
      blockType: "core/text",
      styles: { base: { [BASE_BREAKPOINT]: styles } },
    };
    const page = pageOf();
    const writeStyles = vi.fn(async () => undefined as string | undefined);
    const applyAll = vi.fn(() => page);
    const stand = {
      document: page,
      selectedId: null,
      selection: { ids: [], primary: null },
      applyAll,
      apply: applyAll,
      select: vi.fn(),
      undo: vi.fn(),
      redo: vi.fn(),
      canUndo: false,
      canRedo: false,
      undoDepth: 0,
      lockRefusalFor: () => undefined,
      composed: () => undefined,
    } as unknown as EditorState;
    render(
      <InspectorPanel
        editor={stand}
        breakpoints={BREAKPOINTS}
        breakpoint={BASE_BREAKPOINT}
        classLibrary={[look] as never}
        sharedStyles={{ mayChange: true, writeStyles: writeStyles as never }}
        lookEditing={{
          look: { id: look.id, blockType: "core/text" },
          onExit: vi.fn(),
        }}
      />
    );
    const header = document.querySelector<HTMLElement>(
      '[data-section="position"] [data-slot="accordion-trigger"]'
    );
    if (header !== null && header.getAttribute("aria-expanded") !== "true") {
      fireEvent.click(header);
    }
    return { writeStyles, applyAll };
  }

  it("says a parent becomes the frame only if it is positioned", () => {
    mountLook({ position: { type: "absolute" } });
    expect(
      group().querySelector('[data-position-frame="shared"]')?.textContent
    ).toBe("The block's parent becomes its frame only if it is positioned.");
  });

  it("changes no parent when Absolute is chosen there", () => {
    const { writeStyles, applyAll } = mountLook({});
    chooseScheme("Absolute");
    // The style is written; no block on any page is.
    expect(writeStyles).toHaveBeenCalledTimes(1);
    expect(applyAll).not.toHaveBeenCalled();
    expect(group().querySelector('[data-position-frame=""]')).toBeNull();
  });
});
