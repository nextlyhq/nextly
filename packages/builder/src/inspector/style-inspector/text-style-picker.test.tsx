// @vitest-environment jsdom

/**
 * The Style tab's "Text style" picker, at the top of its Text section, and
 * the words a block's own typography says over the text style it wears,
 * driven through the inspector against a real editor's shape.
 *
 * @module text-style-picker.test
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  MAX_CLASSES_PER_NODE,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type NamedClass,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { EditorState } from "../../store/editor-state";
import type { DesignTab } from "../../panels/design/tokens-studio";
import { SAVE_AS_DRAWN_WAIT_MS } from "../../panels/design/shared-style-save-dialog";
import type { ClassListEdit } from "../../styles/block-style-actions";
import {
  StyleGuideHost,
  useStyleGuide,
} from "../../style-guide/style-guide-state";
import { InspectorPanel } from "../inspector-panel";
import { describeProvenance } from "./style-inspector-panel";
import { textStyleEntries } from "./text-style-picker";
import type { SharedStylesHost } from "./style-target";

afterEach(() => {
  cleanup();
  clearBlocks();
});

beforeAll(() => {
  // Radix measures and scrolls; jsdom provides neither.
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

const base = (values: Record<string, unknown>): NodeStyles =>
  ({ base: { [BASE_BREAKPOINT]: values } }) as unknown as NodeStyles;

const eyebrow: NamedClass = {
  id: "t-eyebrow",
  slug: "eyebrow",
  label: "Eyebrow",
  orderIndex: 3,
  role: "text",
  styles: base({
    fontSize: "12px",
    lineHeight: 1.4,
    fontWeight: 600,
    letterSpacing: "0.08em",
    textTransform: "uppercase",
  }),
};
const display: NamedClass = {
  id: "t-display",
  slug: "display",
  label: "Display",
  orderIndex: 2,
  role: "text",
  styles: base({ fontSize: "56px", lineHeight: 1.05, fontWeight: 700 }),
};
const card: NamedClass = {
  id: "c-card",
  slug: "card",
  label: "Card",
  orderIndex: 0,
  styles: base({ opacity: 0.5 }),
};

function editorFor(
  document: BlockDocument
): EditorState & { applyAll: ReturnType<typeof vi.fn> } {
  return {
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
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState & { applyAll: ReturnType<typeof vi.fn> };
}

/** The inspector's Style tab over a block wearing `classes`. */
function mount(
  options: {
    classes?: string[];
    styles?: NodeStyles;
    locked?: boolean;
    library?: readonly NamedClass[];
    /** The site's class write, lent for making a text style here. */
    editClasses?: (edit: ClassListEdit) => Promise<string | undefined>;
    mayChange?: boolean;
    /** Design opened at a tab, as the shell does. */
    showTab?: (tab: DesignTab) => void;
  } = {}
) {
  registerBlocks(
    [
      {
        name: "acme/text",
        version: 1,
        description: "Some text.",
        example: { props: {} },
        editor: { label: "Text" },
        props: { text: { type: "text" } },
        supports: { typography: true, effects: true },
        render: () => null,
      },
    ] as never,
    { source: "text-style-picker-test" }
  );
  const document = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "a",
        type: "acme/text",
        version: 1,
        props: {},
        ...(options.classes === undefined ? {} : { classes: options.classes }),
        ...(options.styles === undefined ? {} : { styles: options.styles }),
        ...(options.locked === true ? { locked: true } : {}),
      },
    ] as BlockNode[],
  } as BlockDocument;
  const editor = editorFor(document);
  render(
    <StyleGuideHost showTab={options.showTab ?? (() => undefined)}>
      <AskedItem />
      <LibraryHost initial={options.library ?? [card, display, eyebrow]}>
        {library => (
          <InspectorPanel
            editor={editor}
            classLibrary={library}
            sharedStyles={{
              mayChange: options.mayChange ?? true,
              writeStyles: vi.fn(
                async () => undefined
              ) as unknown as SharedStylesHost["writeStyles"],
              ...(options.editClasses === undefined
                ? {}
                : { editClasses: options.editClasses }),
            }}
          />
        )}
      </LibraryHost>
    </StyleGuideHost>
  );
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
  const header = globalThis.document.querySelector(
    '[data-section="typography"] [data-slot="accordion-trigger"]'
  );
  if (header === null) throw new Error("no Text section");
  if (header.getAttribute("aria-expanded") !== "true") fireEvent.click(header);
  return editor;
}

/** Stores a new class library, as the host's stored list reaching the panel. */
let storeLibrary: (library: readonly NamedClass[]) => void = () => undefined;

/** The class library the panel is drawn with, changed by `storeLibrary`. */
function LibraryHost({
  initial,
  children,
}: {
  initial: readonly NamedClass[];
  children: (library: readonly NamedClass[]) => React.JSX.Element;
}): React.JSX.Element {
  const [library, setLibrary] = React.useState(initial);
  storeLibrary = setLibrary;
  return children(library);
}

/** The item Design is asked to open, as the style guide's state holds it. */
function AskedItem(): React.JSX.Element {
  const { request } = useStyleGuide();
  return (
    <output data-testid="asked">
      {request === undefined ? "" : JSON.stringify(request.item)}
    </output>
  );
}

const asked = (): string => screen.getByTestId("asked").textContent ?? "";

/** The picker's button, named with what the block wears. */
const picker = () => screen.getByRole("button", { name: /^Text style, / });

/** Open the picker's list, as a pointer press does. */
function openPicker(): HTMLElement {
  fireEvent.pointerDown(picker(), { button: 0, ctrlKey: false });
  return screen.getByRole("menu");
}

describe("the Text style picker", () => {
  it("sits at the top of the Text section, saying the block wears none", () => {
    mount();
    const section = picker().closest("[data-section]");
    expect(section?.getAttribute("data-section")).toBe("typography");
    expect(picker().getAttribute("aria-label")).toBe("Text style, None");
  });

  it("lists the site's text styles with a preview each, and no shared style", () => {
    mount();
    const menu = openPicker();
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items.map(item => item.getAttribute("data-text-style"))).toEqual([
      "",
      "t-display",
      "t-eyebrow",
    ]);
    const sample = within(items[2] as HTMLElement).getByText(
      "The quick survey"
    );
    expect(sample.style.textTransform).toBe("uppercase");
    expect(sample.style.letterSpacing).toBe("0.08em");
    expect(within(menu).queryByText("Card")).toBeNull();
  });

  it("gives the block the one text style picked, beside its other classes", () => {
    const editor = mount({ classes: ["c-card"] });
    fireEvent.click(
      within(openPicker()).getByRole("menuitemradio", { name: /^Eyebrow/ })
    );
    expect(editor.applyAll).toHaveBeenCalledWith([
      { kind: "update", id: "a", patch: { classes: ["c-card", "t-eyebrow"] } },
    ]);
  });

  it("replaces the one the block wears, and None takes it off", () => {
    const editor = mount({ classes: ["t-eyebrow"] });
    expect(picker().getAttribute("aria-label")).toBe("Text style, Eyebrow");
    fireEvent.click(
      within(openPicker()).getByRole("menuitemradio", { name: /^Display/ })
    );
    expect(editor.applyAll).toHaveBeenLastCalledWith([
      { kind: "update", id: "a", patch: { classes: ["t-display"] } },
    ]);
    fireEvent.click(
      within(openPicker()).getByRole("menuitemradio", { name: /^None/ })
    );
    expect(editor.applyAll).toHaveBeenLastCalledWith([
      { kind: "update", id: "a", patch: {}, unset: ["classes"] },
    ]);
  });

  it("is held while the block's design is", () => {
    mount({ locked: true });
    expect(picker().matches(":disabled")).toBe(true);
  });

  it("says where text styles are made when the site has none", () => {
    mount({ library: [card] });
    expect(screen.queryByRole("button", { name: /^Text style, / })).toBeNull();
    expect(screen.getByText(/No text styles yet/)).toBeDefined();
  });

  it("keeps a worn text style out of the shared styles the bar lists", () => {
    mount({ classes: ["t-eyebrow"] });
    const bar = screen.getByRole("region", { name: "What you're editing" });
    fireEvent.pointerDown(
      within(bar).getByRole("button", { name: /^Editing: / }),
      { button: 0, ctrlKey: false }
    );
    const menu = screen.getByRole("menu");
    expect(within(menu).queryByText("Eyebrow")).toBeNull();
    // Wearing a text style leaves the block free to wear a shared style.
    const apply = within(menu).getByRole("menuitem", {
      name: /^Apply a shared style…/,
    });
    expect(apply.getAttribute("aria-disabled")).not.toBe("true");
  });
});

describe("a block's own value over its text style", () => {
  it('says "Changed from Eyebrow", and Reset shows the text style\'s value again', () => {
    const editor = mount({
      classes: ["t-eyebrow"],
      styles: base({ fontSize: "20px" }),
    });
    const line = document.querySelector('[data-shared-line="override"]');
    expect(line?.querySelector("[data-shared-line-text]")?.textContent).toBe(
      "Changed from Eyebrow"
    );
    fireEvent.click(
      within(line as HTMLElement).getByRole("button", {
        name: /^Reset .* on this block, showing Eyebrow's value/,
      })
    );
    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]).toEqual({
      kind: "update",
      id: "a",
      patch: {},
      unset: ["styles"],
    });
  });

  it("says nothing over a value the text style leaves alone", () => {
    mount({ classes: ["t-eyebrow"], styles: base({ opacity: 0.4 }) });
    expect(document.querySelector('[data-shared-line="override"]')).toBeNull();
  });
});

describe("where a value came from", () => {
  const editing = {
    nodeId: "a",
    blockType: "acme/text",
    state: "base" as never,
    breakpoint: BASE_BREAKPOINT,
    labelOf: (id: string) => id,
    sharedStyleName: (slug: string) =>
      slug === "eyebrow" ? "Eyebrow" : undefined,
  };
  const entry = {
    property: "font-size",
    value: "12px",
    state: "base",
    breakpoint: BASE_BREAKPOINT,
  } as never;

  it('names a text style as one: "From text style: Eyebrow"', () => {
    const said = describeProvenance(
      {
        kind: "inherited",
        entry,
        from: { kind: "class", id: "t-eyebrow", slug: "eyebrow", role: "text" },
      } as never,
      editing as never
    );
    expect(said?.text).toBe("From text style: Eyebrow");
    // "Text style" on the tag, which one in its whole source.
    expect(said?.kind === "inherited" && said.source).toBe("Text style");
    expect(said?.kind === "inherited" && said.full).toBe(
      "Comes from text style: Eyebrow"
    );
  });

  it("still names a shared style by its name alone", () => {
    expect(
      describeProvenance(
        {
          kind: "inherited",
          entry,
          from: { kind: "class", id: "c-card", slug: "card" },
        } as never,
        { ...editing, sharedStyleName: () => "Card" } as never
      )?.text
    ).toBe("From Card");
  });
});

describe("a text style made from the block", () => {
  /** A class write that applies the edit to `library`, keeping what it made. */
  function writer(library: readonly NamedClass[]) {
    const stored: { classes?: readonly NamedClass[] } = {};
    const editClasses = vi.fn(async (edit: ClassListEdit) => {
      const answer = edit(library);
      if ("reason" in answer) return answer.reason;
      stored.classes = answer.classes;
      storeLibrary(answer.classes);
      return undefined;
    });
    return { editClasses, stored };
  }

  const LOOK = {
    fontFamily: "Georgia, serif",
    fontSize: "40px",
    lineHeight: 1.2,
    fontWeight: 700,
    textTransform: "uppercase",
    letterSpacing: "0.1em",
  };

  it("is offered last in the picker's menu", () => {
    const { editClasses } = writer([card, display, eyebrow]);
    mount({ editClasses });
    const menu = openPicker();
    const items = [...menu.querySelectorAll('[role^="menuitem"]')];
    expect(items.at(-1)?.textContent).toBe("Create text style from this block");
  });

  it("holds the block's look, is worn in place of it, and opens in Design › Text", async () => {
    const { editClasses, stored } = writer([card, display, eyebrow]);
    const showTab = vi.fn();
    const editor = mount({
      editClasses,
      showTab,
      classes: ["c-card"],
      styles: {
        base: {
          [BASE_BREAKPOINT]: { ...LOOK, opacity: 0.5 },
          mobile: { fontSize: "28px" },
        },
      } as unknown as NodeStyles,
    });
    const item = within(openPicker()).getByRole("menuitem", {
      name: "Create text style from this block",
    });
    await act(async () => {
      fireEvent.click(item);
    });
    expect(editClasses).toHaveBeenCalledTimes(1);
    const made = stored.classes?.at(-1);
    expect(made?.label).toBe("Text text");
    expect(made?.role).toBe("text");
    expect(made?.styles).toEqual({
      base: { [BASE_BREAKPOINT]: LOOK, mobile: { fontSize: "28px" } },
    });
    expect(editor.applyAll).toHaveBeenLastCalledWith([
      {
        kind: "update",
        id: "a",
        patch: {
          classes: ["c-card", made?.id],
          styles: { base: { [BASE_BREAKPOINT]: { opacity: 0.5 } } },
        },
      },
    ]);
    expect(showTab).toHaveBeenCalledWith("type");
    // With the fold its Design group is kept under, which opens to show it.
    expect(asked()).toBe(
      JSON.stringify({ kind: "text-style", id: made?.id, fold: "text-styles" })
    );
  });

  it("is offered on a site with no text styles yet, the picker saying None", () => {
    const { editClasses } = writer([card]);
    mount({ editClasses, library: [card] });
    expect(picker().getAttribute("aria-label")).toBe("Text style, None");
    expect(
      within(openPicker()).getByRole("menuitem", {
        name: "Create text style from this block",
      })
    ).toBeDefined();
  });

  it("is not offered to an author who may not change the site's design", () => {
    const { editClasses } = writer([card, display, eyebrow]);
    mount({ editClasses, mayChange: false });
    expect(
      within(openPicker()).queryByRole("menuitem", {
        name: "Create text style from this block",
      })
    ).toBeNull();
  });

  it("says why when the site refuses it, and wears nothing", async () => {
    const editClasses = vi.fn(
      async () => "The site's styles could not be saved."
    );
    const editor = mount({ editClasses });
    const item = within(openPicker()).getByRole("menuitem", {
      name: "Create text style from this block",
    });
    await act(async () => {
      fireEvent.click(item);
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "The site's styles could not be saved."
    );
    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(asked()).toBe("");
  });
});

describe("a text style made from a block the canvas never draws", () => {
  it("leaves the block as it was and says the style was saved", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // Stored, but the library the panel draws from never gains it.
      const editClasses = vi.fn(async (edit: ClassListEdit) => {
        const answer = edit([card, display, eyebrow]);
        return "reason" in answer ? answer.reason : undefined;
      });
      const editor = mount({
        editClasses,
        styles: base({ fontSize: "40px" }),
      });
      const item = within(openPicker()).getByRole("menuitem", {
        name: "Create text style from this block",
      });
      await act(async () => {
        fireEvent.click(item);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SAVE_AS_DRAWN_WAIT_MS + 100);
      });
      expect(editClasses).toHaveBeenCalledTimes(1);
      expect(editor.applyAll).not.toHaveBeenCalled();
      expect(screen.getByRole("alert").textContent).toBe(
        "Text text was saved, but this block could not be changed to use it."
      );
      expect(asked()).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a text style made from a block changed while it is saved", () => {
  it("wears nothing where the block's own value was taken off meanwhile", async () => {
    let editor: ReturnType<typeof mount> | undefined;
    const editClasses = vi.fn(async (edit: ClassListEdit) => {
      const answer = edit([card, display, eyebrow]);
      if ("reason" in answer) return answer.reason;
      // The author resets the block's size while the style is saved.
      if (editor !== undefined) {
        const page = editor.document;
        editor.document = {
          ...page,
          nodes: page.nodes.map(node => ({
            ...node,
            styles: base({ fontWeight: 700 }),
          })),
        } as typeof page;
      }
      storeLibrary(answer.classes);
      return undefined;
    });
    editor = mount({
      editClasses,
      styles: base({ fontSize: "48px", fontWeight: 700 }),
    });
    const item = within(openPicker()).getByRole("menuitem", {
      name: "Create text style from this block",
    });
    await act(async () => {
      fireEvent.click(item);
    });
    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(
      /was saved, but this block could not be changed to use it/
    );
  });

  it("wears nothing where another text style was picked meanwhile", async () => {
    let editor: ReturnType<typeof mount> | undefined;
    const editClasses = vi.fn(async (edit: ClassListEdit) => {
      const answer = edit([card, display, eyebrow]);
      if ("reason" in answer) return answer.reason;
      // The author picks None while the style is saved.
      if (editor !== undefined) {
        const page = editor.document;
        editor.document = {
          ...page,
          nodes: page.nodes.map(({ classes: _worn, ...node }) => node),
        } as typeof page;
      }
      storeLibrary(answer.classes);
      return undefined;
    });
    editor = mount({
      editClasses,
      classes: ["t-display"],
      styles: base({ fontSize: "48px" }),
    });
    const item = within(openPicker()).getByRole("menuitem", {
      name: "Create text style from this block",
    });
    await act(async () => {
      fireEvent.click(item);
    });
    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(
      /was saved, but this block could not be changed to use it/
    );
  });

  it("keeps the block's own value a shared style gained meanwhile would win over", async () => {
    const editClasses = vi.fn(async (edit: ClassListEdit) => {
      const answer = edit([card, display, eyebrow]);
      if ("reason" in answer) return answer.reason;
      // Card gains a font size while the style is saved.
      storeLibrary(
        answer.classes.map(entry =>
          entry.id === "c-card"
            ? { ...entry, styles: base({ opacity: 0.5, fontSize: "16px" }) }
            : entry
        )
      );
      return undefined;
    });
    const editor = mount({
      editClasses,
      classes: ["c-card"],
      styles: base({ fontSize: "48px", fontWeight: 700 }),
    });
    const item = within(openPicker()).getByRole("menuitem", {
      name: "Create text style from this block",
    });
    await act(async () => {
      fireEvent.click(item);
    });
    const ops = editor.applyAll.mock.lastCall?.[0] as
      | { patch: { styles?: NodeStyles } }[]
      | undefined;
    expect(ops?.[0]?.patch.styles).toEqual(base({ fontSize: "48px" }));
  });
});

describe("a text style made from a block that can't wear one more class", () => {
  it("is refused before anything is written", async () => {
    const editClasses = vi.fn(async () => undefined);
    const filler = Array.from(
      { length: MAX_CLASSES_PER_NODE },
      (_, index) => `x-${index}`
    );
    const editor = mount({ editClasses, classes: filler });
    const item = within(openPicker()).getByRole("menuitem", {
      name: "Create text style from this block",
    });
    await act(async () => {
      fireEvent.click(item);
    });
    expect(editClasses).not.toHaveBeenCalled();
    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(/as many styles/);
  });
});

describe("the tag of the text style a block wears", () => {
  it("opens that text style in Design › Text", () => {
    const showTab = vi.fn();
    mount({ classes: ["t-eyebrow"], showTab });
    fireEvent.click(
      screen.getByRole("button", { name: "Edit Eyebrow in Design › Text" })
    );
    expect(showTab).toHaveBeenCalledWith("type");
    expect(asked()).toBe(
      JSON.stringify({
        kind: "text-style",
        id: "t-eyebrow",
        fold: "text-styles",
      })
    );
  });

  it("is not drawn while the block wears none", () => {
    mount();
    expect(
      screen.queryByRole("button", { name: /^Edit .* in Design/ })
    ).toBeNull();
  });
});

describe("Text style as Find a setting finds it", () => {
  const text = { key: "typography", label: "Text" };
  const heading = {
    id: "h",
    type: "core/heading",
    version: 1,
    props: {},
  } as unknown as BlockNode;

  it("is listed in the Text section by its name and the site's text styles", () => {
    const [entry, ...rest] = textStyleEntries(
      heading,
      [eyebrow, display, card],
      text,
      false
    );
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({
      tab: "style",
      section: "typography",
      label: "Text style",
      set: false,
    });
    // Text styles only: a shared style that is not one is not a choice.
    expect([...(entry?.options ?? [])].sort()).toEqual(["Display", "Eyebrow"]);
    expect(
      textStyleEntries(
        { ...heading, classes: ["t-eyebrow"] },
        [eyebrow],
        text,
        false
      )[0]?.set
    ).toBe(true);
  });

  it("is not listed where the picker isn't drawn", () => {
    // A shared style wears no text style.
    expect(textStyleEntries(heading, [eyebrow], text, true)).toEqual([]);
    // The library unread.
    expect(textStyleEntries(heading, undefined, text, false)).toEqual([]);
    // No Text section drawn.
    expect(textStyleEntries(heading, [eyebrow], undefined, false)).toEqual([]);
  });
});
