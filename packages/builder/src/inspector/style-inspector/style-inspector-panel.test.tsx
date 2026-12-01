// @vitest-environment jsdom

/**
 * The Style tab, driven through a host that renders it against a real editor.
 *
 * `style-inspector.ts` decides which sections a block offers and what each
 * property carries, and asserts that without a DOM. What is only true HERE is
 * the wiring: that a control shows the stored value, that an edit reaches
 * `editor.applyAll` as the op the store owns, that an emptied field CLEARS rather
 * than writing an empty value, and that a refusal is shown rather than
 * swallowed.
 *
 * @module style-inspector-panel.test
 */
import {
  BASE_BREAKPOINT,
  breakpointContexts,
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type BreakpointSet,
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

import type { EditorState } from "../../editor-state";
import { applyOps, type BuilderOp } from "../../ops";
import { NoticeSinkProvider } from "../../shell/builder-notices";
import { FocalFrame } from "./focal-frame";
import { InspectorPanel } from "../inspector-panel";
import {
  breakpointLabel,
  describedWithUnit,
  describeProvenance,
  StyleInspectorPanel,
} from "./style-inspector-panel";
import { SettingsFilterProvider, StyleReportContext } from "../settings-filter";
import { keywordLabel } from "./style-keyword-labels";
import type { SharedStylesHost } from "./style-target";
import type { StylePolicy } from "../../styles/style-values";

/**
 * What a field's tooltip says, as an author hovering it reads it: what the
 * control does in words, then what it writes.
 */
async function hintOf(label: string): Promise<string> {
  const field = screen.getByText(label).closest(".nx-inspector__field");
  if (field === null) throw new Error(`no field for ${label}`);
  fireEvent.pointerMove(field);
  const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
  return tip.textContent ?? "";
}

/**
 * Open a section of the panel unless it is open already: sections fold on
 * their own, and one holding a value, or the first, starts open.
 */
function openSection(name: RegExp): void {
  const header = screen.getByRole("button", { name });
  if (header.getAttribute("aria-expanded") !== "true") fireEvent.click(header);
}

afterEach(() => {
  cleanup();
  clearBlocks();
});

beforeAll(() => {
  // Radix measures and scrolls; jsdom provides neither, and a missing one
  // throws during render rather than failing an assertion.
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

function register(
  supports: Record<string, boolean | Record<string, boolean>>,
  variations?: readonly { name: string; label?: string; isDefault?: boolean }[]
): void {
  registerBlocks(
    [
      {
        name: "acme/box",
        version: 1,
        description: "A box.",
        example: { props: {} },
        editor: {
          label: "Box",
          ...(variations === undefined ? {} : { variations }),
        },
        props: { text: { type: "text" } },
        supports,
        render: () => null,
      },
    ] as never,
    { source: "style-inspector-panel-test" }
  );
}

function documentOf(styles?: NodeStyles): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "a",
        type: "acme/box",
        version: 1,
        props: {},
        // OMITTED rather than set to `undefined` when there are no styles. A
        // node holding `undefined` is not a document the product can produce —
        // it will not serialise — and the op layer refuses to edit one, so a
        // fixture carrying the key made the unstyled case unusable for any
        // assertion that applies an op.
        ...(styles === undefined ? {} : { styles }),
      },
    ] as BlockNode[],
  } as BlockDocument;
}

function editorFor(
  document: BlockDocument,
  selectedId: string | null = "a"
): EditorState & { applyAll: ReturnType<typeof vi.fn> } {
  return {
    document,
    selectedId,
    selection: {
      ids: selectedId === null ? [] : [selectedId],
      primary: selectedId,
    },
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

function mount(
  supports: Record<string, boolean | Record<string, boolean>>,
  styles?: NodeStyles,
  policy?: StylePolicy
) {
  register(supports);
  const editor = editorFor(documentOf(styles));
  render(
    <StyleInspectorPanel
      editor={editor}
      {...(policy === undefined ? {} : { policy })}
    />
  );
  return editor;
}

/**
 * Add a property from "CSS properties"' "+ Add CSS property", as an author
 * does: the section opened, the list opened, the property chosen by its CSS
 * name.
 */
function reveal(cssName: string): void {
  const section = screen.getByRole("button", { name: /^CSS properties/ });
  if (section.getAttribute("aria-expanded") === "false") {
    fireEvent.click(section);
  }
  fireEvent.click(screen.getByRole("button", { name: "+ Add CSS property" }));
  fireEvent.click(
    screen.getByRole("option", { name: new RegExp(`^${cssName} `) })
  );
}

/** The fields of one property, scoped so two properties sharing a side name do not collide. */
function fieldsOf(property: string) {
  return within(propertyRow(property) as HTMLElement);
}

/**
 * A property's row, its section opened first where it is closed: a block
 * with a size opens "Inside its parent", the tab's first, before Size.
 */
function propertyRow(property: string): HTMLElement | null {
  const row = () =>
    document.querySelector<HTMLElement>(`[data-property="${property}"]`);
  if (row() !== null) return row();
  for (const header of document.querySelectorAll<HTMLElement>(
    '[data-section] [data-slot="accordion-trigger"][aria-expanded="false"]'
  )) {
    fireEvent.click(header);
    if (row() !== null) return row();
  }
  return row();
}

/**
 * A container's layout drawn as its raw rows. Arrange draws a container's
 * Display, Direction and Justify in plain words, and leaves them to the raw
 * rows only while it reads "Arrange: Custom": a baseline alignment has no
 * 3×3 point, and a flow-root display no plain choice.
 */
const RAW_LAYOUT = { alignItems: "baseline" } as const;
const CUSTOM_DISPLAY = {
  base: { [BASE_BREAKPOINT]: { display: "flow-root" } },
} as NodeStyles;

describe("the Style tab beside Content", () => {
  it("offers both tabs and shows Content first", () => {
    register({ effects: true });
    render(<InspectorPanel editor={editorFor(documentOf())} />);

    expect(screen.getByRole("tab", { name: "Content" })).toHaveProperty(
      "ariaSelected",
      "true"
    );
    expect(screen.getByRole("tab", { name: "Style" })).toHaveProperty(
      "ariaSelected",
      "false"
    );
    // The content half is still what it was: the block's props.
    expect(screen.getByLabelText("Text")).toBeDefined();
  });

  it("shows the style sections once the Style tab is chosen", () => {
    register({ effects: true });
    render(<InspectorPanel editor={editorFor(documentOf())} />);

    // `mouseDown` rather than `click`: the trigger activates on pointer-down,
    // and a synthetic click leaves it unselected — which would let every
    // assertion below run against the Content tab.
    const style = screen.getByRole("tab", { name: "Style" });
    fireEvent.mouseDown(style);

    expect(style.getAttribute("aria-selected")).toBe("true");
    // Queried by ROLE, which ignores the hidden panel: both panels are in the
    // DOM and the inactive one is hidden, so a query that read hidden nodes
    // would pass whether or not the tab ever changed.
    expect(screen.getByRole("button", { name: /Effects/ })).toBeDefined();
    expect(screen.getByRole("textbox", { name: "Opacity" })).toBeDefined();
  });

  it("offers no tabs at all when nothing is selected", () => {
    // A Style tab over no selection would offer somewhere to click that can
    // never show anything, and the entry's own fields are a left panel rather
    // than this region.
    register({ effects: true });
    render(<InspectorPanel editor={editorFor(documentOf(), null)} />);

    expect(screen.queryByRole("tab", { name: "Style" })).toBeNull();
    expect(
      document.querySelector('[data-empty="no-selection"]')
    ).not.toBeNull();
  });
});

describe("when there is nothing to style", () => {
  it("says to select a block, rather than rendering an empty panel", () => {
    /*
     * Not covered by the wrapper's own no-selection case: that one renders
     * `InspectorPanel`, which shows the document's own settings. This panel
     * says "style", and draws alone, so it says what to do.
     */
    register({ spacing: true });
    const { container } = render(
      <StyleInspectorPanel editor={editorFor(documentOf(), null)} />
    );
    expect(
      container.querySelector('[data-empty="no-selection"]')
    ).not.toBeNull();
    expect(screen.getByText(/select a block to style it/i)).toBeDefined();
  });
});

describe("the shared style target", () => {
  const card = {
    id: "c-card",
    slug: "card",
    label: "Card",
    orderIndex: 1,
    styles: { base: { [BASE_BREAKPOINT]: { opacity: 0.5 } } } as NodeStyles,
  };
  const hero = { id: "c-hero", slug: "hero", orderIndex: 0, styles: {} };
  const promo = { id: "c-promo", slug: "promo", orderIndex: 2, styles: {} };

  /** The inspector's Style tab, a block wearing `classes`, and a host. */
  function mountTarget(
    options: {
      classes?: string[];
      styles?: NodeStyles;
      library?: (typeof card | typeof hero)[];
      mayChange?: boolean;
      /** The block locked, which holds its design as contentOnly does. */
      locked?: boolean;
      writeStyles?: (
        classId: string,
        change: never
      ) => Promise<string | undefined>;
      usage?: NonNullable<SharedStylesHost["usage"]>;
      supports?: Record<string, boolean>;
      /** Where a refusal that outlives its field is raised. */
      raise?: (message: string) => void;
      /** The site's breakpoints, which Detach weighs. */
      breakpoints?: BreakpointSet;
      /** The block's variations, its own look among them. */
      variations?: readonly {
        name: string;
        label?: string;
        isDefault?: boolean;
      }[];
    } = {}
  ) {
    register(options.supports ?? { effects: true }, options.variations);
    const document = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "a",
          type: "acme/box",
          version: 1,
          props: {},
          ...(options.classes === undefined
            ? {}
            : { classes: options.classes }),
          ...(options.styles === undefined ? {} : { styles: options.styles }),
          ...(options.locked === true ? { locked: true } : {}),
        },
      ] as BlockNode[],
    } as BlockDocument;
    const editor = editorFor(document);
    const writeStyles = vi.fn(
      options.writeStyles ?? (async () => undefined as string | undefined)
    );
    const panelFor = (current: EditorState) => (
      <InspectorPanel
        editor={current}
        {...(options.breakpoints === undefined
          ? {}
          : { breakpoints: options.breakpoints })}
        classLibrary={options.library ?? [hero, card, promo]}
        sharedStyles={{
          mayChange: options.mayChange ?? true,
          writeStyles:
            writeStyles as unknown as SharedStylesHost["writeStyles"],
          pageBlocks: { counts: new Map([["c-card", 3]]), complete: true },
          ...(options.usage === undefined ? {} : { usage: options.usage }),
        }}
      />
    );
    const tree = (current: EditorState) =>
      options.raise === undefined ? (
        panelFor(current)
      ) : (
        <NoticeSinkProvider raise={options.raise}>
          {panelFor(current)}
        </NoticeSinkProvider>
      );
    const view = render(tree(editor));
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    /** The block as an edit made meanwhile leaves it, drawn again. */
    const withStyles = (styles: NodeStyles) => {
      const next = editorFor({
        ...document,
        nodes: [{ ...document.nodes[0], styles } as BlockNode],
      });
      view.rerender(tree(next));
      return next;
    };
    return { editor, writeStyles, withStyles };
  }

  /**
   * What the first write to Card stores, over the styles it started from: a
   * change applied to them, or a whole envelope.
   */
  function writtenTo(
    writeStyles: ReturnType<typeof vi.fn>,
    from: NodeStyles
  ): unknown {
    const [id, change] = writeStyles.mock.calls[0] ?? [];
    expect(id).toBe("c-card");
    if (typeof change !== "function") return change;
    const out = (
      change as (styles: NodeStyles) => { kind: string; styles?: NodeStyles }
    )(from);
    return out.kind === "write" ? out.styles : from;
  }

  /**
   * A host that stores Card's styles as the site does: one write at a time,
   * each answered when the test says, each applied to what the last one left.
   */
  function queuedHost() {
    let stored: NodeStyles = card.styles;
    const pending: (() => void)[] = [];
    const writeStyles = (_id: string, change: unknown) =>
      new Promise<string | undefined>(resolve => {
        pending.push(() => {
          if (typeof change === "function") {
            const out = (
              change as (styles: NodeStyles) => {
                kind: string;
                styles?: NodeStyles;
              }
            )(stored);
            if (out.kind === "write" && out.styles !== undefined)
              stored = out.styles;
          } else {
            stored = change as NodeStyles;
          }
          resolve(undefined);
        });
      });
    return {
      writeStyles,
      stored: () => stored,
      settle: async () => {
        while (pending.length > 0) {
          await act(async () => {
            pending.shift()?.();
          });
        }
      },
    };
  }

  const bar = () => screen.getByRole("region", { name: "What you're editing" });
  /** The target chip: the one menu button that says what an edit changes. */
  const targetChip = () =>
    within(bar()).getByRole("button", { name: /^Editing: / });
  /** Open the target chip's menu, as a pointer press does. */
  const openTargetMenu = (): HTMLElement => {
    fireEvent.pointerDown(targetChip(), { button: 0, ctrlKey: false });
    return screen.getByRole("menu");
  };
  /** A target in the open menu; jsdom joins its words with no space. */
  const targetItem = (name: string) =>
    within(screen.getByRole("menu")).getByRole("menuitemradio", {
      name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
    });
  /** Make a target of a worn style (or "This block") from the chip's menu. */
  const chooseTarget = (name: string): void => {
    openTargetMenu();
    fireEvent.click(targetItem(name));
  };

  it("lists every shared style a block wears, in library order, after This block", () => {
    mountTarget({ classes: ["c-promo", "c-card", "c-hero"] });
    const menu = openTargetMenu();
    const targets = within(menu).getAllByRole("menuitemradio");
    expect(
      targets.map(
        item =>
          item.querySelector(".nx-editing-bar__item-words > span")?.textContent
      )
    ).toEqual(["● This block", "◆ hero", "◆ Card", "◆ promo"]);
    expect(targetItem("This block").getAttribute("aria-checked")).toBe("true");
    // Each style says the class the page carries.
    expect(targetItem("Card").textContent).toContain(".nx-c-card");
  });

  it("makes a worn style the target: named green, with its reach, and announced", async () => {
    const usage = vi.fn(async () => ({
      whole: false,
      mayLock: false,
      styles: new Map([
        [
          "c-card",
          {
            documents: 5,
            byKind: { pages: 4, components: 1, patterns: 0, layouts: 0 },
            complete: false,
          },
        ],
      ]),
    }));
    mountTarget({ classes: ["c-card"], usage });
    const device = bar().querySelector("[data-edit-device]")?.textContent;
    chooseTarget("Card");

    expect(targetChip().getAttribute("aria-label")).toBe(
      "Editing: shared style Card"
    );
    expect(targetChip().dataset.tone).toBe("shared");
    expect(targetChip().title).toBe("Shared style Card, .nx-c-card");
    expect(
      await within(bar()).findByText(
        "Shared style · 3 blocks on this page · on at least 4 pages and 1 component. Changes here change all of them."
      )
    ).toBeDefined();
    expect(within(bar()).getByRole("status").textContent).toBe(
      "Now editing shared style Card"
    );
    // The device and the state stay the canvas's own.
    expect(bar().querySelector("[data-edit-device]")?.textContent).toBe(device);
    expect(bar().querySelector("[data-edit-state]")?.textContent).toBe(
      "Normal"
    );
  });

  it("holds the worn styles while the block's design is held, and every field with them", () => {
    // A locked or contentOnly block's design is fixed on this page. Editing
    // the shared style it wears from here would change that design all the
    // same, so the menu says why it is held and the target stays the block.
    mountTarget({ classes: ["c-card"], locked: true });
    openTargetMenu();
    const card = targetItem("Card");
    expect(card.getAttribute("aria-disabled")).toBe("true");
    // Why, under its name, heard as part of it.
    expect(card.textContent).toMatch(
      /Locked: it can't be moved, deleted or edited/
    );

    // No write the menu offers: Save as and Apply held.
    const menu = within(screen.getByRole("menu"));
    expect(
      menu
        .getByRole("menuitem", { name: /^Save as shared style…/ })
        .getAttribute("aria-disabled")
    ).toBe("true");
    expect(
      menu
        .getByRole("menuitem", { name: /^Apply a shared style…/ })
        .getAttribute("aria-disabled")
    ).toBe("true");

    fireEvent.click(card);
    expect(targetChip().dataset.editTarget).toBe("block");
    expect(bar().textContent).not.toContain("Shared style ·");
    expect(
      (screen.getByLabelText("Opacity") as HTMLInputElement).matches(
        ":disabled"
      )
    ).toBe(true);
    expect(screen.queryByText(/Move to/)).toBeNull();
  });

  it("lets a worn style be chosen on a block nothing holds", () => {
    // The positive control for the hold above.
    mountTarget({ classes: ["c-card"] });
    openTargetMenu();
    expect(targetItem("Card").getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(targetItem("Card"));
    expect(targetChip().dataset.editTarget).toBe("shared");
  });

  it("returns to This block on Escape, and from the menu", () => {
    mountTarget({ classes: ["c-card"] });
    chooseTarget("Card");
    fireEvent.keyDown(targetChip(), { key: "Escape" });
    expect(targetChip().dataset.editTarget).toBe("block");
    expect(within(bar()).getByRole("status").textContent).toBe(
      "Now editing this block"
    );

    chooseTarget("Card");
    chooseTarget("This block");
    expect(targetChip().dataset.editTarget).toBe("block");
  });

  it("takes Escape only when it switches back, so the editor's own Escape stands down", () => {
    // The editor's Escape (select the parent block) skips a key already
    // answered, so the bar marks the one it answers and leaves the rest.
    mountTarget({ classes: ["c-card"] });
    chooseTarget("Card");
    expect(fireEvent.keyDown(targetChip(), { key: "Escape" })).toBe(false);
    expect(targetChip().dataset.editTarget).toBe("block");
    // Already on this block: nothing to answer, so the editor's Escape runs.
    expect(fireEvent.keyDown(targetChip(), { key: "Escape" })).toBe(true);
  });

  it("lets the target menu take Escape without leaving the shared target", async () => {
    mountTarget({ classes: ["c-card"] });
    chooseTarget("Card");
    openTargetMenu();
    const item = await screen.findByRole("menuitem", { name: /^Detach/ });
    fireEvent.keyDown(item, { key: "Escape" });
    await vi.waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    // The menu closed; the target is still the shared style.
    expect(targetChip().dataset.editTarget).toBe("shared");
  });

  it("shows the style's value and writes the style, never the block", async () => {
    const { editor, writeStyles } = mountTarget({ classes: ["c-card"] });
    chooseTarget("Card");
    const field = screen.getByRole("textbox", {
      name: "Opacity",
    }) as HTMLInputElement;
    expect(field.value).toBe("50");

    fireEvent.change(field, { target: { value: "80" } });
    fireEvent.blur(field);

    expect(writtenTo(writeStyles, card.styles)).toEqual({
      base: { [BASE_BREAKPOINT]: { opacity: 0.8 } },
    });
    expect(editor.applyAll).not.toHaveBeenCalled();
  });

  it("keeps both of two quick edits to the style, the second built on the first", async () => {
    const host = queuedHost();
    mountTarget({
      classes: ["c-card"],
      supports: { effects: true, spacing: true },
      writeStyles: host.writeStyles as never,
    });
    chooseTarget("Card");
    const side = fieldsOf("padding").getByLabelText("Block start");
    fireEvent.change(side, { target: { value: "12px" } });
    fireEvent.blur(side);
    // The second edit is made before the first has been stored and read back.
    openSection(/^Effects/);
    const opacity = screen.getByRole("textbox", { name: "Opacity" });
    fireEvent.change(opacity, { target: { value: "80" } });
    fireEvent.blur(opacity);

    await host.settle();

    expect(host.stored()).toEqual({
      base: {
        [BASE_BREAKPOINT]: { opacity: 0.8, padding: { blockStart: "12px" } },
      },
    });
  });

  it("stores a value changed and changed back before the first is read back", async () => {
    const host = queuedHost();
    mountTarget({
      classes: ["c-card"],
      writeStyles: host.writeStyles as never,
    });
    chooseTarget("Card");
    const field = screen.getByRole("textbox", { name: "Opacity" });
    fireEvent.change(field, { target: { value: "80" } });
    fireEvent.blur(field);
    // Back to the value the last read shows, before 0.8 has been stored.
    fireEvent.change(field, { target: { value: "50" } });
    fireEvent.blur(field);

    await host.settle();

    expect(host.stored()).toEqual({
      base: { [BASE_BREAKPOINT]: { opacity: 0.5 } },
    });
  });

  it("clears only the moved value from the block, as it stands once the style has it", async () => {
    let store: (refused: string | undefined) => void = () => {};
    const { withStyles } = mountTarget({
      classes: ["c-card"],
      supports: { effects: true, spacing: true },
      styles: { base: { [BASE_BREAKPOINT]: { opacity: 0.2 } } },
      writeStyles: () =>
        new Promise<string | undefined>(resolve => {
          store = resolve;
        }),
    });
    chooseTarget("Card");
    openSection(/^Effects/);
    fireEvent.click(
      screen.getByRole("button", { name: "Move Opacity to Card" })
    );
    // A local edit lands on another address while Card's write is in flight.
    const later = withStyles({
      base: {
        [BASE_BREAKPOINT]: { opacity: 0.2, padding: { blockStart: "12px" } },
      },
    });

    await act(async () => {
      store(undefined);
    });

    expect(later.applyAll).toHaveBeenCalledWith([
      {
        kind: "update",
        id: "a",
        patch: {
          styles: {
            base: { [BASE_BREAKPOINT]: { padding: { blockStart: "12px" } } },
          },
        },
      },
    ]);
  });

  it("moves a border's four linked widths to Card together, as its one value", async () => {
    const host = queuedHost();
    const width = {
      blockStart: "2px",
      blockEnd: "2px",
      inlineStart: "2px",
      inlineEnd: "2px",
    };
    mountTarget({
      classes: ["c-card"],
      supports: { border: true },
      styles: { base: { [BASE_BREAKPOINT]: { border: { width } } } },
      writeStyles: host.writeStyles as never,
    });
    chooseTarget("Card");
    openSection(/^Border/);
    fireEvent.click(
      screen.getByRole("button", { name: "Move Border width to Card" })
    );
    await host.settle();
    expect(
      (
        host.stored() as Record<
          string,
          Record<string, { border?: { width?: unknown } }>
        >
      ).base?.[BASE_BREAKPOINT]?.border?.width
    ).toEqual(width);
  });

  it("keeps a new value the author gives the same control while Move to is on its way", async () => {
    let store: (refused: string | undefined) => void = () => {};
    const { withStyles } = mountTarget({
      classes: ["c-card"],
      styles: { base: { [BASE_BREAKPOINT]: { opacity: 0.2 } } },
      writeStyles: () =>
        new Promise<string | undefined>(resolve => {
          store = resolve;
        }),
    });
    chooseTarget("Card");
    fireEvent.click(
      screen.getByRole("button", { name: "Move Opacity to Card" })
    );
    // The author sets the same control again on the block meanwhile.
    const later = withStyles({ base: { [BASE_BREAKPOINT]: { opacity: 0.7 } } });

    await act(async () => {
      store(undefined);
    });

    // 0.2 went to Card; 0.7 is the block's new value and is not cleared.
    expect(later.applyAll).not.toHaveBeenCalled();
  });

  it("says through the shell when Detach could not be applied to the page", () => {
    const raise = vi.fn();
    const { editor } = mountTarget({ classes: ["c-card"], raise });
    editor.applyAll.mockReturnValue(null);
    openTargetMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /^Detach\s*Card/ }));
    expect(raise).toHaveBeenCalledWith(
      "Card could not be detached from this block: the page could not take the change."
    );
  });

  it("holds Detach, saying why, when the look can't be kept on the block exactly", () => {
    // Card's small-container value shows only where Promo's tablet value
    // does not: a combined query the block's own rules can't say.
    const early = {
      ...card,
      orderIndex: 0,
      styles: { base: { "cq-sm": { color: "#aaaa00" } } } as NodeStyles,
    };
    const late = {
      ...promo,
      label: "Promo",
      styles: { base: { md: { color: "#0000aa" } } } as NodeStyles,
    };
    const { editor } = mountTarget({
      classes: ["c-card", "c-promo"],
      library: [early, late],
      breakpoints: {
        viewport: [
          { id: BASE_BREAKPOINT, label: "Desktop" },
          { id: "md", label: "Tablet", maxWidth: 900 },
        ],
        container: [{ id: "cq-sm", label: "Small", maxWidth: 400 }],
      } as BreakpointSet,
    });
    openTargetMenu();
    const item = screen.getByRole("menuitem", { name: /^Detach\s*Card/ });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain(
      "This style depends on screen and container width together, so it can't be detached yet."
    );
    fireEvent.click(item);
    expect(editor.applyAll).not.toHaveBeenCalled();
  });

  describe("the Block style tiles", () => {
    const outline = {
      id: "look:acme/box:outline",
      slug: "box-outline",
      label: "Outline",
      orderIndex: 0,
      blockType: "acme/box",
      styles: { base: { [BASE_BREAKPOINT]: { opacity: 0.5 } } } as NodeStyles,
    };
    const looks = () => screen.getByRole("radiogroup", { name: "Block style" });

    it("offers the block's own look and its type's looks, its own chosen", () => {
      mountTarget({ library: [card, outline] });
      const radios = within(looks()).getAllByRole("radio");
      // A type with no named own look calls it Default, said once.
      expect(
        radios.map(
          radio => radio.querySelector(".nx-look-tile__name")?.textContent
        )
      ).toEqual(["Default", "Outline"]);
      expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
    });

    it("leaves a hidden look out of the tiles", () => {
      const hidden = { ...outline, hidden: true as const };
      mountTarget({
        library: [
          card,
          hidden,
          {
            ...outline,
            id: "look:acme/box:soft",
            slug: "box-soft",
            label: "Soft",
          },
        ],
      });
      expect(
        within(looks())
          .getAllByRole("radio")
          .map(radio => radio.querySelector(".nx-look-tile__name")?.textContent)
      ).toEqual(["Default", "Soft"]);
    });

    it("keeps a hidden look on the block already wearing it, saying Not offered", () => {
      const hidden = { ...outline, hidden: true as const };
      mountTarget({ classes: [hidden.id], library: [card, hidden] });
      const worn = within(looks()).getByRole("radio", { checked: true });
      expect(worn.querySelector(".nx-look-tile__name")?.textContent).toBe(
        "OutlineNot offered"
      );
    });

    it("wears the chosen look and keeps the block's shared style", () => {
      const { editor } = mountTarget({
        classes: ["c-card"],
        library: [card, outline],
      });
      fireEvent.click(within(looks()).getByRole("radio", { name: /Outline/ }));
      expect(editor.applyAll.mock.calls[0]?.[0]).toEqual([
        {
          kind: "update",
          id: "a",
          patch: { classes: [outline.id, "c-card"] },
        },
      ]);
    });

    it("says through the shell when the page refuses the chosen look", () => {
      const raise = vi.fn();
      const { editor } = mountTarget({ library: [card, outline], raise });
      editor.applyAll.mockReturnValue(null);
      fireEvent.click(within(looks()).getByRole("radio", { name: /Outline/ }));
      expect(raise).toHaveBeenCalledWith(
        "Outline could not be applied to this block: the page could not take the change."
      );
    });

    const filled = {
      ...outline,
      id: "look:acme/box:filled",
      slug: "box-filled",
      label: "Filled",
      orderIndex: 1,
    };

    it("says in the target menu what choosing each worn look edits", () => {
      // Each look is a style shared by every block of the type wearing it,
      // so choosing one as the target says so before the author edits it.
      mountTarget({
        classes: [filled.id, outline.id],
        library: [card, outline, filled],
      });
      openTargetMenu();
      expect(targetItem("Filled").textContent).toContain(
        "Edit Filled for every box that uses it"
      );
      expect(targetItem("Outline").textContent).toContain(
        "Edit Outline for every box that uses it"
      );
    });

    it("takes a look the library hides off when another is chosen", () => {
      // A site's own style holds Outline's name, so Outline is not offered;
      // the block still lists it, and choosing Filled must leave it behind.
      const mine = { ...card, id: "c-mine", slug: outline.slug, orderIndex: 5 };
      const { editor } = mountTarget({
        classes: [outline.id],
        library: [card, outline, filled, mine],
      });
      fireEvent.click(within(looks()).getByRole("radio", { name: /Filled/ }));
      expect(editor.applyAll.mock.calls[0]?.[0]).toEqual([
        { kind: "update", id: "a", patch: { classes: [filled.id] } },
      ]);
    });

    it("clears a look the library hides when the block's own look is chosen", () => {
      // Default reads as chosen while Outline is hidden, and choosing it still
      // takes Outline off, so it cannot return when the style holding its
      // name goes.
      const mine = { ...card, id: "c-mine", slug: outline.slug, orderIndex: 5 };
      const { editor } = mountTarget({
        classes: [outline.id],
        library: [card, outline, filled, mine],
      });
      fireEvent.click(within(looks()).getByRole("radio", { name: /Default/ }));
      expect(editor.applyAll.mock.calls[0]?.[0]).toEqual([
        { kind: "update", id: "a", patch: {}, unset: ["classes"] },
      ]);
    });

    it("names the block's own look by its variation's name when it has no label", () => {
      mountTarget({
        library: [card, outline],
        variations: [{ name: "plain", isDefault: true }],
      });
      expect(
        within(looks())
          .getAllByRole("radio")
          .map(radio => radio.querySelector(".nx-look-tile__name")?.textContent)
      ).toEqual([
        // Its own name, then the tag that says it is the block's own look.
        "plainDefault",
        "Outline",
      ]);
    });

    it("keeps Apply on offer while the block wears only a look", () => {
      mountTarget({ classes: [outline.id], library: [card, outline] });
      const apply = within(openTargetMenu()).getByRole("menuitem", {
        name: /^Apply a shared style…/,
      });
      expect(apply.getAttribute("aria-disabled")).toBeNull();
    });

    it("marks the chosen tile with a check, not by its ring alone", () => {
      mountTarget({ classes: [outline.id], library: [card, outline] });
      const chosen = within(looks()).getByRole("radio", { checked: true });
      expect(chosen.textContent).toContain("Outline");
      expect(chosen.querySelector(".nx-look-tile__check")).not.toBeNull();
      expect(
        within(looks())
          .getAllByRole("radio")
          .filter(radio => radio.querySelector(".nx-look-tile__check") !== null)
      ).toHaveLength(1);
    });

    it("keeps the bar to one line with a look on, and switches to the look from the menu", () => {
      mountTarget({ classes: [outline.id], library: [card, outline] });
      // Wearing a look adds no line: the bar says only what an edit changes.
      expect(bar().querySelectorAll("p:not(.nx-sr-only)")).toHaveLength(0);
      chooseTarget("Outline");
      expect(targetChip().getAttribute("aria-label")).toBe(
        "Editing: shared style Outline"
      );
    });

    it("draws no row for a type with no looks", () => {
      mountTarget({ library: [card] });
      expect(
        screen.queryByRole("radiogroup", { name: "Block style" })
      ).toBeNull();
    });
  });

  it("raises a refusal through the shell once the author has switched target", async () => {
    let refuse: (reason: string) => void = () => {};
    const raise = vi.fn();
    mountTarget({
      classes: ["c-card"],
      raise,
      writeStyles: () =>
        new Promise<string | undefined>(resolve => {
          refuse = resolve;
        }),
    });
    chooseTarget("Card");
    const field = screen.getByRole("textbox", { name: "Opacity" });
    fireEvent.change(field, { target: { value: "0.8" } });
    fireEvent.blur(field);
    // The author goes back to this block while Card's write is on its way.
    chooseTarget("This block");

    await act(async () => {
      refuse("Card is locked.");
    });

    // Not beside a field that now edits the block, which never asked.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(raise).toHaveBeenCalledWith("Card is locked.");
  });

  it("says a later refusal of the style's write beside the field", async () => {
    const writeStyles = vi.fn(async () => "Card is locked.");
    mountTarget({ classes: ["c-card"], writeStyles });
    chooseTarget("Card");
    const field = screen.getByRole("textbox", { name: "Opacity" });
    fireEvent.change(field, { target: { value: "0.8" } });
    fireEvent.blur(field);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Card is locked."
    );
  });

  it("holds a locked style's values read-only, and says why", () => {
    mountTarget({
      classes: ["c-card"],
      library: [{ ...card, locked: true } as typeof card],
    });
    // The style carries a lock, named in words, in the menu and on the chip.
    openTargetMenu();
    expect(targetItem("Card").textContent).toContain(", locked");
    fireEvent.click(targetItem("Card"));
    expect(targetChip().getAttribute("aria-label")).toBe(
      "Editing: shared style Card, locked"
    );
    expect(bar().textContent).toContain(
      "Card is locked. Its properties can't be changed."
    );
    // Said once, in the bar, not again above the sections.
    expect(
      screen.getAllByText("Card is locked. Its properties can't be changed.")
    ).toHaveLength(1);
    expect(
      (
        screen.getByRole("textbox", { name: "Opacity" }) as HTMLInputElement
      ).closest("fieldset")?.disabled ??
        (screen.getByRole("textbox", { name: "Opacity" }) as HTMLInputElement)
          .readOnly
    ).toBe(true);
    // The slider beside it is held with it, though not a form control.
    expect(
      screen
        .getByRole("slider", { name: "Opacity slider" })
        .hasAttribute("data-disabled")
    ).toBe(true);
  });

  it("holds a shared target read-only for an author who may not change design", () => {
    const { writeStyles } = mountTarget({
      classes: ["c-card"],
      mayChange: false,
    });
    chooseTarget("Card");
    expect(bar().textContent).toContain("You can't change this site's design.");
    expect(
      screen.getAllByText("You can't change this site's design.")
    ).toHaveLength(1);
    const field = screen.getByRole("textbox", { name: "Opacity" });
    fireEvent.change(field, { target: { value: "0.9" } });
    fireEvent.blur(field);
    expect(writeStyles).not.toHaveBeenCalled();
  });

  it("says the block overrides its style, and Reset shows the style's value again", () => {
    const { editor } = mountTarget({
      classes: ["c-card"],
      styles: { base: { [BASE_BREAKPOINT]: { opacity: 0.2 } } },
    });
    expect(
      screen.getByText(/Set on this block · overrides Card/)
    ).toBeDefined();
    fireEvent.click(
      screen.getByRole("button", {
        name: /Reset Opacity on this block, showing Card's value/,
      })
    );
    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]).toEqual({
      kind: "update",
      id: "a",
      patch: {},
      unset: ["styles"],
    });
  });

  it("never ends a line of the shared-style words on a separator", () => {
    mountTarget({
      classes: ["c-card"],
      styles: { base: { [BASE_BREAKPOINT]: { opacity: 0.2 } } },
    });
    const line = document.querySelector('[data-shared-line="override"]');
    const words = line?.querySelector("[data-shared-line-text]");
    // The separator is held to the words on both sides, so a wrap falls
    // between other words; the action sits on its own line, after them.
    // The style's name is held to "overrides" too, so it never wraps alone.
    expect(words?.textContent).toBe(
      "Set on this block\u00a0·\u00a0overrides\u00a0Card"
    );
    const reset = within(line as HTMLElement).getByRole("button", {
      name: /^Reset Opacity on this block/,
    });
    expect(words?.contains(reset)).toBe(false);

    chooseTarget("Card");
    const move = document.querySelector('[data-shared-line="move"]');
    expect(move?.querySelector("[data-shared-line-text]")?.textContent).toBe(
      "Set on this block"
    );
    expect(
      move
        ?.querySelector("[data-shared-line-text]")
        ?.contains(within(move as HTMLElement).getByRole("button"))
    ).toBe(false);
  });

  it("quiets a field's provenance caption once a value is committed, until it is focused again", () => {
    mountTarget({});
    const field = screen.getByRole("textbox", { name: "Opacity" });
    const row = field.closest(".nx-inspector__field");
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "0.4" } });
    fireEvent.keyDown(field, { key: "Enter" });
    // Typing put focus there, so the caption would linger over the row above.
    expect(row?.hasAttribute("data-provenance-quiet")).toBe(true);
    fireEvent.blur(field);
    fireEvent.focus(field);
    expect(row?.hasAttribute("data-provenance-quiet")).toBe(false);
  });

  it("moves a block's value into its style, then clears it from the block", async () => {
    const { editor, writeStyles } = mountTarget({
      classes: ["c-card"],
      styles: { base: { [BASE_BREAKPOINT]: { opacity: 0.2 } } },
    });
    chooseTarget("Card");
    fireEvent.click(
      screen.getByRole("button", { name: "Move Opacity to Card" })
    );
    expect(writtenTo(writeStyles, card.styles)).toEqual({
      base: { [BASE_BREAKPOINT]: { opacity: 0.2 } },
    });
    await vi.waitFor(() => expect(editor.applyAll).toHaveBeenCalledTimes(1));
    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]).toEqual({
      kind: "update",
      id: "a",
      patch: {},
      unset: ["styles"],
    });
  });

  it("leaves the block as it was when the style refuses the moved value", async () => {
    const writeStyles = vi.fn(async () => "Refused.");
    const { editor } = mountTarget({
      classes: ["c-card"],
      styles: { base: { [BASE_BREAKPOINT]: { opacity: 0.2 } } },
      writeStyles,
    });
    chooseTarget("Card");
    fireEvent.click(
      screen.getByRole("button", { name: "Move Opacity to Card" })
    );
    expect((await screen.findByRole("alert")).textContent).toBe("Refused.");
    expect(editor.applyAll).not.toHaveBeenCalled();
  });

  it("applies an existing style to a block that wears none, and offers no new empty one", async () => {
    const { editor } = mountTarget({});
    fireEvent.click(
      within(openTargetMenu()).getByRole("menuitem", {
        name: /^Apply a shared style…/,
      })
    );
    // Opened once the menu has handed focus back, under the target chip.
    const search = await screen.findByRole("combobox", {
      name: "Search shared styles",
    });
    fireEvent.change(search, { target: { value: "brand-new" } });
    expect(screen.getByText("No shared style matches.")).toBeDefined();
    fireEvent.change(search, { target: { value: "ca" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]).toEqual({
      kind: "update",
      id: "a",
      patch: { classes: ["c-card"] },
    });
  });

  it("holds Apply, saying why, while the block wears a shared style", () => {
    mountTarget({ classes: ["c-card"] });
    const apply = within(openTargetMenu()).getByRole("menuitem", {
      name: /^Apply a shared style…/,
    });
    expect(apply.getAttribute("aria-disabled")).toBe("true");
    expect(apply.textContent).toContain("This block already uses Card.");
  });

  it("detaches a style from the block from the target menu", () => {
    const { editor } = mountTarget({ classes: ["c-card"] });
    openTargetMenu();
    fireEvent.click(
      screen.getByRole("menuitem", {
        name: /^Detach\s*Card.*Keep its styles on this block only/,
      })
    );
    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]).toEqual({
      kind: "update",
      id: "a",
      patch: { styles: { base: { [BASE_BREAKPOINT]: { opacity: 0.5 } } } },
      unset: ["classes"],
    });
  });
});

describe("sections", () => {
  it("opens the first section and folds each on its own", () => {
    mount({ spacing: true, effects: true });

    // The first section is open and the second is not, without either being
    // clicked: a panel that opened nothing would show a block's style
    // surface as a column of headings.
    const spacing = screen.getByRole("button", { name: /Spacing/ });
    const effects = screen.getByRole("button", { name: /Effects/ });
    expect(spacing.getAttribute("aria-expanded")).toBe("true");
    expect(effects.getAttribute("aria-expanded")).toBe("false");

    // Opening one leaves the other as it was: both can be open together.
    fireEvent.click(effects);
    expect(spacing.getAttribute("aria-expanded")).toBe("true");
    expect(effects.getAttribute("aria-expanded")).toBe("true");

    // And closing one leaves the other open.
    fireEvent.click(spacing);
    expect(spacing.getAttribute("aria-expanded")).toBe("false");
    expect(effects.getAttribute("aria-expanded")).toBe("true");
  });

  it("opens a section that holds a value, whatever its place", () => {
    const styles = {
      base: { [BASE_BREAKPOINT]: { opacity: 0.5 } },
    } as NodeStyles;
    mount({ spacing: true, effects: true }, styles);
    expect(
      screen
        .getByRole("button", { name: /Effects/ })
        .getAttribute("aria-expanded")
    ).toBe("true");
  });

  it("marks each section that holds values, in words as well as a dot", () => {
    const styles = {
      base: { [BASE_BREAKPOINT]: { margin: "8px" } },
    } as NodeStyles;
    mount({ spacing: true, effects: true }, styles);

    // Spacing holds a margin and Effects holds nothing, so an author can see
    // which sections they have touched without opening each one.
    const spacing = screen.getByRole("button", { name: /Spacing/ });
    const effects = screen.getByRole("button", { name: /Effects/ });
    expect(spacing.textContent).toContain("has changes");
    expect(effects.textContent).not.toContain("has changes");
  });

  it("draws a section's dot beside its name, in a heading the panel styles as its own", () => {
    // The dot belongs to the name, as the design sets it, not beside the
    // chevron at the far end; and the trigger carries the panel's own class,
    // which is what sets its height and the chevron's direction.
    const styles = {
      base: { [BASE_BREAKPOINT]: { margin: "8px" } },
    } as NodeStyles;
    mount({ spacing: true }, styles);

    const spacing = screen.getByRole("button", { name: /Spacing/ });
    expect(
      spacing.classList.contains("nx-style-inspector__section-trigger")
    ).toBe(true);
    const label = spacing.querySelector(".nx-style-inspector__section-label");
    expect(
      label?.querySelector(".nx-style-inspector__section-dot")
    ).toBeTruthy();
  });

  it("shows a section's common properties and adds the rest in CSS properties", () => {
    mount({ effects: true });

    expect(document.querySelector('[data-property="opacity"]')).not.toBeNull();
    expect(document.querySelector('[data-property="mixBlendMode"]')).toBeNull();

    reveal("mix-blend-mode");

    expect(
      document.querySelector('[data-property="mixBlendMode"]')
    ).not.toBeNull();
  });

  it("always shows a property that holds a value, whatever its tier", () => {
    const styles = {
      base: { [BASE_BREAKPOINT]: { mixBlendMode: "multiply" } },
    } as NodeStyles;
    mount({ effects: true }, styles);

    expect(
      document.querySelector('[data-property="mixBlendMode"]')
    ).not.toBeNull();
  });

  it("keeps a section collapsed when the author closes it", () => {
    // The accordion sends "" on collapse. Treating that as "not chosen" made
    // the first section impossible to close, and closing any later one opened
    // the first instead.
    mount({ spacing: true, effects: true });
    const spacing = screen.getByRole("button", { name: /Spacing/ });
    expect(spacing.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(spacing);

    expect(spacing.getAttribute("aria-expanded")).toBe("false");
    expect(
      screen
        .getByRole("button", { name: /Effects/ })
        .getAttribute("aria-expanded")
    ).toBe("false");
  });

  it("says so when a block offers no style properties at all", () => {
    mount({});

    expect(
      screen.getByText("This block does not offer style properties.")
    ).toBeDefined();
  });
});

describe("controls", () => {
  it("shows the value stored at this address", () => {
    const styles = {
      base: { [BASE_BREAKPOINT]: { padding: { blockStart: "12px" } } },
    } as NodeStyles;
    mount({ spacing: true }, styles);

    expect(
      (fieldsOf("padding").getByLabelText("Block start") as HTMLInputElement)
        .value
    ).toBe("12");
    // The same side of a DIFFERENT property is empty, which is what says the
    // read is addressed rather than by leaf name.
    expect(
      (fieldsOf("margin").getByLabelText("Block start") as HTMLInputElement)
        .value
    ).toBe("");
  });

  it("draws a keyword leaf as a select over the catalog's own vocabulary", () => {
    mount({ effects: true });
    reveal("mix-blend-mode");

    const trigger = screen.getByLabelText("mix-blend-mode");
    fireEvent.click(trigger);

    // `multiply` is the catalog's, not a list written here — a value absent
    // from `mix-blend-mode` would fail to appear.
    expect(screen.getByRole("option", { name: "Multiply" })).toBeDefined();
  });

  it("writes on Enter, and stops the entry form from submitting", () => {
    /*
     * Both halves matter and neither implies the other. Committing without
     * `preventDefault` submits the surrounding entry form, saving or
     * publishing the entry when the author meant to finish one field; and
     * preventing without committing loses the edit silently. Nothing covered
     * this before, which is how the handler came to be refactored unguarded.
     *
     * An emptied field is the draft typing leaves unwritten (it clears only
     * when the edit ends), so it is what Enter has left to write.
     */
    const styles = {
      base: { [BASE_BREAKPOINT]: { padding: { blockStart: "12px" } } },
    } as NodeStyles;
    const editor = mount({ spacing: true }, styles);
    const field = fieldsOf("padding").getByLabelText("Block start");

    fireEvent.change(field, { target: { value: "" } });
    expect(editor.applyAll).not.toHaveBeenCalled();

    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    field.dispatchEvent(event);

    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("writes through the store as it is typed, and not again on blur", () => {
    const editor = mount({ spacing: true });
    const field = fieldsOf("padding").getByLabelText("Block start");

    fireEvent.change(field, { target: { value: "12px" } });
    expect(editor.applyAll).toHaveBeenCalledTimes(1);

    // The keystroke wrote the value the edit ends on: nothing left to write.
    fireEvent.blur(field);

    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]).toMatchObject({
      kind: "update",
      id: "a",
      patch: {
        styles: {
          base: { [BASE_BREAKPOINT]: { padding: { blockStart: "12px" } } },
        },
      },
    });
  });

  it("CLEARS on an emptied field rather than storing an empty value", () => {
    // A stored `""` would pin the property to nothing here and beat the tier an
    // author is asking to get back — and the validator refuses it anyway.
    const styles = {
      base: { [BASE_BREAKPOINT]: { padding: { blockStart: "12px" } } },
    } as NodeStyles;
    const editor = mount({ spacing: true }, styles);
    const field = fieldsOf("padding").getByLabelText("Block start");

    fireEvent.change(field, { target: { value: "" } });
    fireEvent.blur(field);

    // Named for REMOVAL rather than set to an empty object: an op is
    // persisted, and `JSON.stringify` drops an undefined value, so the inverse
    // of the edit that added the first style has to say which key goes.
    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]).toEqual({
      kind: "update",
      id: "a",
      patch: {},
      unset: ["styles"],
    });
  });

  it("stores a numeric draft as a NUMBER where the leaf takes one", () => {
    // Measured: `opacity: "0.5"` is refused and `opacity: 0.5` is accepted, so
    // passing the draft through unchanged would refuse every numeric edit.
    const editor = mount({ effects: true });
    const field = screen.getByLabelText("Opacity");

    fireEvent.change(field, { target: { value: "50" } });
    fireEvent.blur(field);

    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]).toMatchObject({
      patch: { styles: { base: { [BASE_BREAKPOINT]: { opacity: 0.5 } } } },
    });
  });

  it("passes a non-numeric draft through, so a CSS-wide keyword reaches a number leaf", () => {
    const editor = mount({ effects: true });
    const field = screen.getByLabelText("Opacity");

    fireEvent.change(field, { target: { value: "inherit" } });
    fireEvent.blur(field);

    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]).toMatchObject({
      patch: {
        styles: { base: { [BASE_BREAKPOINT]: { opacity: "inherit" } } },
      },
    });
  });

  it("shows the catalog's own refusal and applies nothing", () => {
    const editor = mount({ spacing: true });
    const field = fieldsOf("padding").getByLabelText("Block start");

    fireEvent.change(field, { target: { value: "12 furlongs" } });
    fireEvent.blur(field);

    expect(editor.applyAll).not.toHaveBeenCalled();
    // The message is the validator's rather than one written here, so a change
    // to how the catalog explains a length is carried straight to the author.
    expect(screen.getByRole("alert").textContent).toContain("is not a length");
  });

  it("drops a refusal once the document holds a different value here", () => {
    // A refusal describes the draft that produced it. An undo, or an edit
    // applied from somewhere else, leaves the SELECTION alone — so the remount
    // key does not change and nothing else would clear the message, leaving an
    // error under a field that now shows a different value.
    register({ spacing: true });
    const editor = editorFor(documentOf());
    const { rerender } = render(<StyleInspectorPanel editor={editor} />);

    const field = fieldsOf("padding").getByLabelText("Block start");
    fireEvent.change(field, { target: { value: "12 furlongs" } });
    fireEvent.blur(field);
    expect(screen.getByRole("alert")).toBeDefined();

    const repaired = editorFor(
      documentOf({
        base: { [BASE_BREAKPOINT]: { padding: { blockStart: "4px" } } },
      } as NodeStyles)
    );
    rerender(<StyleInspectorPanel editor={repaired} />);

    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      (fieldsOf("padding").getByLabelText("Block start") as HTMLInputElement)
        .value
    ).toBe("4");
  });

  it("offers every form the catalog declares, so an unset union is authorable", () => {
    // Without this, an unset `borderRadius` could only ever be one radius: the
    // engine answers with the catalog's first arm when nothing is stored.
    mount({ border: { radius: true } });

    // A toggle on the property's own row, its forms named in plain words.
    const forms = screen.getByRole("radiogroup", { name: "Border radius" });
    expect(
      within(forms)
        .getAllByRole("radio")
        .map(radio => radio.textContent)
    ).toEqual(["All", "Corners"]);
    expect(
      within(forms)
        .getByRole("radio", { name: "All" })
        .getAttribute("aria-checked")
    ).toBe("true");

    fireEvent.click(within(forms).getByRole("radio", { name: "Corners" }));

    expect(
      fieldsOf("borderRadius").getByLabelText("Start start")
    ).toBeDefined();
  });

  it("keeps a radius's value on every corner when the form changes to Corners", () => {
    // One radius is the same radius on four corners, so it is carried
    // across, as a border's width is across "Same on all sides".
    const styles = {
      base: { [BASE_BREAKPOINT]: { borderRadius: "4px" } },
    } as NodeStyles;
    const editor = mount({ border: { radius: true } }, styles);

    fireEvent.click(screen.getByRole("radio", { name: "Corners" }));

    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]).toMatchObject({
      kind: "update",
      id: "a",
      patch: {
        styles: {
          base: {
            [BASE_BREAKPOINT]: {
              borderRadius: {
                startStart: "4px",
                startEnd: "4px",
                endStart: "4px",
                endEnd: "4px",
              },
            },
          },
        },
      },
    });
  });

  it("clears only the union position when a NESTED form changes", () => {
    // `position` holds a type, an inset and a zIndex, and only the last is a
    // union. Clearing the property root to change the zIndex form would delete
    // the author's positioning scheme and offsets with it.
    const styles = {
      base: {
        [BASE_BREAKPOINT]: { position: { type: "relative", zIndex: 3 } },
      },
    } as NodeStyles;
    const editor = mount({ position: true }, styles);

    // A form of one keyword is named by it: "Auto", not "Keyword".
    const forms = screen.getByRole("radiogroup", { name: "Z index" });
    fireEvent.click(within(forms).getByRole("radio", { name: "Auto" }));

    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]).toMatchObject({
      patch: {
        styles: {
          base: { [BASE_BREAKPOINT]: { position: { type: "relative" } } },
        },
      },
    });
  });

  it("lets a keyword selection be reset, which a select cannot offer as an item", () => {
    const styles = {
      base: { [BASE_BREAKPOINT]: { mixBlendMode: "multiply" } },
    } as NodeStyles;
    const editor = mount({ effects: true }, styles);

    // From the row's reset: a select cannot offer "unset" as an item.
    fireEvent.click(
      fieldsOf("mixBlendMode").getByRole("button", {
        name: /^Reset mix-blend-mode/,
      })
    );

    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]).toEqual({
      kind: "update",
      id: "a",
      patch: {},
      unset: ["styles"],
    });
  });

  it("shows a stored keyword the catalog does not list verbatim, rather than blank", () => {
    // The validator accepts keywords case-insensitively and accepts the CSS-wide
    // keywords everywhere, so `inherit` is live and compiles while matching no
    // catalog item — and a select showing nothing over a working value reads as
    // an unset property.
    const styles = {
      base: { [BASE_BREAKPOINT]: { mixBlendMode: "inherit" } },
    } as NodeStyles;
    mount({ effects: true }, styles);

    // In words, like every keyword; its CSS spelling is the tooltip.
    expect(fieldsOf("mixBlendMode").getByText("Inherit")).toBeDefined();
  });

  it("reports an edit the op store refused, which the validator cannot anticipate", () => {
    // `styleWriteOp` judges the edited leaf; `applyOp` judges the whole
    // document. A page at its byte limit refuses an edit whose value is valid,
    // and an unreported refusal leaves the field reading as saved.
    register({ spacing: true });
    const editor = editorFor(documentOf());
    editor.applyAll.mockReturnValue(null);
    render(<StyleInspectorPanel editor={editor} />);

    const field = fieldsOf("padding").getByLabelText("Block start");
    fireEvent.change(field, { target: { value: "12px" } });

    // Said as it is typed, and still said once the field is left.
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert").textContent).toContain(
      "could not be applied"
    );
    fireEvent.blur(field);
    expect(screen.getByRole("alert").textContent).toContain(
      "could not be applied"
    );
  });

  it("refuses to style a multi-selection rather than editing its primary", () => {
    // Exported standalone, so a host can mount it with no wrapper to make this
    // refusal for it — and `selectedId` is the PRIMARY, so it would silently
    // change one block while the canvas outlines six.
    register({ spacing: true });
    const editor = editorFor(documentOf());
    const many = {
      ...editor,
      selection: { ids: ["a", "b"], primary: "a" },
    } as unknown as EditorState;
    render(<StyleInspectorPanel editor={many} />);

    expect(
      screen.getByText("2 blocks selected. Select one to style it.")
    ).toBeDefined();
    expect(screen.queryByLabelText("Block start")).toBeNull();
  });

  it("stores only the numeric grammar CSS accepts, leaving other spellings alone", () => {
    // `Number` reads spellings CSS does not: `0x10` is 16, `0b10` is 2, `0o10`
    // is 8. Converting those would store a number the author never typed and
    // pass validation on the way through.
    const editor = mount({ effects: true });
    const field = screen.getByLabelText("Opacity");

    fireEvent.change(field, { target: { value: "0x10" } });
    fireEvent.blur(field);

    // Left as text, so the catalog refuses it and says why.
    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("is not a number");
  });

  it("makes a retained but unsupported value clear-only, not editable", () => {
    // The value is live on the page — nothing in validation or compilation
    // reads `supports` — so it must be removable. Letting it go on being EDITED
    // is the other error: that writes new values through a capability the block
    // has withdrawn.
    const styles = {
      base: { [BASE_BREAKPOINT]: { fontSize: "20px" } },
    } as NodeStyles;
    const editor = mount({ spacing: true, typography: false }, styles);

    openSection(/^Text(has changes)?$/);
    const fontSize = fieldsOf("fontSize");

    expect(fontSize.queryByRole("textbox")).toBeNull();
    expect(fontSize.getByText("20px")).toBeDefined();

    fireEvent.click(fontSize.getByRole("button", { name: "Clear Font size" }));
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
  });

  it("names a ROOT form toggle for its own property, without the word form", () => {
    // A property whose shape is a union at the top draws one control and so no
    // heading, so a toggle called "Form" would tell a screen-reader user
    // nothing about which property it changes. "Border radius form" was an
    // internal word in front of authors. Typography's unions draw no form
    // choice at all: their one control takes either form.
    mount({ border: { radius: true } });

    expect(
      screen.getByRole("radiogroup", { name: "Border radius" })
    ).toBeDefined();
    expect(screen.queryByText(/ form$/)).toBeNull();
  });

  it("moves between forms with the arrow keys, the chosen one the tab stop", () => {
    mount({ border: { radius: true } });
    const all = screen.getByRole("radio", { name: "All" });
    expect(all.tabIndex).toBe(0);
    expect(screen.getByRole("radio", { name: "Corners" }).tabIndex).toBe(-1);

    fireEvent.keyDown(all, { key: "ArrowRight" });

    expect(
      fieldsOf("borderRadius").getByLabelText("Start start")
    ).toBeDefined();
  });

  it("draws a nested form's toggle just above its own control", () => {
    // A z-index is a number or auto: a toggle drawn anywhere but just above
    // its field left the number field with no visible name. Positioned, so a
    // z-index has an effect and is offered.
    mount(
      { position: true },
      { base: { [BASE_BREAKPOINT]: { position: { type: "relative" } } } }
    );
    reveal("z-index");
    const toggleRow = screen
      .getByRole("radiogroup", { name: "Z index" })
      .closest("[data-form-choice]");
    const next = toggleRow?.nextElementSibling;
    const label = next?.querySelector("label");
    expect(label?.textContent).toContain("z-index");
    expect(label?.hasAttribute("data-named-above")).toBe(true);
  });

  it("says the property's name once, on the toggle's row", () => {
    // The one control under the toggle keeps its label for assistive
    // technology and drops the visible copy, which said "Border radius" twice.
    mount({ border: { radius: true } });
    const below = document.querySelector(
      '[data-property="borderRadius"] .nx-inspector__field:not([data-form-choice]) label'
    );
    expect(below?.hasAttribute("data-named-above")).toBe(true);
  });

  it("offers font weight as ONE list of named weights, with no form to choose first", () => {
    // "Font weight form: Keyword" asked the author which kind of value they
    // meant before letting them pick one. One list holds both kinds.
    const editor = mount({ typography: true });

    expect(screen.queryByLabelText("Font weight form")).toBeNull();
    fireEvent.click(screen.getByLabelText("Font weight"));
    expect(screen.getByRole("option", { name: "Thin 100" })).toBeDefined();
    expect(screen.getByRole("option", { name: "Black 900" })).toBeDefined();
    expect(screen.getByRole("option", { name: "Lighter" })).toBeDefined();

    fireEvent.click(screen.getByRole("option", { name: "Bold 700" }));
    // Stored as the number, the numeric arm of the union.
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).toContain(
      '"fontWeight":700'
    );
  });

  it("keeps a stored keyword weight visible in the list", () => {
    const styles = {
      base: { [BASE_BREAKPOINT]: { fontWeight: "bold" } },
    } as NodeStyles;
    mount({ typography: true }, styles);

    expect(screen.getByLabelText("Font weight").textContent).toContain("Bold");
  });

  it("takes a line height as typed, a number or a length, with no form to choose", () => {
    const editor = mount({ typography: true });

    expect(screen.queryByLabelText("Line height form")).toBeNull();
    const field = screen.getByLabelText("Line height") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "1.5" } });
    fireEvent.blur(field);
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).toContain(
      '"lineHeight":1.5'
    );
  });

  it("steps a line height with the arrow keys, as a number or as a length", () => {
    // The same affordance as every other numeric field: the step follows the
    // kind of value in the field.
    const styles = {
      base: { [BASE_BREAKPOINT]: { lineHeight: 1.5 } },
    } as NodeStyles;
    const editor = mount({ typography: true }, styles);
    const field = screen.getByLabelText("Line height") as HTMLInputElement;

    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).toContain(
      '"lineHeight":2.5'
    );

    fireEvent.change(field, { target: { value: "24px" } });
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(JSON.stringify(editor.applyAll.mock.calls.at(-1)?.[0])).toContain(
      '"lineHeight":"25px"'
    );
  });

  it("stores a line height typed with a unit as that length", () => {
    const editor = mount({ typography: true });

    const field = screen.getByLabelText("Line height") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "24px" } });
    fireEvent.blur(field);
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).toContain(
      '"lineHeight":"24px"'
    );
  });

  it("hints at a value in words short enough to read inside the field", () => {
    // A hint cut off mid-word ("16px or 50%, or xx-sm…") tells the author
    // less than a short one. Keywords stay valid to type; the hint shows the
    // form a value takes, not every value it may take. A length shows its
    // unit beside the field, so its hint is the number alone.
    mount({ typography: true, color: true });

    expect(
      (screen.getByLabelText("Font size") as HTMLInputElement).placeholder
    ).toBe("16");
    expect(fieldsOf("color").getByPlaceholderText("Name or hex")).toBeDefined();
  });

  it("sets alignment with icons that follow the container's direction", async () => {
    // A column's main axis runs down the page, so "start" points up, not left.
    const styles = {
      base: {
        [BASE_BREAKPOINT]: {
          display: "flex",
          flexDirection: "column",
          ...RAW_LAYOUT,
        },
      },
    } as NodeStyles;
    const editor = mount({ layout: true }, styles);

    // "Justify", its CSS name in the label's tooltip: "Justify content" was cut
    // short in the 7rem label column.
    const group = screen.getByRole("radiogroup", { name: "Justify" });
    expect(await hintOf("Justify")).toMatch(/^How .*justify-content$/);
    const start = within(group).getByRole("radio", { name: "Start" });
    expect(start.getAttribute("data-icon")).toBe("AlignVerticalJustifyStart");

    fireEvent.click(within(group).getByRole("radio", { name: "Center" }));
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).toContain(
      '"justifyContent":"center"'
    );
  });

  it("focuses an icon group from its label without choosing anything", () => {
    // A label's `for` would CLICK a radio button, choosing or clearing a value;
    // this label only moves focus to the group's tab stop.
    const styles = {
      base: {
        [BASE_BREAKPOINT]: {
          display: "flex",
          justifyContent: "end",
          ...RAW_LAYOUT,
        },
      },
    } as NodeStyles;
    const editor = mount({ layout: true }, styles);

    fireEvent.click(screen.getByText("Justify"));

    expect(document.activeElement?.getAttribute("role")).toBe("radio");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("End");
    expect(editor.applyAll).not.toHaveBeenCalled();
  });

  it("resets a value set here from one icon at the row's end, even with no cascade", () => {
    // One way to reset a row, whatever its control: no Clear beside a list
    // and a Reset line under it besides, and none at all where the panel was
    // mounted without a cascade to say where values come from.
    const styles = {
      base: { [BASE_BREAKPOINT]: { display: "flex", ...RAW_LAYOUT } },
    } as NodeStyles;
    const editor = mount({ layout: true }, styles);

    const field = document.querySelector(
      '[data-property="display"]'
    ) as HTMLElement;
    expect(
      within(field).queryByRole("button", { name: "Clear Display" })
    ).toBeNull();
    const reset = within(field).getByRole("button", { name: /^Reset Display/ });
    expect(reset.textContent).toBe("");
    fireEvent.click(reset);
    // The value goes; the alignment that kept the layout raw stays.
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).not.toContain(
      "flex"
    );
  });

  it("offers no reset for a value that is not set here", () => {
    mount({ layout: true });

    expect(
      document.querySelector('[data-property="display"] [data-action="reset"]')
    ).toBeNull();
  });

  it("leaves a trailing decimal point for the catalog, rather than reading it as a number", () => {
    // CSS requires a digit AFTER a decimal point, so `1.` is a number followed
    // by a stray delimiter rather than a number. `Number("1.")` answers 1
    // regardless, which would store a value the author never spelled validly.
    const editor = mount({ effects: true });
    const field = screen.getByLabelText("Opacity");

    fireEvent.change(field, { target: { value: "1." } });
    fireEvent.blur(field);

    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeDefined();
  });

  it("names a read-only value through its label, which `for` cannot reach", () => {
    // HTML's `for` associates a label only with a LABELABLE element — input,
    // select, textarea, button, output, meter, progress. These branches render
    // a paragraph, so the association is dropped silently and the value has no
    // accessible name at all.
    const styles = {
      base: {
        [BASE_BREAKPOINT]: { padding: { blockStart: { $token: "space.4" } } },
      },
    } as NodeStyles;
    mount({ spacing: true }, styles);

    // The COMPUTED accessible name, not the raw attribute. Asserting
    // `aria-labelledby` and resolving the id by hand passes even when the
    // element's role prohibits a name — which a bare paragraph's does — so it
    // would have reported this association as working while it was dropped.
    expect(
      fieldsOf("padding").getByRole("group", { name: "Block start" })
    ).toBeDefined();
  });

  it("names a held token's Reset for its property, not just the side", () => {
    // Several token-valued properties on one panel would otherwise be a column
    // of identical buttons, and the label pointed at an id nothing carried.
    // A token the site lacks has no value to unlink to, so Reset is the way
    // to remove it.
    const styles = {
      base: {
        [BASE_BREAKPOINT]: {
          padding: { blockStart: { $token: "space.4" } },
          margin: { blockStart: { $token: "space.2" } },
        },
      },
    } as NodeStyles;
    mount({ spacing: true }, styles);

    // Each names the PROPERTY it resets, not just the side: `padding` and
    // `margin` both have a block start, so a name built from the side alone
    // says the same thing twice.
    expect(
      screen.getByRole("button", { name: /^Reset Padding block start at / })
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: /^Reset Margin block start at / })
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: /^Clear / })).toBeNull();
  });

  it("names every reset for its own property", () => {
    // Two keyword properties set at once would otherwise offer two buttons
    // both called "Clear", and a screen-reader user cannot tell which
    // declaration each removes.
    // One section, so both controls are in the OPEN accordion: a closed section
    // hides its buttons and `getByRole` would report them missing rather than
    // unnamed, which is a different failure wearing the same message.
    const styles = {
      base: { [BASE_BREAKPOINT]: { mixBlendMode: "multiply", filter: "none" } },
    } as NodeStyles;
    mount({ effects: true }, styles);

    expect(
      screen.getByRole("button", { name: /^Reset mix-blend-mode/ })
    ).toBeDefined();
    expect(screen.getByRole("button", { name: /^Reset filter/ })).toBeDefined();
  });

  it("does not read NBSP-only text as an empty field, which would DELETE the value", () => {
    // `String.prototype.trim` strips NBSP; CSS does not. Reading it as empty
    // turns a value the engine refuses into a silent clear of the declaration.
    const styles = {
      base: { [BASE_BREAKPOINT]: { padding: { blockStart: "12px" } } },
    } as NodeStyles;
    const editor = mount({ spacing: true }, styles);
    const field = fieldsOf("padding").getByLabelText("Block start");

    fireEvent.change(field, { target: { value: "\u00a0" } });
    fireEvent.blur(field);

    // Refused as a value, not treated as a request to clear.
    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeDefined();
  });

  it("trims the whitespace CSS trims, not the whitespace JavaScript trims", () => {
    // `String.prototype.trim` strips NBSP and the Unicode spaces where CSS
    // strips neither, so trimming with it would turn a spelling the engine
    // refuses into a number it accepts.
    const editor = mount({ effects: true });
    const field = screen.getByLabelText("Opacity");

    fireEvent.change(field, { target: { value: "\u00a050" } });
    fireEvent.blur(field);

    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeDefined();
  });

  it("gives a field an identity that includes the address it writes to", () => {
    // A host switching state or breakpoint leaves this field mounted, and where
    // both addresses hold the same value the synchronisation effect does not
    // run — so an unfinished draft would commit into the new address.
    register({ spacing: true });
    const editor = editorFor(documentOf());
    const { rerender } = render(<StyleInspectorPanel editor={editor} />);

    fireEvent.change(fieldsOf("padding").getByLabelText("Block start"), {
      target: { value: "99px" },
    });

    rerender(<StyleInspectorPanel editor={editor} state="hover" />);

    // A fresh field for the new address, not the base breakpoint's draft.
    expect(
      (fieldsOf("padding").getByLabelText("Block start") as HTMLInputElement)
        .value
    ).toBe("");
  });

  it("ties a refusal to the control that produced it", () => {
    // `role="alert"` announces once and is then gone. Without the relationship
    // being stated, a screen-reader user returning to the field — or meeting
    // several rejected controls — cannot tell which message belongs to which.
    const editor = mount({ spacing: true });
    const field = fieldsOf("padding").getByLabelText("Block start");

    fireEvent.change(field, { target: { value: "12 furlongs" } });
    fireEvent.blur(field);
    expect(editor.applyAll).not.toHaveBeenCalled();

    const describedBy = field.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(
      document.getElementById(describedBy as string)?.textContent
    ).toContain("is not a length");
    expect(field.getAttribute("aria-invalid")).toBe("true");
  });

  it("shows a stored token by name rather than as editable text", () => {
    // `{ $token }` is one value spelled as an object. Typing over it would
    // store the token's NAME as a literal — a value that looks right in the
    // field and compiles to nothing.
    const styles = {
      base: {
        [BASE_BREAKPOINT]: { padding: { blockStart: { $token: "space.4" } } },
      },
    } as NodeStyles;
    const editor = mount({ spacing: true }, styles);
    const padding = fieldsOf("padding");

    expect(padding.getByText("space.4")).toBeDefined();
    expect(padding.queryByDisplayValue("space.4")).toBeNull();

    // The row's Reset removes it.
    fireEvent.click(
      padding.getByRole("button", { name: /^Reset Padding block start at / })
    );

    expect(editor.applyAll).toHaveBeenCalledTimes(1);
  });
});

describe("the site's host-fetch policy", () => {
  /*
   * What a host hands the panel, and what the published compiler judges the
   * same value by. The panel carries it to `styleWriteOp` and to the engine's
   * arm selection; a panel mounted without one asks the engine to validate
   * with no host list, and absence means UNASKED rather than allowed.
   */
  const REFUSE: StylePolicy = { mayFetchUrl: () => false };
  const ALLOW: StylePolicy = { mayFetchUrl: () => true };
  const REMOTE = "https://cdn.example/hero.png";

  it("refuses a URL naming a host the site does not load from", () => {
    const editor = mount({ background: { image: true } }, undefined, REFUSE);
    const field = fieldsOf("background").getByLabelText("Image link");

    fireEvent.change(field, { target: { value: REMOTE } });
    fireEvent.blur(field);

    // The write is withheld, so the author never stores a value the page
    // would drop. Without the policy this call happens and the URL is saved.
    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    const describedBy = field.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(
      document.getElementById(describedBy as string)?.textContent
    ).toBeTruthy();
  });

  it("accepts the same URL when the site DOES load from that host", () => {
    // The positive control, and it is what separates "the policy is applied"
    // from "the panel refuses every URL". Both halves produce a refused write
    // in the test above; only this one distinguishes them.
    const editor = mount({ background: { image: true } }, undefined, ALLOW);
    const field = fieldsOf("background").getByLabelText("Image link");

    fireEvent.change(field, { target: { value: REMOTE } });
    fireEvent.blur(field);

    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    expect(field.getAttribute("aria-invalid")).not.toBe("true");
  });

  it("asks nothing at all when the host declared no list", () => {
    // A site that configured nothing keeps today's behaviour: the engine's
    // scheme allowlist is the only limit. Passing an empty policy here rather
    // than a refusing one is what makes that distinct from a lockdown.
    const editor = mount({ background: { image: true } });
    const field = fieldsOf("background").getByLabelText("Image link");

    fireEvent.change(field, { target: { value: REMOTE } });
    fireEvent.blur(field);

    expect(editor.applyAll).toHaveBeenCalledTimes(1);
  });

  it("carries the policy from the Inspector's Style tab, not just its own prop", () => {
    // The forwarding hop. `StyleInspectorPanel` taking a policy proves nothing
    // about the panel a host actually mounts, which is `InspectorPanel` — and
    // that is the component the page-builder plugin hands its derived policy.
    register({ background: { image: true } });
    const editor = editorFor(documentOf());
    render(<InspectorPanel editor={editor} policy={REFUSE} />);

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    const field = fieldsOf("background").getByLabelText("Image link");

    fireEvent.change(field, { target: { value: REMOTE } });
    fireEvent.blur(field);

    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(field.getAttribute("aria-invalid")).toBe("true");
  });
});

describe("the background image and gradient, which both write background-image", () => {
  it("draws the image picker for the image only, and the gradient as its own field", () => {
    // Both rows set `background-image`; only the image is a file to choose.
    mount({ background: { image: true, gradient: true } });
    // A block holding no blocks keeps its image behind "+ Image" while a
    // gradient is up front beside it.
    fireEvent.click(screen.getByRole("button", { name: "+ Image" }));
    expect(
      fieldsOf("background").getByRole("group", { name: "Image" })
    ).toBeTruthy();
    const gradient = fieldsOf("backgroundGradient");
    expect(gradient.queryByRole("textbox", { name: "Image link" })).toBeNull();
    expect(gradient.queryByRole("button", { name: /Choose/ })).toBeNull();
    // The gradient keeps the CSS value field it had.
    expect(gradient.getAllByRole("textbox")).toHaveLength(1);
  });
});

describe("the background image in the Inspector's Style tab", () => {
  it("reaches the host's media library, as the Content tab's controls do", () => {
    // Without the host's services the Style tab offers only a link, so a
    // Choose button here is the services reaching the tab.
    register({ background: { image: true } });
    const editor = editorFor(documentOf());
    const MediaPicker = () => null;
    render(
      <InspectorPanel
        editor={editor}
        contentServices={{ MediaPicker } as never}
      />
    );
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    expect(
      fieldsOf("background").getByRole("button", {
        name: "Choose Background image",
      })
    ).toBeTruthy();
  });
});

describe("the background size choices", () => {
  const withImage = {
    base: { [BASE_BREAKPOINT]: { background: { url: "/a.png" } } },
  } as NodeStyles;

  it("writes Fit's size and repeat on the block as ONE edit", () => {
    // One applied group is one entry in the history, so one undo takes both
    // back; a size written alone would leave the image tiling.
    const editor = mount({ background: { image: true } }, withImage);
    fireEvent.click(fieldsOf("background").getByRole("radio", { name: "Fit" }));
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    const ops = editor.applyAll.mock.calls[0]?.[0] as BuilderOp[];
    expect(ops).toHaveLength(1);
    expect(ops[0]).toEqual({
      kind: "update",
      id: "a",
      patch: {
        styles: {
          base: {
            [BASE_BREAKPOINT]: {
              background: {
                url: "/a.png",
                size: "contain",
                repeat: "no-repeat",
              },
            },
          },
        },
      },
    });
  });

  it("moves focus into a group of buttons from its label", () => {
    // The group is named by a container that takes no focus, so the label
    // hands focus to the group's tab stop: the choice in force, or the first.
    mount({ background: { image: true } }, withImage);
    const row = fieldsOf("background");
    const labelOf = (words: string) =>
      row
        .getByText(words, { selector: ".nx-style-inspector__field-label-text" })
        .closest("label") as HTMLElement;
    fireEvent.click(labelOf("Size"));
    expect(document.activeElement).toBe(
      row.getByRole("radio", { name: "Cover" })
    );
    fireEvent.click(labelOf("Position"));
    expect(document.activeElement).toBe(
      row.getByRole("radio", { name: "Top left" })
    );
  });

  it("sends Cover's size and repeat to a shared style as ONE change", () => {
    register({ background: { image: true } });
    const editor = editorFor(documentOf());
    const write = vi.fn(async (_change: unknown) => undefined);
    const target = {
      kind: "shared" as const,
      worn: [],
      style: {
        id: "c-card",
        name: "Card",
        slug: "card",
        className: ".nx-c-card",
        locked: false,
        inCode: false,
        styles: withImage,
      } as never,
      readOnly: undefined,
      write,
    };
    render(<StyleInspectorPanel editor={editor} target={target} />);
    fireEvent.click(
      fieldsOf("background").getByRole("radio", { name: "Cover" })
    );
    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledTimes(1);
    const change = write.mock.calls[0]?.[0];
    if (typeof change !== "function") throw new Error("no change");
    expect((change as (styles: NodeStyles) => unknown)(withImage)).toEqual({
      kind: "write",
      styles: {
        base: {
          [BASE_BREAKPOINT]: {
            background: {
              url: "/a.png",
              size: "cover",
              repeat: "no-repeat",
            },
          },
        },
      },
    });
  });
});

describe("a value the panel shows and could not remove", () => {
  /*
   * One shape at several sites: the panel renders a value that IS emitted on
   * the page while offering no action that removes it. Each test below is one
   * site, and the separating property is the same throughout — the author can
   * SEE what is set, and one action clears it.
   */

  it("keeps the panel for an UNREGISTERED block, clear-only", () => {
    // No `register` call at all. `compile-page.ts` walks every node and hands
    // `node.styles` to `envelopeRules` without asking the registry, so this
    // padding is on the page. The panel used to answer null here.
    const styles = {
      base: { [BASE_BREAKPOINT]: { padding: { blockStart: "12px" } } },
    } as NodeStyles;
    const editor = editorFor(documentOf(styles));
    render(<StyleInspectorPanel editor={editor} />);

    const padding = fieldsOf("padding");
    expect(padding.getByText("12px")).toBeDefined();
    // Not editable: no definition declares the property supported, so writing
    // a NEW value through a block that no longer exists is the opposite error.
    expect(padding.queryByDisplayValue("12px")).toBeNull();

    fireEvent.click(
      padding.getByRole("button", { name: "Clear Padding block start" })
    );

    expect(editor.applyAll).toHaveBeenCalledTimes(1);
  });

  it("shows a scalar no field can type, and clears it", () => {
    // `{ value: "12px" }` at a scalar position, which an import or the API can
    // write. The text projection of it is `""`, so the field read as UNSET
    // while the value compiled — and the one keystroke that would clear it,
    // emptying the field, was refused because the empty draft already equalled
    // that empty projection.
    const styles = {
      base: { [BASE_BREAKPOINT]: { fontSize: { value: "12px" } } },
    } as NodeStyles;
    const editor = mount({ typography: true }, styles);
    const fontSize = fieldsOf("fontSize");

    expect(fontSize.queryByRole("textbox")).toBeNull();
    expect(fontSize.getByText('{"value":"12px"}')).toBeDefined();

    fireEvent.click(fontSize.getByRole("button", { name: "Clear Font size" }));

    expect(editor.applyAll).toHaveBeenCalledTimes(1);
  });

  it("shows a value a SELECT has no item for, and clears it", () => {
    // A number stored where the leaf's vocabulary is keywords. The trigger has
    // no item to be current, so it rendered its "Not set" placeholder over a
    // live value — and the Clear button beside it was withheld for exactly the
    // same reason, because it keys off the same empty string.
    const styles = {
      base: { [BASE_BREAKPOINT]: { textAlign: 4 } },
    } as NodeStyles;
    const editor = mount({ typography: true }, styles);
    const textAlign = fieldsOf("textAlign");

    expect(textAlign.getByText("4")).toBeDefined();

    fireEvent.click(
      textAlign.getByRole("button", { name: "Clear Text align" })
    );

    expect(editor.applyAll).toHaveBeenCalledTimes(1);
  });

  it("withholds the form selector on a property the block no longer offers", () => {
    // `FormChoice` REMOVES what is stored at the union's position, which is
    // right while a property is editable and wrong once it is not: the selector
    // sat enabled beside the "no longer offers" notice, reading as "switch this
    // to corners" and deleting the value instead.
    const styles = {
      base: { [BASE_BREAKPOINT]: { borderRadius: "4px" } },
    } as NodeStyles;
    mount({ border: { line: true } }, styles);

    expect(
      document.querySelector('[data-not-offered="borderRadius"]')
    ).not.toBeNull();
    expect(
      document.querySelector('[data-form-choice="borderRadius"]')
    ).toBeNull();
  });

  it("says a stored value the block does not offer still applies, without claiming it once did", () => {
    // "No longer offers" read as a capability taken away, for a value written
    // through the API on a block that never had it, and left the author
    // guessing whether clearing it would change anything.
    const styles = {
      base: { [BASE_BREAKPOINT]: { borderRadius: "4px" } },
    } as NodeStyles;
    mount({ border: { line: true } }, styles);
    const notice = document.querySelector('[data-not-offered="borderRadius"]');
    expect(notice?.textContent).toBe(
      "This block doesn't offer Border radius. The value set here still applies; clearing it removes it."
    );
  });

  it("offers the form selector while the property IS still supported", () => {
    // The positive control for the test above. Without it, a panel that had
    // simply stopped rendering form selectors altogether would pass.
    mount({ border: { radius: true } });

    expect(
      document.querySelector('[data-form-choice="borderRadius"]')
    ).not.toBeNull();
  });

  it("puts back what the document holds when a draft only RE-SPELLS it", () => {
    // `0100` commits as the `100` (1) already stored, so `styleWriteOp` answers with no
    // op and the stored value never moves — which means the effect that syncs
    // the field cannot fire. The typed text stayed on screen, showing something
    // the document does not contain, until the panel remounted.
    const styles = {
      base: { [BASE_BREAKPOINT]: { opacity: 1 } },
    } as NodeStyles;
    const editor = mount({ effects: true }, styles);
    const field = screen.getByRole("textbox", { name: "Opacity" });

    fireEvent.change(field, { target: { value: "0100" } });
    fireEvent.blur(field);

    expect(editor.applyAll).not.toHaveBeenCalled();
    expect((field as HTMLInputElement).value).toBe("100");
  });

  it("KEEPS a refused draft, so the author can correct it", () => {
    // The other half of the rule above, and the reason it is three outcomes
    // rather than a boolean: resetting here would delete what the author typed
    // the instant they got it wrong.
    const styles = {
      base: { [BASE_BREAKPOINT]: { opacity: 1 } },
    } as NodeStyles;
    mount({ effects: true }, styles);
    const field = screen.getByRole("textbox", { name: "Opacity" });

    fireEvent.change(field, { target: { value: "12 furlongs" } });
    fireEvent.blur(field);

    expect((field as HTMLInputElement).value).toBe("12 furlongs");
    expect(field.getAttribute("aria-invalid")).toBe("true");
  });
});

describe("a free-form value the panel must let an author repair", () => {
  it("draws a TEXT FIELD for a free-form value the arm refuses on content", () => {
    // `fontStyle` is a keyword or a free-form value. `"oblique; color: red"` is
    // refused by both arms, and until the engine's rank learned to tell a
    // vocabulary refusal from a content one the catalog's first arm won — so
    // the author was handed a select, and the only way to repair the value was
    // to abandon it and choose a keyword instead.
    const styles = {
      base: { [BASE_BREAKPOINT]: { fontStyle: "oblique; color: red" } },
    } as NodeStyles;
    const editor = mount({ typography: true }, styles);
    const fontStyle = fieldsOf("fontStyle");

    const field = fontStyle.getByDisplayValue("oblique; color: red");
    fireEvent.change(field, { target: { value: "oblique 10deg" } });
    fireEvent.blur(field);

    // Repaired in place, which is the whole point: a select could only ever
    // have replaced the value with one of its three keywords.
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
  });

  it("still draws the KEYWORD control for a value the keyword arm accepts", () => {
    // The control that separates "the rank learned something" from "the panel
    // stopped drawing keyword controls and hands everything a text field".
    //
    // Which keyword control it is, is not the property under test. `fontStyle`
    // offers three short values, so it draws them as a group of buttons rather
    // than a menu — the discriminator here is that an accepted keyword does NOT
    // fall through to the free-form field the case above repairs in.
    const styles = {
      base: { [BASE_BREAKPOINT]: { fontStyle: "italic" } },
    } as NodeStyles;
    mount({ typography: true }, styles);

    expect(fieldsOf("fontStyle").queryByRole("textbox")).toBeNull();
    expect(
      fieldsOf("fontStyle").getByRole("button", { name: "Italic" })
    ).toBeDefined();
  });
});

describe("naming a value the panel cannot edit", () => {
  it("points the read-only group at the note explaining it", () => {
    // The group carries the property's name and a Clear button. Without this
    // the note beside it — the only thing saying WHY the value cannot be
    // edited — is never announced, so a screen-reader user meets a read-only
    // field with no account of what made it one.
    const styles = {
      base: { [BASE_BREAKPOINT]: { fontSize: { value: "12px" } } },
    } as NodeStyles;
    mount({ typography: true }, styles);

    const group = fieldsOf("fontSize").getByRole("group", {
      name: "Font size",
    });
    const describedBy = group.getAttribute("aria-describedby");

    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy as string)?.textContent).toBe(
      "No control here can edit this value. It is still on the page and can be cleared."
    );
  });
});

describe("the numeric affordances a simple measurement earns", () => {
  const withPadding = (value: string): NodeStyles =>
    ({
      base: { [BASE_BREAKPOINT]: { padding: { blockStart: value } } },
    }) as NodeStyles;

  it("steps a measurement with the arrow keys, keeping its unit", () => {
    const editor = mount({ spacing: true }, withPadding("12px"));
    const field = fieldsOf("padding").getByLabelText("Block start");

    fireEvent.keyDown(field, { key: "ArrowUp" });

    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]).toMatchObject({
      kind: "update",
      id: "a",
      patch: {
        styles: {
          base: { [BASE_BREAKPOINT]: { padding: { blockStart: "13px" } } },
        },
      },
    });
  });

  it("steps by ten with Shift, which is what every comparable editor does", () => {
    const editor = mount({ spacing: true }, withPadding("12px"));
    const field = fieldsOf("padding").getByLabelText("Block start");

    fireEvent.keyDown(field, { key: "ArrowDown", shiftKey: true });

    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]).toMatchObject({
      patch: {
        styles: {
          base: { [BASE_BREAKPOINT]: { padding: { blockStart: "2px" } } },
        },
      },
    });
  });

  it("LEAVES a value it cannot decompose entirely alone", () => {
    // The property the whole design exists for. A field that modelled the value
    // as a number and a unit would answer this keystroke with `0px` and destroy
    // an expression the author spent real effort on — silently, because the
    // result is a perfectly valid declaration.
    const editor = mount(
      { spacing: true },
      withPadding("clamp(1rem, 2vw, 3rem)")
    );
    const field = fieldsOf("padding").getByLabelText("Block start");

    fireEvent.keyDown(field, { key: "ArrowUp" });
    fireEvent.keyDown(field, { key: "ArrowDown", shiftKey: true });

    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(field).toHaveProperty("value", "clamp(1rem, 2vw, 3rem)");
  });

  it("declines a step the property would reject, rather than writing and being refused", () => {
    // `padding` takes no negative measurement, so stepping `0px` down has no
    // legal answer. The distinction the assertions draw is between DECLINING
    // and writing something the validator then rejects: both leave the document
    // untouched, so `apply` alone cannot tell them apart. A rejected write also
    // raises the refusal message beside the field, so its ABSENCE is what says
    // the step never happened — the author gets a key that quietly does
    // nothing, not an error for a value they never typed.
    const editor = mount({ spacing: true }, withPadding("0px"));
    const field = fieldsOf("padding").getByLabelText("Block start");

    fireEvent.keyDown(field, { key: "ArrowDown" });

    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(field).toHaveProperty("value", "0");
  });

  it("offers a unit menu only where the value is one measurement", () => {
    mount({ spacing: true }, withPadding("12px"));
    expect(
      fieldsOf("padding").getByLabelText("Unit for Padding block start")
    ).toBeDefined();

    cleanup();
    clearBlocks();
    mount({ spacing: true }, withPadding("auto"));
    // A menu rendered over `auto` could only offer no-ops, and a control that
    // silently does nothing is worse than one that is not drawn.
    expect(
      fieldsOf("padding").queryByLabelText("Unit for Padding block start")
    ).toBeNull();
  });

  it("names each side's unit menu for that side, not for the property", () => {
    // A composite draws one menu per side. Named from the property alone, all
    // four would announce "Unit for Padding" and a screen-reader user could not
    // tell which side a menu edits, so the distinctness is asserted by naming
    // two of them rather than by matching one string.
    mount({ spacing: true }, {
      base: {
        [BASE_BREAKPOINT]: {
          padding: { blockStart: "12px", blockEnd: "4px" },
        },
      },
    } as NodeStyles);
    const padding = fieldsOf("padding");

    expect(
      padding.getByLabelText("Unit for Padding block start")
    ).toBeDefined();
    expect(padding.getByLabelText("Unit for Padding block end")).toBeDefined();
  });

  it("keeps a stored unit the menu does not offer, rather than showing an empty one", () => {
    // `ch` is a valid length this build does not put in the menu. A controlled
    // select with no matching item renders a BLANK trigger over a value that is
    // doing something, so the stored unit is carried as its own item.
    mount({ spacing: true }, withPadding("12ch"));

    expect(
      fieldsOf("padding").getByLabelText("Unit for Padding block start")
    ).toHaveProperty("textContent", "ch");
  });

  it("leaves scientific notation to the plain field", () => {
    // `1e-3rem` is a legal value with no decimal count that both preserves it
    // and survives a step: composing one back rounds it to `0`. Declining is
    // what keeps it intact, so neither affordance is offered.
    const editor = mount({ spacing: true }, withPadding("1e-3rem"));
    const field = fieldsOf("padding").getByLabelText("Block start");

    fireEvent.keyDown(field, { key: "ArrowUp" });

    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(field).toHaveProperty("value", "1e-3rem");
    expect(
      fieldsOf("padding").queryByLabelText("Unit for Padding block start")
    ).toBeNull();
  });
});

describe("dragging a number field's label", () => {
  const withPadding = (value: string): NodeStyles =>
    ({
      base: { [BASE_BREAKPOINT]: { padding: { blockStart: value } } },
    }) as NodeStyles;

  /** A pointer event carrying the fields the gesture and React read. */
  function pointer(
    type: string,
    init: {
      clientX?: number;
      pointerType?: string;
      shiftKey?: boolean;
      altKey?: boolean;
    } = {}
  ): Event {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, {
      pointerId: 1,
      button: 0,
      clientX: init.clientX ?? 0,
      clientY: 0,
      pointerType: init.pointerType ?? "mouse",
      shiftKey: init.shiftKey ?? false,
      altKey: init.altKey ?? false,
    });
    return event;
  }

  /** The label naming one of padding's sides, and its field. */
  function side(name: string): { label: HTMLElement; field: HTMLInputElement } {
    const field = fieldsOf("padding").getByLabelText(name) as HTMLInputElement;
    const label = document.querySelector(`label[for="${field.id}"]`);
    if (!(label instanceof HTMLElement))
      throw new Error(`no label for ${name}`);
    return { label, field };
  }

  /** Press on the label, move through `xs`, and optionally release. */
  function drag(
    label: HTMLElement,
    xs: readonly number[],
    modifiers: { shiftKey?: boolean; altKey?: boolean } = {},
    release = true
  ): void {
    act(() => {
      label.dispatchEvent(pointer("pointerdown", { clientX: 100 }));
    });
    for (const x of xs) {
      act(() => {
        document.dispatchEvent(
          pointer("pointermove", { clientX: 100 + x, ...modifiers })
        );
      });
    }
    if (!release) return;
    act(() => {
      document.dispatchEvent(
        pointer("pointerup", { clientX: 100 + (xs.at(-1) ?? 0) })
      );
    });
  }

  const written = (editor: ReturnType<typeof mount>) =>
    editor.applyAll.mock.calls.map(
      call => JSON.stringify(call[0]).match(/"blockStart":("[^"]*")/)?.[1]
    );

  it("marks the label as draggable on a field holding one measurement", () => {
    mount({ spacing: true }, withPadding("12px"));
    const { label } = side("Block start");
    expect(label.hasAttribute("data-scrub")).toBe(true);
    // Out of the admin's `[data-slot="label"]` pointer cursor, which would
    // hide the resize cursor, and still the field's label.
    expect(label.hasAttribute("data-slot")).toBe(false);
    expect(label.tagName).toBe("LABEL");
  });

  it("does not mark a label whose value is not one measurement", () => {
    mount({ spacing: true }, withPadding("clamp(1rem, 2vw, 3rem)"));
    const { label } = side("Block start");
    expect(label.hasAttribute("data-scrub")).toBe(false);
    expect(label.getAttribute("data-slot")).toBe("label");
  });

  it("shows the value in the field at once, and writes the release's value", () => {
    const editor = mount({ spacing: true }, withPadding("12px"));
    const { label, field } = side("Block start");

    drag(label, [6, 10, 20], {}, false);
    // In the field at once. The document follows at the next frame
    // (`inspector-panel.live-typing.test`), and no frame has run here.
    expect(field.value).toBe("32");
    expect(editor.applyAll).not.toHaveBeenCalled();

    act(() => {
      document.dispatchEvent(pointer("pointerup", { clientX: 120 }));
    });
    expect(written(editor)).toEqual(['"32px"']);
  });

  it("treats a press that stays inside the dead zone as a click, writing nothing", () => {
    const editor = mount({ spacing: true }, withPadding("12px"));
    const { label, field } = side("Block start");

    drag(label, [2, 3]);

    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(field.value).toBe("12");
  });

  it("steps by ten with Shift and by a tenth with Alt", () => {
    const shifted = mount({ spacing: true }, withPadding("12px"));
    drag(side("Block start").label, [5], { shiftKey: true });
    expect(written(shifted)).toEqual(['"62px"']);

    cleanup();
    clearBlocks();
    const fine = mount({ spacing: true }, withPadding("12px"));
    drag(side("Block start").label, [5], { altKey: true });
    expect(written(fine)).toEqual(['"12.5px"']);
  });

  it("keeps the field's unit, and rests at what the property takes", () => {
    const editor = mount({ spacing: true }, withPadding("2rem"));
    // Padding takes no negative length: dragged far left it rests at zero.
    drag(side("Block start").label, [-40]);
    expect(written(editor)).toEqual(['"0rem"']);
  });

  it("restores the value on Escape and writes nothing", () => {
    const editor = mount({ spacing: true }, withPadding("12px"));
    const { label, field } = side("Block start");

    drag(label, [30], {}, false);
    expect(field.value).toBe("42");
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", cancelable: true })
      );
    });
    act(() => {
      document.dispatchEvent(pointer("pointerup", { clientX: 130 }));
    });

    expect(field.value).toBe("12");
    expect(editor.applyAll).not.toHaveBeenCalled();
  });

  it("writes the value at the release, where the last move fell short of it", () => {
    const editor = mount({ spacing: true }, withPadding("12px"));
    drag(side("Block start").label, [10], {}, false);
    act(() => {
      document.dispatchEvent(pointer("pointerup", { clientX: 125 }));
    });
    expect(written(editor)).toEqual(['"37px"']);
  });

  it("puts the value back when the pointer is cancelled mid-drag, writing nothing", () => {
    const editor = mount({ spacing: true }, withPadding("12px"));
    const { label, field } = side("Block start");

    drag(label, [30], {}, false);
    expect(field.value).toBe("42");
    act(() => {
      document.dispatchEvent(pointer("pointercancel", { clientX: 130 }));
    });

    expect(field.value).toBe("12");
    expect(editor.applyAll).not.toHaveBeenCalled();
  });

  it("writes nothing from the focused field while the drag owns its value", () => {
    // Focus stays in the field through the press, so its blur can come
    // mid-drag: it must not write the preview, leaving the release to write
    // once.
    const editor = mount({ spacing: true }, withPadding("12px"));
    const { label, field } = side("Block start");
    field.focus();

    drag(label, [20], {}, false);
    act(() => {
      field.blur();
    });
    expect(editor.applyAll).not.toHaveBeenCalled();

    act(() => {
      document.dispatchEvent(pointer("pointerup", { clientX: 120 }));
    });
    expect(written(editor)).toEqual(['"32px"']);
  });

  it("ends a drag unwritten when another block is selected under it", () => {
    // The drag's value came from the old block, so neither block is
    // written and the field shows the new one's, whether the row is drawn
    // afresh for it (section bodies are keyed by block) or reused.
    register({ spacing: true });
    const document = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "a",
          type: "acme/box",
          version: 1,
          props: {},
          styles: withPadding("12px"),
        },
        {
          id: "b",
          type: "acme/box",
          version: 1,
          props: {},
          styles: withPadding("40px"),
        },
      ],
    } as unknown as BlockDocument;
    const first = editorFor(document, "a");
    const { rerender } = render(<StyleInspectorPanel editor={first} />);
    drag(side("Block start").label, [10], {}, false);
    expect(side("Block start").field.value).toBe("22");

    const second = editorFor(document, "b");
    rerender(<StyleInspectorPanel editor={second} />);
    act(() => {
      window.document.dispatchEvent(pointer("pointerup", { clientX: 110 }));
    });

    expect(first.applyAll).not.toHaveBeenCalled();
    expect(second.applyAll).not.toHaveBeenCalled();
    expect(side("Block start").field.value).toBe("40");
  });

  it("does not scrub on touch, so a tap still reaches the field", () => {
    const editor = mount({ spacing: true }, withPadding("12px"));
    const { label } = side("Block start");

    const press = pointer("pointerdown", {
      clientX: 100,
      pointerType: "touch",
    });
    act(() => {
      label.dispatchEvent(press);
    });
    act(() => {
      document.dispatchEvent(pointer("pointermove", { clientX: 140 }));
      document.dispatchEvent(pointer("pointerup", { clientX: 140 }));
    });

    // Not prevented, so the browser's tap and scroll go on as they would.
    expect(press.defaultPrevented).toBe(false);
    expect(editor.applyAll).not.toHaveBeenCalled();
  });

  it("starts an empty field from zero in the field's unit", () => {
    const editor = mount({ spacing: true });
    drag(side("Block start").label, [8]);
    expect(written(editor)).toEqual(['"8px"']);
  });

  it("steps by a tenth with Alt on the arrow keys too", () => {
    const editor = mount({ spacing: true }, withPadding("12px"));
    fireEvent.keyDown(side("Block start").field, {
      key: "ArrowUp",
      altKey: true,
    });
    expect(written(editor)).toEqual(['"12.1px"']);
  });
});

describe("what the arrow keys do and do not claim", () => {
  const withPadding = (value: string): NodeStyles =>
    ({
      base: { [BASE_BREAKPOINT]: { padding: { blockStart: value } } },
    }) as NodeStyles;

  it("steps the DRAFT an author is mid-edit on, not the stored value", () => {
    // A text input has no numeric fallback, so declining here would leave the
    // arrow doing nothing precisely while the field is being used — and reading
    // `stored` instead would step from a value the author has already moved on
    // from, discarding what they typed.
    const editor = mount({ spacing: true }, withPadding("12px"));
    const field = fieldsOf("padding").getByLabelText("Block start");

    fireEvent.change(field, { target: { value: "20px" } });
    fireEvent.keyDown(field, { key: "ArrowUp" });

    // The typed 20px, written as it was typed, then ONE op for the step.
    expect(editor.applyAll).toHaveBeenCalledTimes(2);
    expect(editor.applyAll.mock.calls[1]?.[0]?.[0]).toMatchObject({
      patch: {
        styles: {
          base: { [BASE_BREAKPOINT]: { padding: { blockStart: "21px" } } },
        },
      },
    });
    expect(field).toHaveProperty("value", "21");
  });

  it("leaves an arrow to the IME while a composition is in progress", () => {
    // An IME uses the arrows to move through conversion candidates. Stepping
    // there edits the style AND suppresses the candidate move, so the author
    // loses the keystroke twice over. The shortcut manager states the same rule.
    const editor = mount({ spacing: true }, withPadding("12px"));
    const field = fieldsOf("padding").getByLabelText("Block start");

    fireEvent.keyDown(field, { key: "ArrowUp", isComposing: true });

    expect(editor.applyAll).not.toHaveBeenCalled();
  });

  it.each(["ctrlKey", "metaKey"])(
    "leaves %s+Arrow to the platform",
    modifier => {
      // These chords are OS, browser and assistive-navigation shortcuts.
      // Claiming one mutates a style and adds an undo entry from a keystroke
      // the author aimed somewhere else entirely. Alt is a field's fine step,
      // as on a label drag: see "dragging a number field's label".
      const editor = mount({ spacing: true }, withPadding("12px"));
      const field = fieldsOf("padding").getByLabelText("Block start");

      fireEvent.keyDown(field, { key: "ArrowUp", [modifier]: true });

      expect(editor.applyAll).not.toHaveBeenCalled();
    }
  );

  it("swaps the unit on the quantity the AUTHOR is looking at", () => {
    // Two controls edit one value. With the draft private to the text field,
    // the menu read `stored` instead — so typing `20` over `12px` and then
    // picking `rem` committed `12rem`, silently discarding the 20 on screen.
    // `20` alone is refused on blur (padding takes no unitless number), which
    // is exactly why the stale value was still there to be composed from.
    const editor = mount({ spacing: true }, withPadding("12px"));
    const padding = fieldsOf("padding");
    const field = padding.getByLabelText("Block start");

    fireEvent.change(field, { target: { value: "20" } });
    fireEvent.blur(field);
    fireEvent.click(padding.getByLabelText("Unit for Padding block start"));
    fireEvent.click(screen.getByRole("option", { name: "rem" }));

    const written = editor.applyAll.mock.calls.at(-1)?.[0]?.[0] as {
      patch?: {
        styles?: Record<string, Record<string, Record<string, unknown>>>;
      };
    };
    const side = written.patch?.styles?.base?.[BASE_BREAKPOINT]?.padding as
      | { blockStart?: unknown }
      | undefined;
    expect(side?.blockStart).toBe("20rem");
  });

  it("points a refusal at the unit menu as well as the field", () => {
    // A unit change can be refused, and the message explaining it is rendered
    // once for the whole field. A screen-reader user who returns to the MENU is
    // otherwise sitting on the control that failed with nothing saying so.
    // `-5px` is refused because `padding` takes no negative measurement, and it
    // is still A MEASUREMENT — which matters, because the menu follows the
    // draft. A refusal that leaves unparseable text behind removes the menu
    // legitimately, so it could not carry a description at all.
    mount({ spacing: true }, withPadding("12px"));
    const padding = fieldsOf("padding");
    const field = padding.getByLabelText("Block start");

    fireEvent.change(field, { target: { value: "-5px" } });
    fireEvent.blur(field);

    // Asserted unconditionally. Guarding this on the menu being present would
    // pass in the world where it is absent — which is the world the assertion
    // is supposed to rule out — so the menu is required first and described
    // second.
    const unit = padding.getByLabelText("Unit for Padding block start");
    const description = field.getAttribute("aria-describedby");
    expect(description).not.toBeNull();
    expect(unit.getAttribute("aria-describedby")).toBe(description);
    expect(unit.getAttribute("aria-invalid")).toBe("true");
  });

  it("declines precision the formatter cannot round, rather than throwing", () => {
    // The engine accepts more fractional digits than `toFixed` takes, so
    // composing one would raise a RangeError in the middle of a keystroke.
    const editor = mount(
      { spacing: true },
      withPadding(`0.${"1".repeat(101)}px`)
    );
    const field = fieldsOf("padding").getByLabelText("Block start");

    expect(() => fireEvent.keyDown(field, { key: "ArrowUp" })).not.toThrow();
    expect(editor.applyAll).not.toHaveBeenCalled();
  });
});

describe("a length field's unit", () => {
  /**
   * The box as a component's top block, which goes wherever the component is
   * placed: no parent is known, so "Inside its parent" draws no Width and
   * Size keeps its own, the length field these cases type in. In a page,
   * that Width is drawn under "Inside its parent" instead.
   */
  function mount(
    supports: Record<string, boolean | Record<string, boolean>>,
    styles?: NodeStyles
  ) {
    register(supports);
    const editor = editorFor({ ...documentOf(styles), kind: "component" });
    render(<StyleInspectorPanel editor={editor} />);
    return editor;
  }

  /** Width inherited from a class `.card`, nothing stored on the box. */
  function mountCardedWidth(value: string): void {
    register({ dimensions: true });
    const editor = editorFor({
      formatVersion: 1,
      // A component's top block, as `mount` above says why.
      kind: "component",
      nodes: [
        {
          id: "a",
          type: "acme/box",
          version: 1,
          props: {},
          classes: ["cls-1"],
        },
      ],
    } as never);
    render(
      <StyleInspectorPanel
        editor={editor}
        cascade={
          {
            nodes: editor.document.nodes,
            entries: [
              {
                origin: { kind: "class", id: "cls-1", slug: "card" },
                property: "width",
                value,
                state: "base",
                breakpoint: BASE_BREAKPOINT,
              },
            ],
          } as never
        }
      />
    );
  }

  it("commits a bare number in the unit beside it, px unless another is chosen", () => {
    // "24" was refused as "not a length".
    const editor = mount({ dimensions: true });
    const width = fieldsOf("width").getByLabelText("Width");
    fireEvent.change(width, { target: { value: "24" } });
    fireEvent.blur(width);
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).toContain(
      '"width":"24px"'
    );
  });

  it("shows the unit menu while the field is empty, on px", () => {
    mount({ dimensions: true });
    const unit = fieldsOf("width").getByLabelText("Unit for Width");
    expect(unit.textContent).toBe("px");
  });

  it("takes a unit chosen before a number is typed", () => {
    const editor = mount({ dimensions: true });
    fireEvent.click(fieldsOf("width").getByLabelText("Unit for Width"));
    fireEvent.click(screen.getByRole("option", { name: "rem" }));
    // Nothing to write yet: the field is empty.
    expect(editor.applyAll).not.toHaveBeenCalled();
    const width = fieldsOf("width").getByLabelText("Width");
    fireEvent.change(width, { target: { value: "2" } });
    fireEvent.blur(width);
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).toContain(
      '"width":"2rem"'
    );
  });

  it("shows a stored length's number in the field and its unit in the suffix", () => {
    // "240px" in the field beside "px" said the unit twice.
    const styles = {
      base: { [BASE_BREAKPOINT]: { width: "2rem" } },
    } as NodeStyles;
    const editor = mount({ dimensions: true }, styles);
    const width = fieldsOf("width").getByLabelText("Width") as HTMLInputElement;
    expect(width.value).toBe("2");
    expect(fieldsOf("width").getByLabelText("Unit for Width").textContent).toBe(
      "rem"
    );
    // A new number keeps the stored unit, not px.
    fireEvent.change(width, { target: { value: "3" } });
    fireEvent.blur(width);
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).toContain(
      '"width":"3rem"'
    );
  });

  it("steps the number with the arrow keys in the unit shown", () => {
    const styles = {
      base: { [BASE_BREAKPOINT]: { width: "10px" } },
    } as NodeStyles;
    const editor = mount({ dimensions: true }, styles);
    fireEvent.keyDown(fieldsOf("width").getByLabelText("Width"), {
      key: "ArrowUp",
    });
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).toContain(
      '"width":"11px"'
    );
  });

  it("hints at what an unset size is, Auto or None, not a number that reads like a default", () => {
    // "16" beside Width read as a real default; unset, a width is auto and a
    // max width none.
    mount({ dimensions: true });
    const hint = (label: string, property: string) =>
      (fieldsOf(property).getByLabelText(label) as HTMLInputElement)
        .placeholder;
    expect(hint("Width", "width")).toBe("Auto");
    expect(hint("Height", "height")).toBe("Auto");
    expect(hint("Max width", "maxWidth")).toBe("None");
  });

  it("hints at a number alone for a length whose unset value is not a word", () => {
    // Margin allows `auto` but starts at 0, so its hint stays a number.
    mount({ spacing: true });
    const top = fieldsOf("padding").getByLabelText(
      "Block start"
    ) as HTMLInputElement;
    expect(top.placeholder).not.toBe("Auto");
  });

  it("shows a stored keyword once, in the suffix, not again in the field", () => {
    const styles = {
      base: { [BASE_BREAKPOINT]: { width: "auto" } },
    } as NodeStyles;
    mount({ dimensions: true }, styles);
    const width = fieldsOf("width").getByLabelText("Width") as HTMLInputElement;
    expect(width.value).toBe("");
    expect(width.placeholder).toBe("");
    // In words, as every keyword is offered.
    expect(fieldsOf("width").getByLabelText("Unit for Width").textContent).toBe(
      keywordLabel("width", "auto")
    );
  });

  it("keeps the suffix for every bare number the commit will take", () => {
    // ".5" is committed with the unit shown, so the unit stays shown.
    mount({ dimensions: true });
    const width = fieldsOf("width").getByLabelText("Width");
    fireEvent.change(width, { target: { value: ".5" } });
    expect(fieldsOf("width").queryByLabelText("Unit for Width")).not.toBeNull();
  });

  it("draws no unit beside an inherited value that is not a measurement", () => {
    // An inherited "auto" or "clamp(…)" beside "px" read "auto px".
    mountCardedWidth("clamp(1rem, 2vw, 3rem)");
    expect(fieldsOf("width").queryByLabelText("Unit for Width")).toBeNull();
  });

  it("shows a unit chosen over a stored keyword, writing nothing until a number", () => {
    const styles = {
      base: { [BASE_BREAKPOINT]: { width: "auto" } },
    } as NodeStyles;
    const editor = mount({ dimensions: true }, styles);
    fireEvent.click(fieldsOf("width").getByLabelText("Unit for Width"));
    fireEvent.click(screen.getByRole("option", { name: "rem" }));
    expect(fieldsOf("width").getByLabelText("Unit for Width").textContent).toBe(
      "rem"
    );
    expect(editor.applyAll).not.toHaveBeenCalled();
  });

  it("never shows an inherited length beside a different pending unit", () => {
    // "2px" beside "rem" read as one value it is not.
    mountCardedWidth("2px");
    fireEvent.click(fieldsOf("width").getByLabelText("Unit for Width"));
    fireEvent.click(screen.getByRole("option", { name: "rem" }));
    const width = fieldsOf("width").getByLabelText(
      /^Width/
    ) as HTMLInputElement;
    expect(width.placeholder).not.toContain("px");
  });

  /** Type into Width, then move focus to its unit menu, as a click does. */
  function typeThenFocusUnit(text: string) {
    const width = fieldsOf("width").getByLabelText(/^Width/);
    const trigger = fieldsOf("width").getByLabelText("Unit for Width");
    fireEvent.focus(width);
    fireEvent.change(width, { target: { value: text } });
    fireEvent.blur(width, { relatedTarget: trigger });
    return trigger;
  }

  it("writes the number with the unit chosen after it", () => {
    // The typed "20" is written as "20px" as it is typed, and the unit picked
    // next writes "20rem" in the same run of typing: one undo step for the
    // gesture, which `inspector-panel.live-typing.test.tsx` counts against
    // the real history.
    const editor = mount({ dimensions: true });
    const trigger = typeThenFocusUnit("20");
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("option", { name: "rem" }));
    expect(editor.applyAll).toHaveBeenCalledTimes(2);
    // Both writes are the block's width, in order: the number as typed, then
    // the unit chosen for it.
    const widthWritten = (call: number) =>
      editor.applyAll.mock.calls[call]?.[0];
    const widthOp = (value: string) => [
      expect.objectContaining({
        kind: "update",
        id: "a",
        patch: expect.objectContaining({
          styles: expect.objectContaining({
            base: expect.objectContaining({
              base: expect.objectContaining({ width: value }),
            }),
          }),
        }),
      }),
    ];
    expect(widthWritten(0)).toEqual(widthOp("20px"));
    expect(widthWritten(1)).toEqual(widthOp("20rem"));
  });

  it("still writes the typed number when the menu closes with no choice", () => {
    const editor = mount({ dimensions: true });
    const trigger = typeThenFocusUnit("20");
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).toContain(
      '"width":"20px"'
    );
  });

  it("still writes the typed number when focus moves past the menu", () => {
    const editor = mount({ dimensions: true });
    const trigger = typeThenFocusUnit("20");
    fireEvent.blur(trigger, { relatedTarget: document.body });
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).toContain(
      '"width":"20px"'
    );
  });

  it("keeps a unit while it is being typed", () => {
    // "2c" on the way to "2ch" was cut to "2", so no letter unit could be
    // typed at all.
    const editor = mount({ dimensions: true });
    const width = fieldsOf("width").getByLabelText(
      /^Width/
    ) as HTMLInputElement;
    fireEvent.focus(width);
    fireEvent.change(width, { target: { value: "2c" } });
    expect(width.value).toBe("2c");
    fireEvent.change(width, { target: { value: "2ch" } });
    expect(width.value).toBe("2ch");
    fireEvent.blur(width);
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).toContain(
      '"width":"2ch"'
    );
  });

  it("shows a unit being typed once, in the field, not again beside it", () => {
    // "2ch" in the field beside a "ch" suffix read as "2ch ch".
    mount({ dimensions: true });
    const width = fieldsOf("width").getByLabelText(
      /^Width/
    ) as HTMLInputElement;
    const trigger = fieldsOf("width").getByLabelText("Unit for Width");
    fireEvent.focus(width);
    fireEvent.change(width, { target: { value: "2ch" } });
    expect(width.value).toBe("2ch");
    expect(trigger.textContent).toBe("");
    fireEvent.blur(width);
    expect(width.value).toBe("2");
    expect(trigger.textContent).toBe("ch");
  });

  it("writes a held number when the field goes away with its menu open", () => {
    // Selecting another block unmounts the field with no close from the menu.
    const editor = mount({ dimensions: true });
    const trigger = typeThenFocusUnit("20");
    fireEvent.click(trigger);
    cleanup();
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).toContain(
      '"width":"20px"'
    );
  });

  it("drops a held number once the stored value moves under it", () => {
    // An undo while the menu is open must not be reversed when it closes.
    register({ dimensions: true });
    // A component's top block, as `mount` above says why.
    const before = editorFor({ ...documentOf(), kind: "component" });
    const view = render(<StyleInspectorPanel editor={before} />);
    const trigger = typeThenFocusUnit("20");
    const after = editorFor({
      ...documentOf({
        base: { [BASE_BREAKPOINT]: { width: "50px" } },
      } as NodeStyles),
      kind: "component",
    });
    // The typing itself was written as it went in.
    expect(before.applyAll).toHaveBeenCalledTimes(1);
    view.rerender(<StyleInspectorPanel editor={after} />);
    fireEvent.blur(trigger, { relatedTarget: document.body });
    expect(before.applyAll).toHaveBeenCalledTimes(1);
    expect(after.applyAll).not.toHaveBeenCalled();
  });

  it("offers the property's keywords after its units", () => {
    const editor = mount({ dimensions: true });
    fireEvent.click(fieldsOf("width").getByLabelText("Unit for Width"));
    fireEvent.click(screen.getByRole("option", { name: "Auto" }));
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).toContain(
      '"width":"auto"'
    );
  });
});

describe("a side or a corner, in plain words", () => {
  const LTR = { writingMode: "horizontal-tb", direction: "ltr" };
  /** The visible names of one property's controls, on an element whose axes are known or not. */
  function sideLabels(
    property: string,
    supports: Record<string, boolean | Record<string, boolean>>,
    orientation: { writingMode: string; direction: string } | undefined,
    styles?: NodeStyles
  ): (string | null)[] {
    register(supports);
    render(
      <StyleInspectorPanel
        editor={editorFor(documentOf(styles))}
        {...(orientation === undefined ? {} : { sideOrientation: orientation })}
      />
    );
    // A border's width is one value until "Same on all sides" is turned off.
    const linked = screen.queryByRole("button", { name: "Same on all sides" });
    if (linked?.getAttribute("aria-pressed") === "true")
      fireEvent.click(linked);
    return Array.from(
      document.querySelectorAll(
        `[data-property="${property}"] .nx-style-inspector__field-label-text`
      )
    ).map(label => label.textContent);
  }

  it("names a border's sides Top, Right, Bottom and Left", () => {
    // "Block start" and "Inline end" are CSS's logical words, not an
    // author's. Named for a left-to-right horizontal element unless the
    // canvas says otherwise, going round the box.
    const labels = sideLabels("border", { border: true }, LTR);
    expect(labels.slice(0, 4)).toEqual(["Top", "Right", "Bottom", "Left"]);
  });

  it("names them from the element's direction, its inline start Right on a right-to-left page", () => {
    const labels = sideLabels(
      "border",
      { border: true },
      {
        writingMode: "horizontal-tb",
        direction: "rtl",
      }
    );
    expect(labels.slice(0, 4)).toEqual(["Top", "Right", "Bottom", "Left"]);
  });

  it("keeps the logical words until the canvas has said which way the element runs", () => {
    // A guessed "Left" is wrong on a right-to-left or vertical page; the
    // logical word is true on every page. In the shorthand's order.
    const labels = sideLabels("border", { border: true }, undefined);
    expect(labels.slice(0, 4)).toEqual([
      "Block start",
      "Inline end",
      "Block end",
      "Inline start",
    ]);
  });

  it("hints at a border's width as a border is drawn, not as a length in general", () => {
    // "16px" read as a heavy frame where a border is usually a hairline.
    mount({ border: true });
    const top = document.querySelector<HTMLInputElement>(
      '[data-property="border"] input'
    );
    expect(top?.placeholder).toBe("1");
  });

  it("names a radius's corners Top left and the rest", () => {
    const styles = {
      base: {
        [BASE_BREAKPOINT]: {
          borderRadius: {
            startStart: "1px",
            startEnd: "2px",
            endStart: "3px",
            endEnd: "4px",
          },
        },
      },
    } as NodeStyles;
    const labels = sideLabels(
      "borderRadius",
      { border: { radius: true } },
      LTR,
      styles
    );
    expect(labels).toEqual([
      "Top left",
      "Top right",
      "Bottom left",
      "Bottom right",
    ]);
  });
});

describe("a property named like its section", () => {
  it("draws no heading of its own, which would repeat the section's", () => {
    // "Border" over the border's sides, inside the section titled Border,
    // said the same word twice in a row.
    mount({ border: true });
    const heading = document.querySelector(
      '[data-property="border"] .nx-style-inspector__property-label'
    );
    expect(document.querySelector('[data-property="border"]')).not.toBeNull();
    expect(heading).toBeNull();
  });

  it("keeps the heading of a property its section does not name", () => {
    mount({ spacing: true });
    // Padding's four sides, in the section titled Spacing.
    const heading = document.querySelector(
      '[data-property="padding"] .nx-style-inspector__property-label'
    );
    expect(heading?.textContent).toBe("Padding");
  });
});

describe("where a control's value came from", () => {
  /** The dot for one property's single control. */
  /** The field's provenance mark: the dot, or the tag an inherited value wears. */
  const dotIn = (property: string) =>
    document.querySelector(
      `[data-property="${property}"] :is(.nx-style-inspector__provenance, [data-source-tag])`
    );

  /**
   * A trace entry as the compiler records one.
   *
   * Hand-built rather than compiled, because these tests are about the WIRING —
   * that the panel resolves one subject, asks per control and renders the
   * answer. Whether the cascade itself is read correctly is
   * `style-provenance.test.ts`'s question and is settled there.
   */
  const entry = (over: Record<string, unknown> = {}) =>
    ({
      origin: { kind: "node", id: "a" },
      property: "color",
      value: "#111",
      state: "base",
      breakpoint: BASE_BREAKPOINT,
      ...over,
    }) as never;

  function mountWithTrace(entries: readonly unknown[] | undefined) {
    register({ color: true });
    const editor = editorFor(
      documentOf({ base: { [BASE_BREAKPOINT]: { color: "#111" } } })
    );
    render(
      <StyleInspectorPanel
        editor={editor}
        {...(entries === undefined
          ? {}
          : {
              // The cascade's tree is this document's own here: the harness
              // builds a document that needs no repair, so the prepared tree and
              // the stored one are the same nodes. Passing the editor's is what
              // makes these tests about the WIRING rather than about
              // preparation, which has its own suite.
              cascade: {
                entries,
                nodes: editor.document.nodes,
              } as never,
            })}
      />
    );
    return editor;
  }

  /** A box carrying `.card` and nothing stored, so every value it shows is inherited. */
  function mountCarded(
    entries: readonly unknown[],
    supports: Record<string, boolean | Record<string, boolean>>
  ): void {
    register(supports);
    const editor = editorFor({
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "a",
          type: "acme/box",
          version: 1,
          props: {},
          classes: ["cls-1"],
        },
      ],
    } as never);
    render(
      <StyleInspectorPanel
        editor={editor}
        cascade={{ nodes: editor.document.nodes, entries } as never}
      />
    );
  }
  const fromCard = (over: Record<string, unknown>) =>
    entry({ origin: { kind: "class", id: "cls-1", slug: "card" }, ...over });
  const sourceIn = (property: string) =>
    document.querySelector(`[data-property="${property}"] [data-source-tag]`)
      ?.textContent;

  it("lays out a shared target's controls by its own display, not the block's", () => {
    // Card stores `display: flex`; this block overrides it to `block`. While
    // Card is the target, its flex controls are the ones being edited, so
    // they show, though the block on the canvas is not a flex container.
    register({ layout: true });
    const editor = editorFor({
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "a",
          type: "acme/box",
          version: 1,
          props: {},
          classes: ["cls-1"],
          styles: { base: { [BASE_BREAKPOINT]: { display: "block" } } },
        },
      ],
    } as never);
    const cardStyles = {
      base: { [BASE_BREAKPOINT]: { display: "flex", ...RAW_LAYOUT } },
    } as NodeStyles;
    const target = {
      kind: "shared" as const,
      worn: [],
      style: { id: "cls-1", name: "Card", styles: cardStyles } as never,
      readOnly: undefined,
      write: async () => undefined,
    };
    render(
      <StyleInspectorPanel
        editor={editor}
        target={target}
        cascade={
          {
            nodes: editor.document.nodes,
            entries: [
              fromCard({ property: "display", value: "flex" }),
              entry({ property: "display", value: "block" }),
            ],
          } as never
        }
      />
    );
    expect(
      screen.queryByRole("radiogroup", { name: "Justify" })
    ).not.toBeNull();
  });

  it("says a block's tablet value overrides its style's wider value", () => {
    // Card sets opacity for every width; this block sets its own at tablet.
    // At tablet the block's value covers Card's, so the line names Card,
    // though Card stores nothing at the tablet address itself.
    register({ effects: true });
    const editor = editorFor({
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "a",
          type: "acme/box",
          version: 1,
          props: {},
          classes: ["cls-1"],
          styles: { base: { tablet: { opacity: 0.2 } } },
        },
      ],
    } as never);
    const target = {
      kind: "block" as const,
      worn: [
        {
          id: "cls-1",
          name: "Card",
          styles: { base: { [BASE_BREAKPOINT]: { opacity: 0.5 } } },
        } as never,
      ],
    };
    render(
      <StyleInspectorPanel
        editor={editor}
        target={target}
        breakpoints={
          {
            viewport: [{ id: "tablet", label: "Tablet", maxWidth: 991 }],
            container: [],
          } as never
        }
        breakpoint={"tablet" as never}
        previewContainer="nx-preview-viewport"
        liveBreakpoints={[BASE_BREAKPOINT, "tablet"] as never}
        cascade={
          {
            nodes: editor.document.nodes,
            entries: [
              fromCard({ property: "opacity", value: "0.5" }),
              entry({
                property: "opacity",
                value: "0.2",
                breakpoint: "tablet",
              }),
            ],
          } as never
        }
      />
    );
    expect(
      document.querySelector('[data-shared-line="override"]')?.textContent
    ).toContain("overrides\u00a0Card");
  });

  it("keeps the canvas's viewport tier when weighing Reset at a container tier", () => {
    // Editing the small-container tier while the canvas is at tablet width:
    // Reset there shows the block's own tablet value, not Card's, so the
    // line names no style.
    register({ effects: true });
    const editor = editorFor({
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "a",
          type: "acme/box",
          version: 1,
          props: {},
          classes: ["cls-1"],
          styles: {
            base: { tablet: { opacity: 0.3 }, "cq-sm": { opacity: 0.2 } },
          },
        },
      ],
    } as never);
    const target = {
      kind: "block" as const,
      worn: [
        {
          id: "cls-1",
          name: "Card",
          styles: { base: { [BASE_BREAKPOINT]: { opacity: 0.5 } } },
        } as never,
      ],
    };
    render(
      <StyleInspectorPanel
        editor={editor}
        target={target}
        breakpoints={
          {
            viewport: [{ id: "tablet", label: "Tablet", maxWidth: 991 }],
            container: [{ id: "cq-sm", label: "Small", maxWidth: 400 }],
          } as never
        }
        breakpoint={"cq-sm" as never}
        previewContainer="nx-preview-viewport"
        liveBreakpoints={[BASE_BREAKPOINT, "tablet"] as never}
        cascade={
          {
            nodes: editor.document.nodes,
            entries: [
              fromCard({ property: "opacity", value: "0.5" }),
              entry({
                property: "opacity",
                value: "0.3",
                breakpoint: "tablet",
              }),
              entry({ property: "opacity", value: "0.2", breakpoint: "cq-sm" }),
            ],
          } as never
        }
      />
    );
    expect(
      screen.getByRole("slider", { name: "Opacity slider" })
    ).toBeDefined();
    expect(document.querySelector('[data-shared-line="override"]')).toBeNull();
  });

  it("names no style when the block's own wider value is what Reset would show", () => {
    register({ effects: true });
    const editor = editorFor({
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "a",
          type: "acme/box",
          version: 1,
          props: {},
          classes: ["cls-1"],
          styles: {
            base: {
              [BASE_BREAKPOINT]: { opacity: 0.4 },
              tablet: { opacity: 0.2 },
            },
          },
        },
      ],
    } as never);
    // Card stores a tablet value too, which the exact address would find:
    // the block's own base value sits between them in the cascade.
    const target = {
      kind: "block" as const,
      worn: [
        {
          id: "cls-1",
          name: "Card",
          styles: { base: { tablet: { opacity: 0.5 } } },
        } as never,
      ],
    };
    render(
      <StyleInspectorPanel
        editor={editor}
        target={target}
        breakpoints={
          {
            viewport: [{ id: "tablet", label: "Tablet", maxWidth: 991 }],
            container: [],
          } as never
        }
        breakpoint={"tablet" as never}
        previewContainer="nx-preview-viewport"
        liveBreakpoints={[BASE_BREAKPOINT, "tablet"] as never}
        cascade={
          {
            nodes: editor.document.nodes,
            entries: [
              fromCard({
                property: "opacity",
                value: "0.5",
                breakpoint: "tablet",
              }),
              entry({ property: "opacity", value: "0.4" }),
              entry({
                property: "opacity",
                value: "0.2",
                breakpoint: "tablet",
              }),
            ],
          } as never
        }
      />
    );
    // Reset would show the block's own base value, so naming Card, with a
    // Reset "showing Card's value", would say something untrue.
    // The control is drawn, so the absence below is the line's own.
    expect(
      screen.getByRole("slider", { name: "Opacity slider" })
    ).toBeDefined();
    expect(document.querySelector('[data-shared-line="override"]')).toBeNull();
  });

  it("shows an inherited value in its field, and where it came from beside the label", () => {
    // The value an author sees on the canvas, where a generic hint said
    // nothing about it. Shown as the placeholder, so it reads as not set here
    // and nothing is written by looking at it.
    mountCarded([fromCard({ value: "#123456" })], { color: true });
    const input = document.querySelector<HTMLInputElement>(
      '[data-property="color"] input'
    );
    expect(input?.getAttribute("placeholder")).toBe("#123456");
    expect(input?.value).toBe("");
    expect(sourceIn("color")).toBe(".card");
  });

  it("shows an inherited opacity in percent, however small its number is written", () => {
    // `0.0000001` arrives as `1e-7`, which is a number CSS reads: shown in
    // percent, unrounded.
    mountCarded([fromCard({ property: "opacity", value: "1e-7" })], {
      effects: true,
    });
    // By the label's start: the label also holds the source caption.
    const field = screen.getByRole("textbox", { name: /^Opacity/ });
    expect(field.getAttribute("placeholder")).toBe("0.00001");
  });

  it("leaves the swatch unpainted for an inherited colour it cannot resolve here", () => {
    // A site variable or currentcolor resolves against the canvas, not this
    // panel: painted raw, it showed the admin's colour or none.
    mountCarded([fromCard({ value: "var(--site-color-primary)" })], {
      color: true,
    });
    const swatch = document.querySelector<HTMLElement>(
      '[data-property="color"] .nx-style-inspector__swatch'
    );
    expect(swatch?.style.getPropertyValue("--nx-swatch")).toBe("");
    expect(swatch?.hasAttribute("data-empty")).toBe(true);
  });

  it("opens the picker on the inherited colour it paints", () => {
    // From the fallback, a small adjustment committed an unrelated colour.
    mountCarded([fromCard({ value: "#336699" })], { color: true });
    fireEvent.click(screen.getByRole("button", { name: "Color for Color" }));
    // The raw picker sits under Custom colour, after the site's variables.
    fireEvent.click(screen.getByRole("button", { name: "Custom color…" }));
    const picker = document.querySelector<HTMLElement>(
      ".nx-style-inspector__picker"
    );
    const hex =
      picker === null ? undefined : within(picker).getAllByRole("textbox")[0];
    expect(
      (hex as HTMLInputElement | undefined)?.value.toLowerCase()
    ).toContain("336699");
  });

  it("names where an inherited colour comes from on the picker's Not set", () => {
    mountCarded([fromCard({ value: "#336699" })], { color: true });
    fireEvent.click(screen.getByRole("button", { name: "Color for Color" }));
    const unset = within(
      screen.getByRole("listbox", { name: "Site colors" })
    ).getByRole("option", { name: /^Not set/ });
    // The tag's whole source, beside the colour it paints.
    expect(unset.textContent).toBe(
      `Not set${dotIn("color")?.getAttribute("aria-label")}`
    );
    expect(unset.textContent).toContain("Comes from .card");
    expect(
      unset
        .querySelector<HTMLElement>('[data-row="unset"]')
        ?.style.getPropertyValue("--nx-swatch")
    ).toBe("#336699");
  });

  it("paints an inherited colour in its swatch, marked as inherited", () => {
    mountCarded([fromCard({ value: "#123456" })], { color: true });
    const swatch = document.querySelector<HTMLElement>(
      '[data-property="color"] .nx-style-inspector__swatch'
    );
    expect(swatch?.style.getPropertyValue("--nx-swatch")).toBe("#123456");
    expect(swatch?.hasAttribute("data-inherited")).toBe(true);
    expect(swatch?.hasAttribute("data-empty")).toBe(false);
  });

  it("marks an inherited Display's icon, without choosing it", () => {
    mountCarded(
      [
        fromCard({ property: "display", value: "flex" }),
        fromCard({ property: "align-items", value: "baseline" }),
      ],
      { layout: true }
    );
    const flex = screen.getByRole("radio", { name: "Flex, inherited" });
    expect(flex.getAttribute("aria-checked")).toBe("false");
    expect(sourceIn("display")).toBe(".card");
  });

  it("shows an inherited weight by its name, not Not set", () => {
    // The audit's case: a bold heading read its weight as "Not set".
    mountCarded([fromCard({ property: "font-weight", value: "700" })], {
      typography: true,
    });
    expect(screen.getByLabelText(/^Font weight/).textContent).toBe("Bold 700");
    expect(sourceIn("fontWeight")).toBe(".card");
  });

  it("names the enclosing block an inherited colour comes from, as Layers does", () => {
    // CSS inheritance: the box inside a "Hero" with a colour of its own takes
    // the Hero's colour, and says so by the name the Layers panel shows.
    register({ color: true });
    const editor = editorFor({
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "outer",
          type: "acme/box",
          version: 1,
          name: "Hero",
          props: {},
          styles: { base: { [BASE_BREAKPOINT]: { color: "#123456" } } },
          slots: {
            children: [{ id: "a", type: "acme/box", version: 1, props: {} }],
          },
        },
      ],
    } as never);
    render(
      <StyleInspectorPanel
        editor={editor}
        cascade={
          {
            nodes: editor.document.nodes,
            entries: [
              entry({
                origin: { kind: "node", id: "outer" },
                value: "#123456",
              }),
            ],
          } as never
        }
      />
    );
    expect(sourceIn("color")).toBe("Hero");
    expect(dotIn("color")?.getAttribute("aria-label")).toBe("Comes from Hero");
    expect(
      document
        .querySelector('[data-property="color"] input')
        ?.getAttribute("placeholder")
    ).toBe("#123456");
  });

  it("draws no source beside a value set here", () => {
    mountWithTrace([entry()]);
    expect(sourceIn("color")).toBeUndefined();
  });

  it("marks a value the author set on THIS block as set here", () => {
    mountWithTrace([entry()]);
    const dot = dotIn("color");
    expect(dot?.getAttribute("data-provenance")).toBe("authored");
    // Named for assistive technology, not only in a tooltip: a `title` reaches
    // a mouse and nothing else.
    expect(dot?.getAttribute("aria-label")).toBe("Set here");
  });

  it("names the CLASS an inherited value came from, by its slug", () => {
    /*
     * The slug, never the id. The id is storage and must not reach anything
     * rendered or queried; the slug is what the author typed and what the
     * canvas shows.
     */
    register({ color: true });
    const editor = editorFor({
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "a",
          type: "acme/box",
          version: 1,
          props: {},
          classes: ["cls-1"],
        },
      ],
    } as never);
    render(
      <StyleInspectorPanel
        editor={editor}
        cascade={
          {
            nodes: editor.document.nodes,
            entries: [
              entry({
                origin: { kind: "class", id: "cls-1", slug: "card" },
              }),
            ] as never,
          } as never
        }
      />
    );
    const dot = dotIn("color");
    expect(dot?.getAttribute("data-provenance")).toBe("inherited");
    expect(dot?.getAttribute("aria-label")).toBe("Comes from .card");
  });

  it("refuses to style a block whose id another block also uses", () => {
    /*
     * The case that makes the two trees disagree, and the one edit here that
     * could not mean what it appears to mean.
     *
     * Gating runs before deduplication, so a gated first duplicate leaves a
     * LATER node owning that id in the prepared tree while every lookup in the
     * stored document returns the first. Controls and writes would describe one
     * block while the dots describe another, and a write is addressed by id so
     * it lands on the first regardless of which one the panel displayed.
     *
     * Asserted on BOTH halves: the refusal is shown AND no control is drawn, so
     * a panel that rendered the note above a live field would fail this.
     */
    register({ color: true });
    const editor = editorFor({
      formatVersion: 1,
      kind: "page",
      nodes: [
        { id: "a", type: "acme/box", version: 1, props: {} },
        { id: "a", type: "acme/box", version: 1, props: {} },
      ],
    } as never);

    const { container } = render(<StyleInspectorPanel editor={editor} />);

    expect(
      container.querySelector('[data-empty="duplicate-id"]')
    ).not.toBeNull();
    expect(container.querySelector("[data-property]")).toBeNull();
  });

  it("still styles a block whose id is unique, which is the control", () => {
    // Without this, refusing EVERY block would satisfy the case above and take
    // the whole panel with it.
    register({ color: true });
    const editor = editorFor(documentOf());

    const { container } = render(<StyleInspectorPanel editor={editor} />);

    expect(container.querySelector('[data-empty="duplicate-id"]')).toBeNull();
    expect(container.querySelector("[data-property]")).not.toBeNull();
  });

  it("resolves the selected node in the CASCADE's tree, not the stored one", () => {
    /*
     * The two trees are not always the same document. Read-time repair changes
     * which node owns an id — most sharply on a duplicated id, where gating can
     * remove the first node and leave a later one rendering under it — and then
     * the stored lookup returns a node whose classes, type and ancestors belong
     * to something that is not on the page. A class the canvas visibly applies
     * reads as set by nobody, or is attributed to the wrong tier.
     *
     * Modelled directly rather than through a repair fixture: the stored node
     * applies NO class and the cascade's node applies `cls-1`, so the origin can
     * only land if the subject was built from the cascade's tree. A repair
     * fixture would test the preparation pipeline, which has its own suite, and
     * would leave this wiring inferred rather than asserted.
     */
    register({ color: true });
    const stored = {
      formatVersion: 1,
      kind: "page",
      nodes: [{ id: "a", type: "acme/box", version: 1, props: {} }],
    } as never;
    const rendered = [
      {
        id: "a",
        type: "acme/box",
        version: 1,
        props: {},
        classes: ["cls-1"],
      },
    ];

    render(
      <StyleInspectorPanel
        editor={editorFor(stored)}
        cascade={
          {
            nodes: rendered,
            entries: [
              entry({ origin: { kind: "class", id: "cls-1", slug: "card" } }),
            ],
          } as never
        }
      />
    );

    expect(dotIn("color")?.getAttribute("aria-label")).toBe("Comes from .card");
  });

  it("puts the same sentence in TEXT, for someone who tabs rather than points", () => {
    /*
     * The gap the dot alone leaves. `title` reaches a pointer and `aria-label`
     * reaches assistive technology; a sighted keyboard user sits between them
     * and had a coloured dot with nothing to explain it.
     *
     * Asserted as ONE string shared with the dot rather than as a literal,
     * because two copies of a sentence are two places for it to drift — and a
     * literal here would keep passing after the dot's wording changed.
     *
     * `aria-hidden` is asserted as the other half: without it the same sentence
     * is announced twice, and the fix for one group becomes a regression for
     * another. The VISIBLE reveal is `:focus-within` in the stylesheet, which
     * jsdom does not apply — what is certified here is the DOM contract the
     * reveal depends on.
     */
    register({ color: true });
    const editor = editorFor({
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "a",
          type: "acme/box",
          version: 1,
          props: {},
          classes: ["cls-1"],
        },
      ],
    } as never);
    render(
      <StyleInspectorPanel
        editor={editor}
        cascade={
          {
            nodes: editor.document.nodes,
            entries: [
              entry({
                origin: { kind: "class", id: "cls-1", slug: "card" },
              }),
            ] as never,
          } as never
        }
      />
    );

    // An inherited value's source is shown without focus, in brief, as a
    // tag named by the whole source: one element carries both, so there is
    // no second copy to announce or to drift.
    const tag = dotIn("color");
    expect(tag).not.toBeNull();
    expect(tag?.textContent).toBe(".card");
    expect(tag?.getAttribute("aria-label")).toBe("Comes from .card");
    // And the whole source in text for a keyboard user, shown on focus: the
    // tag takes no focus of its own. Hidden from assistive technology, which
    // has it as the tag's name already.
    const text = document.querySelector(
      '[data-property="color"] .nx-style-inspector__provenance-text'
    );
    expect(text?.textContent).toBe(tag?.getAttribute("aria-label"));
    expect(text?.getAttribute("aria-hidden")).toBe("true");
  });

  it("puts 'Set here' in TEXT too, revealed when the field has focus", () => {
    mountWithTrace([entry()]);
    const text = document.querySelector(
      '[data-property="color"] .nx-style-inspector__provenance-text'
    );
    expect(dotIn("color")).not.toBeNull();
    expect(text?.textContent).toBe(dotIn("color")?.getAttribute("aria-label"));
    expect(text?.textContent).toBe("Set here");
    expect(text?.getAttribute("aria-hidden")).toBe("true");
  });

  it("draws NOTHING while previewing and nobody has said which tier is live", () => {
    /*
     * Silence in this API is a CLAIM, which is what makes the obvious fix wrong.
     *
     * Under a preview compile the viewport tiers are container queries and a
     * `matchMedia` caller cannot evaluate them, so the window-derived answer is
     * the base context alone. Passed on, `liveBreakpoints: ["base"]` asserts
     * that base is what the browser is applying — and a narrow preview box
     * showing the mobile tier would have every mobile declaration excluded and
     * the base value reported as the visible winner.
     *
     * No dot means "not asked", which is true until a caller observes the box.
     */
    register({ color: true });
    const editor = editorFor(documentOf());

    render(
      <StyleInspectorPanel
        editor={editor}
        breakpoints={
          {
            viewport: [{ id: "mobile", label: "Mobile", maxWidth: 575 }],
            container: [],
          } as never
        }
        previewContainer="nx-preview-viewport"
        cascade={
          {
            nodes: editor.document.nodes,
            entries: [entry()],
          } as never
        }
      />
    );

    expect(dotIn("color")).toBeNull();
  });

  it("draws one once the host SAYS which tier is live, which is the control", () => {
    /*
     * Without this, a panel that never drew a dot while previewing would satisfy
     * the case above and the affordance would simply be gone rather than
     * withheld — an absence proving nothing about the gate.
     */
    register({ color: true });
    const editor = editorFor(documentOf());

    render(
      <StyleInspectorPanel
        editor={editor}
        breakpoints={
          {
            viewport: [{ id: "mobile", label: "Mobile", maxWidth: 575 }],
            container: [],
          } as never
        }
        previewContainer="nx-preview-viewport"
        liveBreakpoints={["base"]}
        cascade={
          {
            nodes: editor.document.nodes,
            entries: [entry()],
          } as never
        }
      />
    );

    expect(dotIn("color")).not.toBeNull();
  });

  it("still draws one when the compiler REFUSED the stated container name", () => {
    /*
     * A stated name is not an active preview, and the two must not be conflated
     * because the compile does not conflate them either.
     *
     * `previewContainerName` refuses an empty, reserved, malformed or oversized
     * string, and a refused name makes the compile PUBLISHED — viewport tiers
     * emit ordinary `@media`, which `matchMedia` can evaluate. So the window's
     * answer is authoritative here, and withholding the indicator would remove
     * a correct affordance from every surface that passed a name the compiler
     * threw away.
     *
     * Driven through the refusals the compiler actually enumerates rather than
     * one representative, because each reaches a different branch of it: a
     * length bound read before trimming, a reserved CSS-wide keyword, and a
     * character the identifier grammar excludes.
     */
    // Registered ONCE: the block registry outlives `cleanup`, which unmounts
    // the tree and leaves registrations in place, so a second call inside the
    // loop is a redefinition and the registry refuses it.
    register({ color: true });

    for (const refused of ["", "   ", "none", "has space"]) {
      cleanup();
      const editor = editorFor(documentOf());

      render(
        <StyleInspectorPanel
          editor={editor}
          breakpoints={
            {
              viewport: [{ id: "mobile", label: "Mobile", maxWidth: 575 }],
              container: [],
            } as never
          }
          previewContainer={refused}
          cascade={
            {
              nodes: editor.document.nodes,
              entries: [entry()],
            } as never
          }
        />
      );

      expect(dotIn("color")).not.toBeNull();
    }
  });

  it("IGNORES a host's live set when the compiler refused the container name", () => {
    /*
     * The two halves of one question, which were briefly two answers.
     *
     * A refused name makes the compile PUBLISHED — viewport tiers emit ordinary
     * `@media`, which the window decides. A host that forwards both canvas
     * props unconditionally then supplies a box-derived set for a sheet the box
     * is not deciding, and provenance gets judged against a tier the browser is
     * not displaying.
     *
     * `liveBreakpoints` is deliberately a set that would change the verdict if
     * it were consulted: the entry writes at `mobile`, so believing the host
     * would report the control as set, while the window here matches nothing
     * beyond the base context and the honest answer is that it is not.
     */
    register({ color: true });
    const editor = editorFor(documentOf());

    render(
      <StyleInspectorPanel
        editor={editor}
        breakpoints={
          {
            viewport: [{ id: "mobile", label: "Mobile", maxWidth: 575 }],
            container: [],
          } as never
        }
        previewContainer="none"
        liveBreakpoints={["base", "mobile"]}
        cascade={
          {
            nodes: editor.document.nodes,
            entries: [entry({ breakpoint: "mobile" })],
          } as never
        }
      />
    );

    expect(dotIn("color")).toBeNull();
  });

  it("USES the host's live set when the name was accepted, which is the control", () => {
    /*
     * Without this, a panel that ignored `liveBreakpoints` under every
     * circumstance would satisfy the case above — the assertion there is
     * satisfied by absence, so its meaning depends on this one.
     *
     * Same entry, same host set; only the container name differs, and it is the
     * difference between a compile the window decides and one the box does.
     */
    register({ color: true });
    const editor = editorFor(documentOf());

    render(
      <StyleInspectorPanel
        editor={editor}
        breakpoints={
          {
            viewport: [{ id: "mobile", label: "Mobile", maxWidth: 575 }],
            container: [],
          } as never
        }
        previewContainer="nx-preview-viewport"
        liveBreakpoints={["base", "mobile"]}
        cascade={
          {
            nodes: editor.document.nodes,
            entries: [entry({ breakpoint: "mobile" })],
          } as never
        }
      />
    );

    expect(dotIn("color")).not.toBeNull();
  });

  it("draws NOTHING for a property no tier set", () => {
    // Eight empty dots per section is the shape that trains an author to stop
    // reading the panel.
    register({ color: true });
    const editor = editorFor(documentOf());
    render(
      <StyleInspectorPanel
        editor={editor}
        cascade={{ entries: [], nodes: editor.document.nodes } as never}
      />
    );
    expect(dotIn("color")).toBeNull();
  });

  it("draws nothing at all when the host supplies no trace", () => {
    /*
     * Absent means the question was never asked, which is NOT "nothing is
     * inherited". A host that cannot compile gets no indicators rather than a
     * panel confidently reporting every control as unset.
     *
     * The control itself still renders, which is the separating half: a panel
     * that had thrown would also show no dots.
     */
    mountWithTrace(undefined);
    expect(dotIn("color")).toBeNull();
    expect(fieldsOf("color").getByLabelText("Color")).toBeTruthy();
  });

  it("draws nothing when the trace cannot say WHICH control wrote it", () => {
    /*
     * The case the record reports rather than guesses, and the one a dot must
     * not claim. `background-image` is written by TWO catalog controls —
     * `background.url` and `backgroundGradient` — and the trace identifies a
     * declaration by its CSS property and selector, which does not separate
     * them. With one of the pair stored, treating the winner as this control's
     * would light the dot on a control the author never touched.
     *
     * Reported as ambiguous by `styleProvenance`; drawn as nothing here, which
     * is the same judgement one level up.
     */
    register({ background: { image: true } });
    const editor = editorFor(
      documentOf({
        base: { [BASE_BREAKPOINT]: { background: { url: "/a.png" } } },
      })
    );
    render(
      <StyleInspectorPanel
        editor={editor}
        cascade={
          {
            nodes: editor.document.nodes,
            entries: [
              entry({
                property: "background-image",
                value: 'url("/a.png")',
              }),
            ] as never,
          } as never
        }
      />
    );

    /*
     * The separating half: the control IS on screen and IS showing the stored
     * value, so the absent dot is the ambiguity being respected rather than the
     * panel having failed to render the field at all.
     */
    expect(
      fieldsOf("background").getByRole("group", { name: "Image" })
    ).toBeTruthy();
    expect(dotIn("background")).toBeNull();
  });

  it("resolves the subject ONCE however many controls are shown", () => {
    /*
     * The cost this indicator was designed around. Every control asks about the
     * same node, so the document must be walked once per render and not once
     * per control — the panel's own comments call walking it per control the
     * thing that must not happen.
     *
     * Asserted through the rendered result rather than by counting calls: with
     * several controls on screen, all of them answer, which is only possible
     * from one shared subject.
     */
    register({ spacing: true });
    const editor = editorFor(
      documentOf({
        base: {
          [BASE_BREAKPOINT]: {
            padding: { blockStart: "8px", blockEnd: "12px" },
          },
        },
      })
    );
    render(
      <StyleInspectorPanel
        editor={editor}
        cascade={
          {
            nodes: editor.document.nodes,
            entries: [
              entry({ property: "padding-block-start", value: "8px" }),
              entry({ property: "padding-block-end", value: "12px" }),
            ] as never,
          } as never
        }
      />
    );

    // `spacing` draws a field per side, so the panel is answering for several
    // controls at once — which one shared subject is what makes affordable.
    const dots = document.querySelectorAll(
      '[data-property="padding"] .nx-style-inspector__provenance'
    );
    expect(dots.length).toBe(2);
    expect(
      Array.from(dots).map(dot => dot.getAttribute("data-provenance"))
    ).toEqual(["authored", "authored"]);
  });
});

describe("naming the place a value came from", () => {
  /*
   * The four-way `node` answer is pure logic over an origin, an entry and the
   * address being edited, so it is asked directly. Driving it through the panel
   * would need a fixture where an ancestor's descendant rule wins for a
   * descendant-selector control — reachable, but the fixture would be testing
   * the ENGINE's cascade rather than this wording, and the cascade has its own
   * suite.
   */
  const editing = {
    nodeId: "a",
    blockType: "acme/box",
    state: "base" as never,
    breakpoint: BASE_BREAKPOINT,
    labelOf: (id: string) => (id === "md" ? "Medium" : id),
  };
  const at = (over: Record<string, unknown> = {}) =>
    ({
      property: "color",
      value: "#111",
      state: "base",
      breakpoint: BASE_BREAKPOINT,
      ...over,
    }) as never;

  const nameFor = (origin: unknown, entry = at()) =>
    describeProvenance(
      { kind: "inherited", entry, from: origin } as never,
      editing as never
    )?.text;

  it("names a class by its SLUG, never its id", () => {
    // The id is storage and must not reach anything rendered or queried; the
    // slug is what the author typed and what the canvas shows.
    expect(nameFor({ kind: "class", id: "cls-1", slug: "card" })).toBe(
      "From .card"
    );
  });

  it("names a shared style by its name where the panel knows it", () => {
    // "From Card": the style the author chose for the block, by the name the
    // Shared styles tab gives it, rather than its class name.
    const named = describeProvenance(
      {
        kind: "inherited",
        entry: at(),
        from: { kind: "class", id: "cls-1", slug: "card" },
      } as never,
      { ...editing, sharedStyleName: () => "Card" } as never
    )?.text;
    expect(named).toBe("From Card");
  });

  it("names the block's own defaults and the page", () => {
    expect(nameFor({ kind: "blockType", type: "acme/box" })).toBe(
      "Inherited from this block's defaults"
    );
    expect(nameFor({ kind: "page" })).toBe("Inherited from the page");
  });

  it("separates an ENCLOSING block's defaults from this block's", () => {
    /*
     * The same route the `node` case takes: `reachesThroughAncestor` matches a
     * `blockType` origin against the ANCESTOR's type, so a descendant rule from
     * an enclosing block's defaults arrives carrying that block's type. Told
     * "this block's defaults", an author goes looking in the wrong block's
     * definition.
     */
    expect(nameFor({ kind: "blockType", type: "acme/section" })).toBe(
      "Inherited from an enclosing block's defaults"
    );
  });

  it("separates an ENCLOSING block from this one", () => {
    /*
     * The defect this replaced: every `node` origin read as "this block". An
     * ancestor's rule reaches here through a descendant selector and the winning
     * entry then carries the ANCESTOR's id, so an author told "this block" goes
     * looking for a value that is not on the block they selected.
     */
    expect(nameFor({ kind: "node", id: "outer" })).toBe(
      "Inherited from an enclosing block"
    );
    expect(nameFor({ kind: "node", id: "a" })).toBe(
      "Inherited from this block"
    );
  });

  it("names the BREAKPOINT a same-node value came from, by its label", () => {
    expect(nameFor({ kind: "node", id: "a" }, at({ breakpoint: "md" }))).toBe(
      "Inherited from this block at Medium"
    );
  });

  it("names the STATE a same-node value came from", () => {
    expect(nameFor({ kind: "node", id: "a" }, at({ state: "hover" }))).toBe(
      "Inherited from this block in its hover state"
    );
  });

  it("names the DEFINITION the compiler kept, not the first one stored", () => {
    /*
     * The label and the rule have to come from the same row or the tooltip sends
     * an author to a definition that did not produce the value.
     *
     * `breakpointContexts` sorts each axis WIDEST-FIRST and then claims each id
     * once, so of two rows storing `dup` the wider survives and emits the rule.
     * A raw search over the stored axes returns whichever was written first.
     * Stored narrow-then-wide, those two disagree — which is why the fixture is
     * in that order and not the other.
     *
     * The engine is asked for the expectation rather than a literal, so this
     * tracks the compiler if its normalisation ever changes rather than pinning
     * today's answer as a second opinion.
     */
    const set = {
      viewport: [
        { id: "dup", label: "Narrow row", maxWidth: 400 },
        { id: "dup", label: "Wide row", maxWidth: 900 },
      ],
      container: [],
    } as unknown as BreakpointSet;

    const kept = breakpointContexts(set).find(context => context.id === "dup");

    expect(kept?.maxWidth).toBe(900);
    expect(breakpointLabel(set, "dup")).toBe("Wide row");
  });

  it("falls back to the id for a breakpoint the settings no longer define", () => {
    // A value keyed to a removed breakpoint is exactly what an author needs to
    // recognise; a placeholder would tell them nothing they can act on.
    expect(breakpointLabel({ viewport: [], container: [] }, "gone")).toBe(
      "gone"
    );
  });

  it("carries the address on a CLASS origin too, not only on a node", () => {
    /*
     * The same misdirection one tier over, and the reason the qualifiers were
     * moved out of the node branch. A class holds responsive and
     * interaction-state values of its own, so a Mobile declaration on `.card`
     * winning while the panel edits base is answered by ".card" alone — and the
     * author opens the class editor at base, sees a different value, and has no
     * way to learn the one on screen came from another row.
     *
     * Asserted on the qualifier specifically, not just the whole string, so a
     * regression that drops it cannot pass by matching the slug.
     */
    const label = nameFor(
      { kind: "class", id: "cls-1", slug: "card" },
      at({ breakpoint: "md" })
    );

    expect(label).toContain("at Medium");
    expect(label).toBe("From .card at Medium");
  });

  it("says which control a non-node rule came THROUGH, without moving the place", () => {
    /*
     * The control is the subject only for a value on this block, where it is the
     * field to open. On a class it is a qualifier: the rule came through that
     * field, and the place to go is still the class. Told only "the Link color
     * control", an author would look on the block and find nothing.
     */
    const label = nameFor(
      { kind: "class", id: "cls-1", slug: "card" },
      at({ property: "color", descendant: " a" })
    );

    expect(label).toMatch(/^From \.card /);
    expect(label).toContain("via");
  });

  it("names BOTH axes when both differ, not just the first", () => {
    /*
     * The defect a first-match answer produces, and it needs no unusual document
     * to reach: editing hover at Tablet, a value arriving from base at Mobile.
     * Labelled "this block at Mobile", the author goes to hover at Mobile —
     * a real address that does not hold the value — finds nothing, and the
     * indicator has misdirected rather than merely under-informed them.
     *
     * The separating property is asserted directly: the state has to APPEAR, so
     * a label that merely happens to name the breakpoint cannot satisfy this.
     */
    const label = nameFor(
      { kind: "node", id: "a" },
      at({ breakpoint: "md", state: "hover" })
    );

    expect(label).toContain("Medium");
    expect(label).toContain("hover");
    expect(label).toBe(
      "Inherited from this block at Medium in its hover state"
    );
  });

  it("names the CONTROL a descendant rule came from, not just the block", () => {
    /*
     * A rule reaches a control whose descendant selector is more specific than
     * its own: with no hover value stored, `linkColorHover` displays the plain
     * `a` declaration. Same node, same breakpoint, same state — so what differs
     * is WHICH CONTROL wrote it, and "this block" leaves the author unable to
     * find the field that actually holds the value.
     *
     * Named from the catalog rather than from the selector: ` a` is not a name
     * an author has seen anywhere.
     */
    expect(
      describeProvenance(
        {
          kind: "inherited",
          entry: at({ property: "color", descendant: " a" }),
          from: { kind: "node", id: "a" },
        } as never,
        editing as never,
        "a:hover"
      )?.text
    ).toBe("Inherited from the Link color control");
  });

  it("still says 'this block' when the control's OWN rule won", () => {
    /*
     * The control. Naming a source whenever a descendant exists would relabel
     * every link control on the page, including the ones displaying exactly what
     * they wrote.
     */
    expect(
      describeProvenance(
        {
          kind: "inherited",
          entry: at({ property: "color", descendant: " a", breakpoint: "md" }),
          from: { kind: "node", id: "a" },
        } as never,
        editing as never,
        "a"
      )?.text
    ).toBe("Inherited from this block at Medium");
  });

  it("says nothing at all for unset and for ambiguous", () => {
    // Both are cases where a dot would claim something the record does not say.
    expect(
      describeProvenance({ kind: "unset" } as never, editing as never)
    ).toBeNull();
    expect(
      describeProvenance(
        { kind: "ambiguous", entry: at(), sharedWith: ["a", "b"] } as never,
        editing as never
      )
    ).toBeNull();
    expect(describeProvenance(undefined, editing as never)).toBeNull();
  });

  describe("in brief, as the tag beside an inherited value says it", () => {
    const sourceFor = (
      origin: unknown,
      entry = at(),
      descendant?: string
    ): string | undefined => {
      const described = describeProvenance(
        { kind: "inherited", entry, from: origin } as never,
        editing as never,
        descendant
      );
      return described?.kind === "inherited" ? described.source : undefined;
    };

    it("names only what differs when the value is this block's own", () => {
      // "From this block at Medium" spends the row on the one part the author
      // already knows: they selected this block.
      expect(
        sourceFor({ kind: "node", id: "a" }, at({ breakpoint: "md" }))
      ).toBe("Medium");
      expect(sourceFor({ kind: "node", id: "a" }, at({ state: "hover" }))).toBe(
        "Hover"
      );
      expect(
        sourceFor(
          { kind: "node", id: "a" },
          at({ breakpoint: "md", state: "hover" })
        )
      ).toBe("Medium · Hover");
    });

    it("names the tier it came from, with what differs after it", () => {
      expect(sourceFor({ kind: "class", id: "cls-1", slug: "card" })).toBe(
        ".card"
      );
      expect(
        sourceFor(
          { kind: "class", id: "cls-1", slug: "card" },
          at({ breakpoint: "md" })
        )
      ).toBe(".card · Medium");
      expect(sourceFor({ kind: "page" })).toBe("the page");
      expect(sourceFor({ kind: "node", id: "outer" })).toBe(
        "an enclosing block"
      );
    });

    it("calls a block's defaults and the typography baseline defaults", () => {
      expect(sourceFor({ kind: "blockType", type: "acme/box" })).toBe(
        "Block defaults"
      );
      expect(sourceFor({ kind: "blockType", type: "acme/section" })).toBe(
        "Enclosing block defaults"
      );
      // A heading's weight from the h2 baseline: the element an author sees
      // in the HTML tag control, not the tier's internal name.
      expect(sourceFor({ kind: "element", tag: "h2" })).toBe("H2 defaults");
    });

    it("names the Site text row a heading's size or the page's text came from", () => {
      expect(
        sourceFor({ kind: "element", tag: "h2" }, at({ property: "font-size" }))
      ).toBe("H2 · default text");
      const text = describeProvenance(
        {
          kind: "inherited",
          entry: at({ property: "line-height" }),
          from: { kind: "element", tag: "root" },
        } as never,
        editing as never
      )?.text;
      expect(text).toBe("From Default text: Body");
      // A heading's weight is the element's own default, not a row's.
      expect(
        sourceFor(
          { kind: "element", tag: "h2" },
          at({ property: "font-weight" })
        )
      ).toBe("H2 defaults");
    });

    it("names no breakpoint after defaults, which no breakpoint edits", () => {
      // "From H2 defaults · Desktop" sends an author to a tier where the value
      // is not, since defaults are no tier's to edit.
      expect(
        sourceFor({ kind: "element", tag: "h2" }, at({ breakpoint: "md" }))
      ).toBe("H2 defaults");
      expect(
        sourceFor(
          { kind: "blockType", type: "acme/box" },
          at({ breakpoint: "md" })
        )
      ).toBe("Block defaults");
    });

    it("names the control a descendant rule came from by its label alone", () => {
      expect(
        sourceFor(
          { kind: "node", id: "a" },
          at({ property: "color", descendant: " a" }),
          "a:hover"
        )
      ).toBe("Link color");
    });
  });
});

describe("the action a control's breakpoint provenance earns", () => {
  const SITE = {
    viewport: [{ id: "tablet", label: "Tablet", maxWidth: 991 }],
    container: [],
  } as never;

  const action = (kind: "reset" | "jump") =>
    document.querySelector(
      `[data-property="color"] [data-action="${kind}"]`
    ) as HTMLElement | null;

  const entryAt = (breakpoint: string) =>
    ({
      origin: { kind: "node", id: "a" },
      property: "color",
      value: "#111",
      state: "base",
      breakpoint,
    }) as never;

  function mount(opts: {
    stored: string;
    entries: readonly unknown[];
    onJump?: (breakpoint: string) => void;
    /** Which tier the panel is editing; base unless a case needs otherwise. */
    editing?: string;
  }) {
    register({ color: true });
    const editor = editorFor(
      documentOf({ base: { [opts.stored]: { color: "#111" } } })
    );
    render(
      <StyleInspectorPanel
        editor={editor}
        breakpoints={SITE}
        {...(opts.editing === undefined
          ? {}
          : { breakpoint: opts.editing as never })}
        /*
         * PREVIEWING, which is what makes the host's live set authoritative.
         * Published, the window decides and a supplied set is ignored — so
         * without this the panel asks jsdom's absent `matchMedia`, gets the
         * base context alone, and every control reads as unset. The real mount
         * previews whenever the site defines a viewport tier.
         */
        previewContainer="nx-preview-viewport"
        liveBreakpoints={[BASE_BREAKPOINT, "tablet"] as never}
        cascade={
          { entries: opts.entries, nodes: editor.document.nodes } as never
        }
        {...(opts.onJump === undefined
          ? {}
          : { onJumpToBreakpoint: opts.onJump as never })}
      />
    );
    return editor;
  }

  it("offers NOTHING on a control the author has not touched", () => {
    /*
     * The bound the whole design rests on. `ProvenanceDot` refuses to be
     * focusable because a stop per control would double the presses to cross a
     * section of eight or more, and a button on every control would spend that
     * same cost. Unset controls are the large majority of a panel, and they
     * earn no action.
     */
    /*
     * The jump handler IS supplied, so this asserts the absence for the reason
     * it claims: the control earns no action, rather than the host merely being
     * unable to honour one.
     *
     * Measured while break-verifying: the `none` early exit cannot be
     * distinguished by any test, because the jump handler is bound per leaf and
     * only for an `inherited` badge — so a `none` badge reaches the jump branch
     * with nothing to call and returns anyway. The guard is a readable exit
     * rather than a load-bearing one, and this case does not pretend to cover
     * it.
     */
    // Stored at another tier and nowhere in the trace, so the address being
    // edited holds nothing: a value stored HERE earns a reset however the
    // cascade reads it.
    mount({ stored: "tablet", entries: [], onJump: () => {} });

    expect(action("reset")).toBeNull();
    expect(action("jump")).toBeNull();
  });

  it("offers a RESET for a value authored at the tier being edited", () => {
    mount({ stored: BASE_BREAKPOINT, entries: [entryAt(BASE_BREAKPOINT)] });

    expect(action("reset")).not.toBeNull();
    expect(action("jump")).toBeNull();
  });

  it("names what the reset will REVEAL, rather than only that it clears", () => {
    /*
     * "Reset" alone asks an author to guess whether the control becomes unset
     * or falls back to a wider tier's value. In a desktop-first cascade it is
     * usually the second, and not always base.
     */
    /*
     * Editing the NARROW tier, which is the only arrangement where a control is
     * authored here AND something wider shows through. At base the narrower
     * entry wins the cascade instead, so the control reads as inherited and
     * earns a jump rather than a reset.
     */
    mount({
      stored: "tablet",
      editing: "tablet",
      entries: [entryAt(BASE_BREAKPOINT), entryAt("tablet")],
    });

    const label = action("reset")?.getAttribute("aria-label");
    /*
     * Named by the PROPERTY, not the leaf alone. `margin` and `padding` both
     * have a block start, so two controls would offer buttons called "Reset
     * Block start" and a screen-reader user could not tell which style each
     * removes — the same reason the panel computes an action name for `Clear`.
     */
    expect(label).toContain("Color");
    /*
     * The tier a reset falls back to is NAMED, not left to be guessed. The
     * unconditional tier is called what the device switcher calls it — the
     * same name every other sentence in this panel gives it, which is the
     * point: one naming, not a second one invented for this button.
     */
    expect(label).toContain("from Desktop");
  });

  it("keeps the reset for a value stored at a tier the canvas is not showing", () => {
    /*
     * The panel can edit a tier the preview is not at. The cascade then reads
     * the control as unset, which is true of what is DISPLAYED, while a value
     * is stored at the address being edited. A list has no Clear of its own,
     * so this reset is the one way to remove that value.
     */
    register({ layout: true });
    const editor = editorFor(
      documentOf({
        base: { tablet: { display: "flex", ...RAW_LAYOUT } },
      } as NodeStyles)
    );
    render(
      <StyleInspectorPanel
        editor={editor}
        breakpoints={SITE}
        breakpoint={"tablet" as never}
        previewContainer="nx-preview-viewport"
        liveBreakpoints={[BASE_BREAKPOINT] as never}
        cascade={
          {
            entries: [
              {
                origin: { kind: "node", id: "a" },
                property: "display",
                value: "flex",
                state: "base",
                breakpoint: "tablet",
              },
              {
                origin: { kind: "node", id: "a" },
                property: "align-items",
                value: "baseline",
                state: "base",
                breakpoint: "tablet",
              },
            ],
            nodes: editor.document.nodes,
          } as never
        }
      />
    );

    const reset = document.querySelector<HTMLElement>(
      '[data-property="display"] [data-action="reset"]'
    );
    expect(reset).not.toBeNull();
    // Named without saying what shows through: the cascade did not rank this
    // tier, so "leaving it unset" could be false.
    expect(reset?.getAttribute("aria-label")).toBe("Reset Display at Tablet");
    fireEvent.click(reset as HTMLElement);
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).not.toContain(
      "flex"
    );
  });

  it("names the action by its PROPERTY, not by the leaf alone", () => {
    /*
     * `margin` and `padding` both have a block start, so a button named from
     * the leaf alone reads "Reset Block start" on both and a screen-reader user
     * cannot tell which style each removes. The panel already computes an
     * action name for exactly this — `Clear` on a token value uses it — and a
     * simple property like `color` cannot show the difference, because there
     * the property label and the leaf label are the same word.
     */
    register({ spacing: true });
    const editor = editorFor(
      documentOf({
        base: { [BASE_BREAKPOINT]: { padding: { blockStart: "8px" } } },
      })
    );
    render(
      <StyleInspectorPanel
        editor={editor}
        breakpoints={SITE}
        previewContainer="nx-preview-viewport"
        liveBreakpoints={[BASE_BREAKPOINT] as never}
        cascade={
          {
            entries: [
              {
                origin: { kind: "node", id: "a" },
                property: "padding-block-start",
                value: "8px",
                state: "base",
                breakpoint: BASE_BREAKPOINT,
              },
            ],
            nodes: editor.document.nodes,
          } as never
        }
      />
    );

    const label = document
      .querySelector('[data-property="padding"] [data-action="reset"]')
      ?.getAttribute("aria-label");

    expect(label).toContain("Padding");
    expect(label).toContain("Reset");
  });

  it("declares WHICH field it writes, so a picker does not write twice", () => {
    /*
     * The colour picker commits its draft when the popover closes, and pressing
     * anything outside it closes the popover first. Without this declaration
     * one Reset gesture writes twice — the draft the author was discarding,
     * then the clear — and the first undo restores the very colour they pressed
     * Reset to be rid of.
     *
     * The field is NAMED rather than the promise being made bare, because a
     * bare one is made to every picker in the panel: a Reset on one control
     * would then discard an unfinished gesture on another that it replaces
     * nothing of.
     *
     * The MECHANISM is covered behaviourally in `style-colour-panel.test.tsx`,
     * which drives a real picker against both a Reset on its own control and a
     * Reset on a different one. What is only true here is that Reset names the
     * control it is drawn beside.
     */
    mount({ stored: BASE_BREAKPOINT, entries: [entryAt(BASE_BREAKPOINT)] });

    const field = document.querySelector(
      '[data-property="color"] input'
    ) as HTMLInputElement | null;
    expect(field?.id).toBeTruthy();
    expect(action("reset")?.getAttribute("data-nx-commits-for")).toBe(
      field?.id
    );
  });

  it("names the AXIS in the reset fallback, as the jump does", () => {
    /*
     * A container tier can share a label with a viewport one, which is why
     * `BreakpointSource` carries the axis at all. A reset saying "showing the
     * value from Tablet" beside a jump saying "Tablet (container)" leaves the
     * author to work out that the two Tablets are different tiers.
     */
    register({ color: true });
    const editor = editorFor(
      documentOf({ base: { [BASE_BREAKPOINT]: { color: "#111" } } })
    );
    render(
      <StyleInspectorPanel
        editor={editor}
        breakpoints={
          {
            viewport: [{ id: "tablet", label: "Tablet", maxWidth: 991 }],
            container: [{ id: "card", label: "Tablet", maxWidth: 400 }],
          } as never
        }
        previewContainer="nx-preview-viewport"
        liveBreakpoints={[BASE_BREAKPOINT, "card"] as never}
        cascade={
          {
            /*
             * The container entry FIRST and the base entry after it, so base
             * wins the cascade and the control reads as authored here — which
             * is the only state that offers a reset. Reversed, the container
             * declaration wins, the control reads as inherited, and this case
             * would assert against a button that is not drawn.
             */
            entries: [entryAt("card"), entryAt(BASE_BREAKPOINT)],
            nodes: editor.document.nodes,
          } as never
        }
      />
    );

    const label = action("reset")?.getAttribute("aria-label") ?? "";
    /*
     * Asserted unconditionally. A guard like `if (label.includes("Tablet"))`
     * would pass whenever the reveal came out empty, which is the failure this
     * case is meant to catch dressed as a pass.
     */
    expect(label).toContain("Tablet (container)");
  });

  it("offers a JUMP for a value that came from another tier", () => {
    mount({
      stored: BASE_BREAKPOINT,
      entries: [entryAt("tablet")],
      onJump: () => {},
    });

    expect(action("jump")).not.toBeNull();
  });

  it("names the source on the jump itself, and once", () => {
    // The jump says where the value comes from and goes there: a caption
    // beside the label saying "From Tablet" as well said it twice.
    mount({
      stored: BASE_BREAKPOINT,
      entries: [entryAt("tablet")],
      onJump: () => {},
    });

    expect(action("jump")?.textContent).toBe("From Tablet");
    expect(action("jump")?.getAttribute("aria-label")).toMatch(
      /^Edit Color at Tablet/
    );
    expect(
      document.querySelector(
        '[data-property="color"] .nx-style-inspector__provenance-source'
      )
    ).toBeNull();
  });

  it("keeps the reset beside the jump when a value stored here is shadowed", () => {
    /*
     * Editing base while a live tablet declaration wins: the row's value
     * comes from tablet, so it earns the jump, and base still stores a value
     * the author can only remove from here. A list or an icon group has no
     * Clear of its own, so without this reset that value is stuck.
     */
    const editor = mount({
      stored: BASE_BREAKPOINT,
      entries: [entryAt(BASE_BREAKPOINT), entryAt("tablet")],
      onJump: () => {},
    });

    expect(action("jump")).not.toBeNull();
    expect(action("reset")).not.toBeNull();
    fireEvent.click(action("reset") as HTMLElement);
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
  });

  it("withholds the jump for a tier the canvas cannot be taken to", () => {
    /*
     * Two ids can carry one bound, and only the winner is offered as a choice —
     * but a declaration stored under the loser can still be what a control is
     * showing. A jump there cannot be honoured: the width lookup answers
     * `undefined`, which the host reads as the unconditional tier and RELEASES
     * the canvas, so the value the author was chasing can disappear.
     *
     * Naming the tier stays right; travelling to it does not.
     */
    register({ color: true });
    const editor = editorFor(
      documentOf({ base: { [BASE_BREAKPOINT]: { color: "#111" } } })
    );
    render(
      <StyleInspectorPanel
        editor={editor}
        breakpoints={
          {
            viewport: [
              { id: "alpha", label: "Alpha", maxWidth: 991 },
              { id: "beta", label: "Beta", maxWidth: 991 },
            ],
            container: [],
          } as never
        }
        previewContainer="nx-preview-viewport"
        liveBreakpoints={[BASE_BREAKPOINT, "alpha"] as never}
        cascade={
          {
            entries: [
              {
                origin: { kind: "node", id: "a" },
                property: "color",
                value: "#111",
                state: "base",
                breakpoint: "alpha",
              },
            ],
            nodes: editor.document.nodes,
          } as never
        }
        onJumpToBreakpoint={(() => {}) as never}
      />
    );

    // `beta` is the tier the compiler kept for 991, so `alpha` is unreachable.
    expect(
      document.querySelector('[data-property="color"] [data-action="jump"]')
    ).toBeNull();
  });

  it("withholds the jump when the host cannot move the canvas", () => {
    /*
     * A button that does nothing reads as broken rather than as absent, and a
     * host with no canvas width to move has no way to honour it.
     */
    mount({ stored: BASE_BREAKPOINT, entries: [entryAt("tablet")] });

    expect(action("jump")).toBeNull();
  });

  it("jumps to the tier the VALUE came from, not to a fixed one", () => {
    /*
     * The target is this control's own source: a different control on the same
     * panel jumps somewhere else, which is why the handler is bound per leaf
     * rather than threaded as one prop.
     */
    const jumped: string[] = [];
    mount({
      stored: BASE_BREAKPOINT,
      entries: [entryAt("tablet")],
      onJump: id => jumped.push(id),
    });

    fireEvent.click(action("jump") as HTMLElement);

    expect(jumped).toEqual(["tablet"]);
  });
});

/**
 * The segmented control, exercised as a control rather than as a rendering.
 *
 * These four assertions could not be written until a catalog property reached
 * the toggle: it draws only where the whole keyword vocabulary fits, and until
 * that admitted three options no supported property produced one. `fontStyle`
 * does now, so the behaviours below are reachable — and each of them has been
 * wrong once already, found by reading rather than by any test, because there
 * was nothing that could render the control to ask.
 */
describe("a segmented keyword control behaves as a toggle", () => {
  /** The buttons of the `fontStyle` toggle, by their option name. */
  // Found by its words, which name a keyword's button (its CSS spelling is the
  // tooltip): the cases below speak in keywords, which is what is stored.
  const optionButton = (keyword: string) =>
    fieldsOf("fontStyle").getByRole("button", {
      name: keywordLabel("font-style", keyword),
    });

  /**
   * Every option button, found through the group BY ITS ACCESSIBLE NAME.
   *
   * Named rather than merely located, because the name is what makes the group
   * mean anything to a screen reader: without `aria-labelledby` the buttons are
   * three unattached options with no property attached to them, and a query
   * asking only for a group cannot tell those two states apart.
   */
  const allOptions = () =>
    within(
      fieldsOf("fontStyle").getByRole("group", { name: "font-style" })
    ).getAllByRole("button") as HTMLButtonElement[];

  /**
   * The node's styles AFTER the recorded ops are applied to the document.
   *
   * Applied rather than read out of the patch, because reading the patch cannot
   * tell a removal from an operation that does nothing: an update carrying no
   * `styles` key at all answers `undefined` exactly as a clear does, so every
   * clear assertion below would pass against a handler that submits an empty
   * edit and leaves the value on the page. `applyOps` also REFUSES an update
   * that changes nothing, so a no-op cannot even reach a document to be read.
   */
  const styleAfter = (
    editor: ReturnType<typeof editorFor>
  ): string | undefined => {
    const ops = editor.applyAll.mock.calls[0]?.[0] as
      | readonly BuilderOp[]
      | undefined;
    if (ops === undefined) throw new Error("no ops were applied");
    const applied = applyOps(editor.document, ops);
    if (applied.document === null) {
      throw new Error("the ops were refused, so nothing was applied");
    }
    const node = applied.document.nodes[0] as { styles?: NodeStyles };
    return node.styles?.base?.[BASE_BREAKPOINT]?.fontStyle as
      | string
      | undefined;
  };

  /** The panel with one `fontStyle` value already stored, or none. */
  const mountWith = (stored?: string | undefined) => {
    const editor = mount(
      { typography: true },
      stored === undefined
        ? undefined
        : ({ base: { [BASE_BREAKPOINT]: { fontStyle: stored } } } as NodeStyles)
    );
    // Behind Typography's More until it holds a value.
    if (stored === undefined) reveal("font-style");
    return editor;
  };

  /*
   * Every case below is driven from MORE THAN ONE option, and that is the point
   * rather than thoroughness for its own sake. `fontStyle` offers three, so an
   * implementation special-cased to whichever one a fixture happens to store —
   * pressing `italic` whenever anything is set, committing `oblique` for every
   * unpressed button, clearing only when `italic` is the pressed one — passes a
   * suite that only ever exercises that value, and passes it while being wrong
   * about the other two.
   */
  it.each(["normal", "italic", "oblique"])(
    "shows %s as the pressed option when it is the stored value",
    stored => {
      mountWith(stored);

      for (const button of allOptions()) {
        // The button's words are the keyword's plain name.
        expect(button.getAttribute("aria-pressed")).toBe(
          String(button.textContent === keywordLabel("font-style", stored))
        );
      }
    }
  );

  it.each(["normal", "italic", "oblique"])(
    "CLEARS when the pressed option %s is pressed again",
    stored => {
      /*
       * The only route to unset that does not spend a button on "neither".
       *
       * BOTH assertions are load-bearing. Re-writing a value the document
       * already holds produces NO ops — the write path treats "the document
       * already says this" as nothing to do — so `applyAll` is never reached
       * and the styles it would have left read as absent. Absent is also what a
       * clear leaves, so the value assertion alone passes for the very
       * implementation it exists to reject.
       */
      const editor = mountWith(stored);

      fireEvent.click(optionButton(stored));

      // Exactly once: a handler committing twice would satisfy "was called" and
      // spend two history entries on one gesture.
      expect(editor.applyAll).toHaveBeenCalledTimes(1);
      expect(styleAfter(editor)).toBeUndefined();
    }
  );

  it.each([
    ["italic", "normal"],
    ["italic", "oblique"],
    ["normal", "oblique"],
    // `italic` as a DESTINATION, which the rows above never make it: they only
    // ever click it while it is already pressed. Without this a handler reading
    // `pressed || option === "italic" ? null : option` clears instead of
    // storing it, and every row still passes.
    ["normal", "italic"],
    // And from UNSET, which is the state a newly styled node is in. A handler
    // treating an absent value as nothing-to-do would make the first click on
    // any option do nothing, with only this row to say so.
    [undefined, "italic"],
  ])("writes %s -> %s when a different option is pressed", (stored, next) => {
    /*
     * The positive control for the clear case, and the option-to-value mapping
     * with it: a handler that committed one constant for every unpressed button
     * would leave the clear assertions green while storing the wrong style.
     */
    const editor = mountWith(stored);

    fireEvent.click(optionButton(next));

    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    expect(styleAfter(editor)).toBe(next);
  });

  it("marks EVERY button invalid when the store refuses the edit", () => {
    /*
     * A control described by a refusal and not marked invalid announces the
     * message as a HINT rather than as a failure. `aria-invalid` sits on the
     * buttons rather than on the group because `role="group"` does not support
     * the state, so setting it there is an attribute a reader may ignore.
     *
     * Asserted across the whole control: one refused control has one state, and
     * marking only the button that was clicked would leave the other two
     * reading as valid parts of a control that is not.
     */
    const editor = mount({ typography: true });
    reveal("font-style");

    // The positive control, BEFORE the refusal. Without it an implementation
    // that marks every button invalid unconditionally passes — and that
    // regression announces untouched, perfectly editable controls as erroneous.
    for (const button of allOptions()) {
      expect(button.getAttribute("aria-invalid")).toBeNull();
    }

    editor.applyAll.mockReturnValue(null);
    fireEvent.click(optionButton("italic"));

    for (const button of allOptions()) {
      expect(button.getAttribute("aria-invalid")).toBe("true");
    }
    /*
     * Both identifiers are required to EXIST before they are compared. Omitting
     * the alert's id and the group's `aria-describedby` leaves both reads
     * `null`, and `null === null` would report the message as associated with
     * the control while nothing connects them.
     */
    const messageId = screen.getByRole("alert").getAttribute("id");
    const describedBy = fieldsOf("fontStyle")
      .getByRole("group")
      .getAttribute("aria-describedby");
    expect(messageId).toBeTruthy();
    expect(describedBy).toBeTruthy();
    expect(describedBy).toBe(messageId);
  });

  it("does not submit the entry it is mounted inside", () => {
    /*
     * The builder mounts inside the entry's `<form>` — `inspector-panel.test`
     * states it, and guards the same hazard for Enter in a text field. A button
     * with no explicit `type` defaults to `submit` there, so clicking a style
     * option would SAVE THE WHOLE ENTRY as well as applying the style.
     *
     * Rendered under a form deliberately: every other case here mounts at the
     * document root, where a missing `type` costs nothing and the defect is
     * invisible. The host context is part of the behaviour.
     */
    const submitted = vi.fn((event: React.FormEvent) => event.preventDefault());
    register({ typography: true });
    const editor = editorFor(documentOf());
    render(
      <form onSubmit={submitted}>
        <StyleInspectorPanel editor={editor} />
      </form>
    );
    reveal("font-style");

    fireEvent.click(optionButton("italic"));

    expect(submitted).not.toHaveBeenCalled();
    // The positive control: the click still did its own job, so this does not
    // pass merely because nothing happened at all.
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
  });

  it("does not write anything when the field's LABEL is clicked", () => {
    /*
     * The defect this guards is a click that edits the document without the
     * author touching a control: a `<label>` with `htmlFor` forwards its click
     * to the named element, so naming a button there would press it — or clear
     * it, when already pressed. The group's id sits on a `div`, which is not
     * labelable, so the association is inert by construction.
     */
    const editor = mountWith("italic");

    // The field's own label: the form toggle's row says the name as well.
    fireEvent.click(
      fieldsOf("fontStyle").getByText("font-style", { selector: "label *" })
    );

    expect(editor.applyAll).not.toHaveBeenCalled();
  });
});

/**
 * A per-side property drawn as the box it describes.
 *
 * Two things are asserted here that no CSS file can state: that the box is
 * drawn ONLY when the edited element's axes are known, and that each side is
 * marked with WHICH side it is so the stylesheet can place it by identity
 * rather than by counting siblings.
 *
 * The orientation is supplied rather than measured in most of these, because
 * jsdom computes neither `writing-mode` nor `direction` — which is the same
 * reason the panel treats an unreadable orientation as a reason to draw rows.
 * The last test does the measuring, through the wrapper that owns the canvas.
 */
describe("a per-side property is drawn as a box", () => {
  const LTR = { writingMode: "horizontal-tb", direction: "ltr" } as const;

  /** The Style panel with an orientation already resolved, or deliberately not. */
  function mountWithOrientation(
    orientation: { writingMode: string; direction: string } | undefined
  ) {
    register({ spacing: true });
    const editor = editorFor(documentOf());
    render(
      <StyleInspectorPanel
        editor={editor}
        {...(orientation === undefined ? {} : { sideOrientation: orientation })}
      />
    );
    return document.querySelector(
      '[data-property="padding"]'
    ) as HTMLElement | null;
  }

  /** The element carrying the box arrangement, which is INSIDE the property. */
  const frameOf = (box: HTMLElement | null) =>
    box?.querySelector(".nx-style-inspector__side-box") as HTMLElement | null;

  /** The one spacing box, margin around padding, in the element's axes. */
  function mountSpacingBox(orientation: {
    writingMode: string;
    direction: string;
  }) {
    register({ spacing: true });
    const editor = editorFor(documentOf());
    render(
      <StyleInspectorPanel editor={editor} sideOrientation={orientation} />
    );
    return {
      editor,
      box: document.querySelector(".nx-spacing-box") as HTMLElement | null,
    };
  }

  it("draws margin and padding as ONE box, padding inside margin", () => {
    // The design's box model: margin the outer ring, padding the inner, the
    // element in the middle, rather than two separate crosses of fields.
    const { box } = mountSpacingBox(LTR);

    expect(document.querySelectorAll(".nx-spacing-box")).toHaveLength(1);
    const margin = box?.querySelector('[data-ring="margin"]');
    const padding = margin?.querySelector('[data-ring="padding"]');
    expect(padding).toBeTruthy();
    expect(margin?.querySelectorAll(":scope > [data-side]")).toHaveLength(4);
    expect(padding?.querySelectorAll(":scope > [data-side]")).toHaveLength(4);
  });

  it("names each side in plain words for the element's axes", () => {
    // "Margin top" rather than "Top": the box is drawn because the
    // element's axes are known, and in them the sides have physical names.
    const { box } = mountSpacingBox(LTR);
    const within_ = within(box as HTMLElement);

    expect(within_.getByLabelText("Margin top")).toBeDefined();
    expect(within_.getByLabelText("Margin left")).toBeDefined();
    expect(within_.getByLabelText("Padding right")).toBeDefined();
    expect(within_.getByLabelText("Padding bottom")).toBeDefined();
  });

  it("mirrors the inline names on a right-to-left element", () => {
    const { box } = mountSpacingBox({
      writingMode: "horizontal-tb",
      direction: "rtl",
    });
    const field = within(box as HTMLElement).getByLabelText("Padding right");

    expect(field.closest("[data-side]")?.getAttribute("data-side")).toBe(
      "inlineStart"
    );
  });

  it("marks each side with WHICH side it is, not with its position", () => {
    /*
     * The property the stylesheet places on. The heading, a form selector and
     * the notice for a withdrawn property are all siblings of the four sides,
     * so a rule counting elements moves every side the moment one appears.
     */
    const box = mountWithOrientation(LTR);

    expect(frameOf(box)?.getAttribute("data-sides")).toBe("logical");
    // In the document in the order Tab visits them, the shorthand's order:
    // top, then the inline end (right in a left-to-right page), bottom, and
    // the inline start. Where each is DRAWN is the stylesheet's, by side.
    expect(
      Array.from(box?.querySelectorAll("[data-side]") ?? [], field =>
        field.getAttribute("data-side")
      )
    ).toEqual(["blockStart", "inlineEnd", "blockEnd", "inlineStart"]);
  });

  it("moves Tab through margin then padding, each Top, Right, Bottom, Left, and never onto a reset", () => {
    /*
     * Typed as an author types a box: a value, Tab, a value. Every side holds
     * a value first, so each has a reset beside it; a reset that was a Tab
     * stop would take the next value instead of the next side.
     *
     * The sequence is read as the browser builds it, since jsdom moves no
     * focus on Tab: every element in the box that takes focus from the
     * keyboard, in document order (no positive tabindex is used here). The
     * browser test in e2e presses the real key.
     */
    const all = {
      blockStart: "1px",
      inlineEnd: "1px",
      blockEnd: "1px",
      inlineStart: "1px",
    };
    register({ spacing: true });
    const editor = editorFor(
      documentOf({
        base: { [BASE_BREAKPOINT]: { margin: all, padding: all } },
      } as unknown as NodeStyles)
    );
    render(<StyleInspectorPanel editor={editor} sideOrientation={LTR} />);
    const box = within(
      document.querySelector(".nx-spacing-box") as HTMLElement
    );
    // The control: every side does have a reset to land on.
    expect(box.getAllByRole("button", { name: /^Reset / })).toHaveLength(8);

    const order = [
      "Margin top",
      "Margin right",
      "Margin bottom",
      "Margin left",
      "Padding top",
      "Padding right",
      "Padding bottom",
      "Padding left",
    ];
    const stops = Array.from(
      document
        .querySelector(".nx-spacing-box")
        ?.querySelectorAll<HTMLElement>("input, button, [tabindex]") ?? []
    ).filter(
      element =>
        element.tabIndex >= 0 &&
        !(element as HTMLInputElement | HTMLButtonElement).disabled
    );
    const visited = stops.map(
      element =>
        element.getAttribute("aria-label") ??
        (element as HTMLInputElement).labels?.[0]?.textContent?.trim() ??
        ""
    );

    expect(visited).toEqual(order);
  });

  it("resets the focused side with Alt+Backspace, as its reset button does", () => {
    const styles = {
      base: { [BASE_BREAKPOINT]: { margin: { blockStart: "8px" } } },
    } as unknown as NodeStyles;
    register({ spacing: true });
    const byButton = editorFor(documentOf(styles));
    const first = render(
      <StyleInspectorPanel editor={byButton} sideOrientation={LTR} />
    );
    fireEvent.click(
      within(
        document.querySelector(".nx-spacing-box") as HTMLElement
      ).getByRole("button", { name: /^Reset Margin top/ })
    );
    first.unmount();

    const byKey = editorFor(documentOf(styles));
    render(<StyleInspectorPanel editor={byKey} sideOrientation={LTR} />);
    const top = within(
      document.querySelector(".nx-spacing-box") as HTMLElement
    ).getByLabelText("Margin top");
    fireEvent.keyDown(top, { key: "Backspace", altKey: true });

    // The same write the button makes, so the key is the reset and not a
    // second, slightly different one.
    expect(byKey.applyAll).toHaveBeenCalledTimes(1);
    expect(byKey.applyAll.mock.calls[0]?.[0]).toEqual(
      byButton.applyAll.mock.calls[0]?.[0]
    );
  });

  it("leaves Alt+Backspace alone on a side with nothing to reset", () => {
    const { editor, box } = mountSpacingBox(LTR);
    const top = within(box as HTMLElement).getByLabelText("Margin top");

    // `fireEvent` answers whether the default went ahead: the key still
    // deletes a word in the field when there is nothing to reset.
    const wentAhead = fireEvent.keyDown(top, {
      key: "Backspace",
      altKey: true,
    });

    expect(wentAhead).toBe(true);
    expect(editor.applyAll).not.toHaveBeenCalled();
  });

  it("goes round the box mirrored on a right-to-left element", () => {
    // The order is the sides' logical one: top, inline end, bottom, inline
    // start, which on a right-to-left element is top, left, bottom, right.
    const { box } = mountSpacingBox({
      writingMode: "horizontal-tb",
      direction: "rtl",
    });
    const names = Array.from(
      box?.querySelectorAll<HTMLButtonElement>(
        "[data-ring='margin'] > [data-side] .nx-spacing-side"
      ) ?? [],
      side => side.labels?.[0]?.textContent?.trim() ?? ""
    );

    expect(names).toEqual([
      "Margin top",
      "Margin left",
      "Margin bottom",
      "Margin right",
    ]);
  });

  /** A side's description, read as assistive technology reads it. */
  function descriptionOf(field: HTMLElement): string {
    return (field.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map(id => document.getElementById(id)?.textContent ?? "")
      .join(" ");
  }

  it("names the reset key in each side's description, as this keyboard spells it", () => {
    const { box } = mountSpacingBox(LTR);
    const top = within(box as HTMLElement).getByLabelText("Margin top");

    expect(descriptionOf(top)).toBe("Alt+Backspace resets this side.");
    // A description, not an error: the side is not marked invalid by it.
    expect(top.getAttribute("aria-invalid")).toBeNull();
  });

  it("names the key Option+Delete on a Mac, in words", () => {
    const original = Object.getOwnPropertyDescriptor(
      window.navigator,
      "platform"
    );
    Object.defineProperty(window.navigator, "platform", {
      value: "MacIntel",
      configurable: true,
    });
    try {
      const { box } = mountSpacingBox(LTR);
      const top = within(box as HTMLElement).getByLabelText("Margin top");

      // In words, as a Mac keyboard labels the keys: a spoken description
      // where glyphs like ⌥ would be skipped.
      expect(descriptionOf(top)).toBe("Option+Delete resets this side.");
    } finally {
      if (original !== undefined) {
        Object.defineProperty(window.navigator, "platform", original);
      }
    }
  });

  it("carries the EDITED ELEMENT's axes, so its grid resolves in them", () => {
    /*
     * Grid columns run along the inline axis, so putting the element's own
     * writing mode on the box is what makes column one the inline START edge in
     * a right-to-left page as well as a left-to-right one. Read from the style
     * attribute because that is the whole mechanism — there is no map from
     * logical side to physical edge anywhere to assert instead.
     */
    const box = mountWithOrientation({
      writingMode: "vertical-rl",
      direction: "rtl",
    });

    /*
     * Read as custom properties, which is how they are handed over: applied
     * inline they would outrank every selector, and the narrow fallback could
     * only take the axes back by shouting.
     */
    expect(frameOf(box)?.style.getPropertyValue("--nx-side-writing-mode")).toBe(
      "vertical-rl"
    );
    expect(frameOf(box)?.style.getPropertyValue("--nx-side-direction")).toBe(
      "rtl"
    );
  });

  it("draws ROWS, not a box, when the element's axes are unknown", () => {
    /*
     * The whole reason the reading is allowed to fail. A box is a positional
     * claim — this control is the leading edge — and an unknown orientation
     * cannot support one. Four labelled rows name their side in words instead,
     * which is true whichever way the element runs.
     *
     * `undefined` here is the ordinary state, not an error: the canvas mounts
     * after styles load, and a block whose render returns a promise shows a
     * fallback first.
     */
    const box = mountWithOrientation(undefined);

    expect(frameOf(box)).toBeNull();
    expect(box?.querySelectorAll("[data-side]").length).toBe(0);
    // The sides are still all there and still named — the fallback is a layout
    // change, never a control that goes missing.
    expect(
      within(box as HTMLElement).getByLabelText("Block start")
    ).toBeDefined();
    expect(
      within(box as HTMLElement).getByLabelText("Inline start")
    ).toBeDefined();
  });

  it("resolves the axes from the CANVAS, through the panel that owns it", () => {
    /*
     * The forwarding hop, and the only test here that measures rather than is
     * told. `StyleInspectorPanel` taking an orientation proves nothing about
     * `InspectorPanel` reading one, and that is the component the page-builder
     * plugin mounts.
     */
    const canvasRoot = document.createElement("div");
    const drawn = document.createElement("div");
    drawn.setAttribute("data-nx-node", "a");
    canvasRoot.append(drawn);
    document.body.append(canvasRoot);

    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation(((
      element: Element,
      pseudo?: string | null
    ) =>
      element === drawn
        ? ({
            writingMode: "horizontal-tb",
            direction: "rtl",
          } as unknown as CSSStyleDeclaration)
        : real(element, pseudo)) as typeof window.getComputedStyle);

    register({ spacing: true });
    render(
      <InspectorPanel
        editor={editorFor(documentOf())}
        canvasRoot={canvasRoot}
      />
    );
    // The Inspector opens on Content, and the box lives in the Style tab.
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));

    const box = document.querySelector(
      '[data-property="padding"]'
    ) as HTMLElement | null;
    expect(frameOf(box)?.getAttribute("data-sides")).toBe("logical");
    expect(frameOf(box)?.style.getPropertyValue("--nx-side-direction")).toBe(
      "rtl"
    );
  });
});

describe("opacity in percent", () => {
  it("shows a stored opacity in percent, in the field and on its slider", () => {
    mount({ effects: true }, { base: { [BASE_BREAKPOINT]: { opacity: 0.5 } } });
    const field = screen.getByRole("textbox", { name: "Opacity" });
    expect((field as HTMLInputElement).value).toBe("50");
    expect(
      screen
        .getByRole("slider", { name: "Opacity slider" })
        .getAttribute("aria-valuenow")
    ).toBe("50");
  });

  it("stores a typed percent as the fraction CSS takes", () => {
    const editor = mount({ effects: true });
    const field = screen.getByRole("textbox", { name: "Opacity" });
    fireEvent.change(field, { target: { value: "80" } });
    fireEvent.blur(field);
    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]).toMatchObject({
      patch: { styles: { base: { [BASE_BREAKPOINT]: { opacity: 0.8 } } } },
    });
  });

  it("stores the slider's percent as the fraction once the drag settles", () => {
    const editor = mount(
      { effects: true },
      { base: { [BASE_BREAKPOINT]: { opacity: 0.5 } } }
    );
    const slider = screen.getByRole("slider", { name: "Opacity slider" });
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(JSON.stringify(editor.applyAll.mock.calls)).toContain(
      '"opacity":0.49'
    );
  });

  it("points the slider at a refusal, as the number beside it is", () => {
    mount({ effects: true });
    const field = screen.getByRole("textbox", { name: "Opacity" });
    fireEvent.change(field, { target: { value: "lots" } });
    fireEvent.blur(field);
    const alert = screen.getByRole("alert");
    expect(
      screen
        .getByRole("slider", { name: "Opacity slider" })
        .getAttribute("aria-describedby")
    ).toBe(alert.id);
  });

  it("draws no slider over a keyword, which no position on it stands for", () => {
    // A slider at 100% over `inherit` would show a value that is not there,
    // and a nudge would replace the keyword with one built from it.
    mount(
      { effects: true },
      { base: { [BASE_BREAKPOINT]: { opacity: "inherit" } } }
    );
    expect(screen.queryByRole("slider", { name: "Opacity slider" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Opacity" })).toBeDefined();
  });

  it("keeps a typed percent's precision, dividing it by 100 and no more", () => {
    // The number is the exact path; only the slider is whole percent.
    const editor = mount({ effects: true });
    const field = screen.getByRole("textbox", { name: "Opacity" });
    fireEvent.change(field, { target: { value: "12.345" } });
    fireEvent.blur(field);
    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]).toMatchObject({
      patch: { styles: { base: { [BASE_BREAKPOINT]: { opacity: 0.12345 } } } },
    });
  });

  it("commits a typed percent on Enter without submitting the entry", () => {
    // The builder mounts inside the entry's form.
    const submitted = vi.fn((event: React.FormEvent) => event.preventDefault());
    register({ effects: true });
    const editor = editorFor(documentOf());
    render(
      <form onSubmit={submitted}>
        <StyleInspectorPanel editor={editor} />
      </form>
    );
    const field = screen.getByRole("textbox", { name: "Opacity" });
    fireEvent.change(field, { target: { value: "40" } });
    expect(fireEvent.keyDown(field, { key: "Enter" })).toBe(false);
    expect(submitted).not.toHaveBeenCalled();
  });

  it("says in its label's tooltip that it is in percent", async () => {
    // The catalog's summary reads "0 to 1", which the field no longer takes.
    mount({ effects: true });
    const title = await hintOf("Opacity");
    expect(title).toMatch(/percent/);
    expect(title).not.toMatch(/0 to 1/);
  });

  it("names its unit for a screen reader, which hears no % sign", () => {
    mount({ effects: true });
    expect(
      screen.getByRole("textbox", { name: "Opacity", description: "percent" })
    ).toBeDefined();
  });

  it("passes a CSS-wide keyword through, unscaled", () => {
    const editor = mount({ effects: true });
    const field = screen.getByRole("textbox", { name: "Opacity" });
    fireEvent.change(field, { target: { value: "inherit" } });
    fireEvent.blur(field);
    expect(editor.applyAll.mock.calls[0]?.[0]?.[0]).toMatchObject({
      patch: {
        styles: { base: { [BASE_BREAKPOINT]: { opacity: "inherit" } } },
      },
    });
  });
});

describe("an aspect ratio", () => {
  it("is a menu of ratios by name where the stored ratio is one it can draw", () => {
    mount(
      { dimensions: true },
      { base: { [BASE_BREAKPOINT]: { aspectRatio: "16 / 9" } } }
    );
    expect(fieldsOf("aspectRatio").getByRole("combobox").textContent).toBe(
      "16:9"
    );
  });

  it("keeps the text field for a ratio the menu cannot draw", () => {
    mount(
      { dimensions: true },
      { base: { [BASE_BREAKPOINT]: { aspectRatio: "auto 4 / 3" } } }
    );
    expect(fieldsOf("aspectRatio").queryByRole("combobox")).toBeNull();
    expect(fieldsOf("aspectRatio").getByRole("textbox")).toBeDefined();
  });
});

describe("an image's focal point", () => {
  /** An image with the given fit, drawn on the canvas as `img`. */
  function mountImage(fit: string | undefined, picture?: string) {
    register({ dimensions: true });
    const styles =
      fit === undefined
        ? undefined
        : ({ base: { [BASE_BREAKPOINT]: { objectFit: fit } } } as NodeStyles);
    const editor = editorFor(documentOf(styles));
    render(
      <FocalFrame.Provider value={{ picture }}>
        <StyleInspectorPanel editor={editor} renderedTag="img" />
      </FocalFrame.Provider>
    );
    return editor;
  }

  it("shows beside a fit that leaves a choice of where the picture sits", () => {
    // Scale down is None or Contain, whichever is smaller: it sits too.
    for (const fit of ["cover", "contain", "none", "scale-down"]) {
      mountImage(fit);
      openSection(/^Size/);
      expect(
        screen.getByRole("radiogroup", { name: "Focal point" })
      ).toBeDefined();
      cleanup();
      clearBlocks();
    }
  });

  it("shows on an image whatever its fit, as anything an image uses does", () => {
    // Where it shows is the engine's answer, which is about the element: a
    // replaced one takes an object position. The fit decides only what the
    // point says it does.
    for (const fit of ["fill", undefined]) {
      mountImage(fit);
      openSection(/^Size/);
      expect(
        screen.getByRole("radiogroup", { name: "Focal point" })
      ).toBeDefined();
      cleanup();
      clearBlocks();
    }
  });

  it("is drawn over the block's own picture, and writes object-position", () => {
    const editor = mountImage("cover", "/team.png");
    expect(
      document.querySelector(".nx-focal__picture")?.getAttribute("src")
    ).toBe("/team.png");
    expect(screen.getByText("Kept in view")).toBeDefined();
    fireEvent.click(screen.getByRole("radio", { name: "Top" }));
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).toContain(
      '"objectPosition":"center top"'
    );
  });

  it("does not choose a point when its label is clicked", () => {
    const editor = mountImage("cover");
    fireEvent.click(screen.getByText("Focal point"));
    expect(editor.applyAll).not.toHaveBeenCalled();
  });
});

describe("an image's fit", () => {
  it("is named Image fit, its CSS name in the label's tooltip", async () => {
    // "Object fit" is how CSS names it; the panel's word is "Image fit".
    register({ dimensions: true });
    render(
      <StyleInspectorPanel
        editor={editorFor(
          documentOf({ base: { [BASE_BREAKPOINT]: { objectFit: "cover" } } })
        )}
        renderedTag="img"
      />
    );
    openSection(/^Size/);
    expect(screen.getByRole("radiogroup", { name: "Image fit" })).toBeDefined();
    // Size's own Fit, not Inside its parent's Fill / Fit / Fixed choice.
    const row = document.querySelector<HTMLElement>(
      '[data-property="objectFit"]'
    )!;
    fireEvent.pointerMove(row.querySelector(".nx-inspector__field")!);
    const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
    expect(tip.textContent).toMatch(/^How the picture fills .*object-fit/);
  });
});

describe("opacity's unit in words", () => {
  /** The ids describing the opacity field. */
  const described = () =>
    (
      screen
        .getByRole("textbox", { name: /^Opacity/ })
        .getAttribute("aria-describedby") ?? ""
    )
      .split(" ")
      .map(id => document.getElementById(id)?.textContent ?? "");

  it("says percent while the value is a number", () => {
    mount({ effects: true }, { base: { [BASE_BREAKPOINT]: { opacity: 0.5 } } });
    expect(described()).toContain("percent");
  });

  it("decides from what the field shows, an inherited keyword included", () => {
    // Unset here, the field shows what reaches it as its hint; a keyword
    // there has no unit either, and a number there does.
    expect(describedWithUnit(undefined, "unit", "", "inherit")).toBeUndefined();
    expect(describedWithUnit("err", "unit", "", "50")).toBe("err unit");
    expect(describedWithUnit(undefined, "unit", "", undefined)).toBe("unit");
    expect(describedWithUnit(undefined, "unit", "40", "inherit")).toBe("unit");
  });

  it("says no unit for a keyword, which has none", () => {
    mount(
      { effects: true },
      { base: { [BASE_BREAKPOINT]: { opacity: "inherit" } } }
    );
    expect(described()).not.toContain("percent");
  });
});

describe("text decoration", () => {
  it("is drawn as icons where the stored value is one it can read", () => {
    mount(
      { typography: true },
      { base: { [BASE_BREAKPOINT]: { textDecoration: "underline dotted" } } }
    );
    const row = fieldsOf("textDecoration");
    expect(
      row.getByRole("radio", { name: "Underline" }).getAttribute("aria-checked")
    ).toBe("true");
    expect(row.getByRole("button", { name: /style$/ })).toBeDefined();
  });

  it("keeps the text field for a value the icons cannot draw", () => {
    mount(
      { typography: true },
      { base: { [BASE_BREAKPOINT]: { textDecoration: "underline overline" } } }
    );
    const row = fieldsOf("textDecoration");
    expect(row.queryByRole("radio")).toBeNull();
    expect(row.getByRole("textbox")).toBeDefined();
  });

  it("focuses the icons from the label without choosing or clearing a line", () => {
    // A label's `for` would CLICK the tab stop's radio, clearing the line
    // chosen or writing the first.
    const editor = mount(
      { typography: true },
      { base: { [BASE_BREAKPOINT]: { textDecoration: "underline dotted" } } }
    );
    const label = document.querySelector(
      '[data-property="textDecoration"] label'
    ) as HTMLLabelElement;
    expect(label.htmlFor).toBe("");
    fireEvent.click(label);
    expect(document.activeElement?.getAttribute("role")).toBe("radio");
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Underline"
    );
    expect(editor.applyAll).not.toHaveBeenCalled();
  });

  it("keeps the label's `for` on the text field the icons give way to", () => {
    mount(
      { typography: true },
      { base: { [BASE_BREAKPOINT]: { textDecoration: "underline overline" } } }
    );
    const label = document.querySelector(
      '[data-property="textDecoration"] label'
    ) as HTMLLabelElement;
    expect(label.htmlFor).toBe(
      fieldsOf("textDecoration").getByRole("textbox").id
    );
  });
});

describe("letter case", () => {
  it("is named by its CSS name in CSS properties, its plain words in the tooltip", async () => {
    // Added in "CSS properties", where the CSS name is what a developer
    // looks for; "Letter case" says what it is.
    mount(
      { typography: true },
      { base: { [BASE_BREAKPOINT]: { textTransform: "uppercase" } } }
    );
    const group = screen.getByRole("radiogroup", { name: "text-transform" });
    expect(await hintOf("text-transform")).toMatch(/^Letter case/);
    expect(
      within(group).getByRole("radio", { name: "Uppercase" })
    ).toBeDefined();
  });
});

describe("a font size's unit menu", () => {
  it("leaves the absolute size keywords out, where they read as nothing", () => {
    // "x-large" says no size an author can picture; the site's variables,
    // offered beside the field, do.
    register({ typography: true });
    render(<StyleInspectorPanel editor={editorFor(documentOf())} />);
    fireEvent.click(screen.getByLabelText("Unit for Font size"));
    const spelled = screen
      .getAllByRole("option")
      .map(option => option.getAttribute("title"));
    for (const keyword of ["xx-small", "small", "medium", "x-large"]) {
      expect(spelled).not.toContain(keyword);
    }
    // A relative keyword a size has no other way to say stays.
    expect(spelled).toContain("smaller");
  });
});

describe("the Baseline gate on the panel", () => {
  it("offers no control for a withheld keyword", () => {
    mount({ layout: true }, CUSTOM_DISPLAY);

    fireEvent.click(screen.getByLabelText("More Display values"));

    expect(screen.getByRole("option", { name: "Inline flex" })).toBeDefined();
    expect(screen.queryByRole("option", { name: "Contents only" })).toBeNull();
  });

  it("names a keyword in words, with its CSS spelling in the tooltip", () => {
    // "inline-flex" read as code; the words are what an author picks from.
    mount({ layout: true }, CUSTOM_DISPLAY);
    fireEvent.click(screen.getByLabelText("More Display values"));
    const option = screen.getByRole("option", { name: "Inline flex" });
    expect(option.getAttribute("title")).toBe("inline-flex");
  });

  it("offers a stored spelling once, in words, in the place of the keyword it spells", () => {
    // The validator stores `DENSE ROW` as the row dense it is, so the menu
    // names it once in words, in the place of both spellings of that value,
    // rather than adding an item read as code.
    const styles = {
      base: {
        [BASE_BREAKPOINT]: { display: "grid", gridAutoFlow: "DENSE ROW" },
      },
    } as NodeStyles;
    mount({ layout: true }, styles);
    fireEvent.click(screen.getByRole("combobox", { name: /^grid-auto-flow/ }));
    const options = screen.getAllByRole("option", { name: "Row, fill gaps" });
    expect(options).toHaveLength(1);
    expect(options[0]?.getAttribute("title")).toBe("DENSE ROW");
    expect(screen.queryByRole("option", { name: "DENSE ROW" })).toBeNull();
  });

  it("offers a stored spelling once among the values beside the icons", () => {
    const styles = {
      base: { [BASE_BREAKPOINT]: { display: "INLINE-FLEX" } },
    } as NodeStyles;
    mount({ layout: true }, styles);
    fireEvent.click(screen.getByLabelText("More Display values"));
    const options = screen.getAllByRole("option", { name: "Inline flex" });
    expect(options).toHaveLength(1);
    expect(options[0]?.getAttribute("title")).toBe("INLINE-FLEX");
  });

  it("shows a stored withheld value clear-only, and says why", () => {
    const styles = {
      base: { [BASE_BREAKPOINT]: { display: "contents" } },
    } as NodeStyles;
    const editor = mount({ layout: true }, styles);

    const display = fieldsOf("display");
    expect(display.queryByRole("combobox")).toBeNull();
    expect(display.getByText("contents")).toBeDefined();
    expect(
      display.getByText(/not every major browser supports it yet/)
    ).toBeDefined();

    fireEvent.click(display.getByRole("button", { name: "Clear Display" }));
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
  });
});

describe("a read-only design", () => {
  // Effects alone, so its section is the open one and "+ Add CSS property"
  // is drawn whenever it is allowed: the locked case then cannot pass by
  // absence.
  const opacityInput = () =>
    fieldsOf("opacity").getByLabelText("Opacity") as HTMLInputElement;

  it("says why and disables every control, adding included, while the block is locked", () => {
    register({ effects: true });
    const document = documentOf();
    const locked = {
      ...document,
      nodes: [{ ...document.nodes[0], locked: true }],
    } as BlockDocument;
    render(<StyleInspectorPanel editor={editorFor(locked)} />);

    expect(
      screen.getByText(/Locked: it can't be moved, deleted or edited/)
    ).toBeDefined();
    expect(opacityInput().matches(":disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^CSS properties/ }));
    expect(
      screen.queryByRole("button", { name: "+ Add CSS property" })
    ).toBeNull();
  });

  it("leaves the editor around the property list in the accessibility tree", async () => {
    // A modal list would mark everything outside it aria-hidden while those
    // controls stay focusable (axe: aria-hidden-focus). Nothing is hidden.
    register({ effects: true });
    render(<StyleInspectorPanel editor={editorFor(documentOf())} />);
    fireEvent.click(screen.getByRole("button", { name: /^CSS properties/ }));
    fireEvent.click(screen.getByRole("button", { name: "+ Add CSS property" }));
    await screen.findByRole("listbox");

    expect(document.querySelector('[data-aria-hidden="true"]')).toBeNull();
  });

  it("leaves every control editable on a block nothing locks", () => {
    // The positive control for the case above.
    register({ effects: true });
    render(<StyleInspectorPanel editor={editorFor(documentOf())} />);

    expect(opacityInput().matches(":disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /^CSS properties/ }));
    expect(
      screen.getByRole("button", { name: "+ Add CSS property" })
    ).toBeDefined();
  });

  it("refuses a write once a lock lands after the panel drew", () => {
    // The guard is the write path's own, asked of the live document: a lock set
    // in Layers after the panel drew still stops the next edit, though the
    // field on screen was drawn editable.
    register({ spacing: true });
    const document = documentOf();
    const editor = editorFor(document);
    render(<StyleInspectorPanel editor={editor} />);
    const input = fieldsOf("margin").getByLabelText("Block start");

    editor.document = {
      ...document,
      nodes: [{ ...document.nodes[0], locked: true }],
    } as BlockDocument;
    fireEvent.change(input, { target: { value: "8px" } });
    fireEvent.blur(input);

    expect(editor.applyAll).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(/locked/);
  });
});

describe("which elements count as media for the fit controls", () => {
  const fitShown = (renderedTag: string) => {
    register({ dimensions: true });
    const editor = editorFor(documentOf());
    // With the page's cascade, as the canvas reads it: before that, what the
    // block draws is not known and nothing is hidden for it.
    const { unmount } = render(
      <StyleInspectorPanel
        editor={editor}
        renderedTag={renderedTag}
        cascade={{ nodes: editor.document.nodes, entries: [] } as never}
      />
    );
    openSection(/^Size/);
    const shown =
      document.querySelector('[data-property="objectFit"]') !== null;
    unmount();
    clearBlocks();
    return shown;
  };

  it("shows them on an image and not on a picture wrapper", () => {
    expect(fitShown("img")).toBe(true);
    // A `<picture>` only chooses a source; the image inside it is what fits.
    expect(fitShown("picture")).toBe(false);
    expect(fitShown("div")).toBe(false);
  });

  it("names the fit Image fit on an image, and plainly Fit on a frame or a video", () => {
    const fitName = (renderedTag: string) => {
      register({ dimensions: true });
      const editor = editorFor(documentOf());
      const { unmount } = render(
        <StyleInspectorPanel
          editor={editor}
          renderedTag={renderedTag}
          cascade={{ nodes: editor.document.nodes, entries: [] } as never}
        />
      );
      openSection(/^Size/);
      // The fit's choices, by the name an assistive reader hears.
      const name = ["Image fit", "Fit"].find(
        each => screen.queryByRole("radiogroup", { name: each }) !== null
      );
      unmount();
      clearBlocks();
      return name;
    };
    // An Embed draws a frame, which may hold a video, a map or a page.
    expect(fitName("iframe")).toBe("Fit");
    expect(fitName("video")).toBe("Fit");
    // The control: a picture keeps its own word.
    expect(fitName("img")).toBe("Image fit");
  });

  it("names the fit plainly Fit where nothing says the block draws a picture", () => {
    // As a block style is edited from Design: no block on the canvas, so
    // nothing says what it draws, and an Embed's style is no picture's.
    register({ dimensions: true });
    render(<StyleInspectorPanel editor={editorFor(documentOf())} />);
    openSection(/^Size/);
    expect(screen.queryByRole("radiogroup", { name: "Fit" })).not.toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Image fit" })).toBeNull();
  });

  it("shows them before the canvas has said what the block draws", () => {
    register({ dimensions: true });
    render(<StyleInspectorPanel editor={editorFor(documentOf())} />);
    openSection(/^Size/);
    expect(
      document.querySelector('[data-property="objectFit"]')
    ).not.toBeNull();
  });
});

describe("a colour that does not follow light and dark", () => {
  it("is marked on the control holding it", () => {
    mount(
      { color: true },
      { base: { [BASE_BREAKPOINT]: { color: "#1d2b6b" } } }
    );
    expect(
      fieldsOf("color").getByText(/Not adapted to dark mode/)
    ).toBeDefined();
  });

  it("is not marked once a variable holds the colour", () => {
    mount(
      { color: true },
      { base: { [BASE_BREAKPOINT]: { color: { $token: "color.text" } } } }
    );
    expect(
      fieldsOf("color").queryByText(/Not adapted to dark mode/)
    ).toBeNull();
  });
});

describe("the Font control", () => {
  const INTER = {
    family: "Inter",
    src: [{ url: "/api/media/a/raw", format: "woff2" }],
    weight: "100 900",
    source: { kind: "google" as const, id: "inter", category: "sans-serif" },
  };

  function mountFonts(onManageFonts?: () => void) {
    register({ typography: true });
    const editor = editorFor(documentOf());
    render(
      <StyleInspectorPanel
        editor={editor}
        fonts={{ faces: [INTER], fromCode: [], onManageFonts }}
      />
    );
    return editor;
  }

  it("removes a family the site does not have through the row's one reset", () => {
    register({ typography: true });
    const editor = editorFor(
      documentOf({
        base: { [BASE_BREAKPOINT]: { fontFamily: "Comic Sans MS, cursive" } },
      })
    );
    render(
      <StyleInspectorPanel
        editor={editor}
        fonts={{ faces: [INTER], fromCode: [] }}
      />
    );
    const field = fieldsOf("fontFamily");
    expect(field.queryByRole("button", { name: "Clear Font" })).toBeNull();
    fireEvent.click(field.getByRole("button", { name: /^Reset Font/ }));
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
  });

  it("is a list of the site's fonts, with no box to type a family into", () => {
    mountFonts();
    const field = fieldsOf("fontFamily");
    expect(field.queryByRole("textbox")).toBeNull();
    const control = field.getByRole("button", { name: /^Font, / });
    expect(control.getAttribute("aria-haspopup")).toBe("listbox");
  });

  it("writes the family picked, with its generic after it", () => {
    const editor = mountFonts();
    fireEvent.click(
      fieldsOf("fontFamily").getByRole("button", { name: /^Font, / })
    );
    fireEvent.click(screen.getByRole("option", { name: "Inter" }));
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(editor.applyAll.mock.calls[0]?.[0])).toContain(
      '\\"Inter\\", sans-serif'
    );
  });

  it("hands Design's fonts to the author who asks", () => {
    const onManageFonts = vi.fn();
    mountFonts(onManageFonts);
    fireEvent.click(
      fieldsOf("fontFamily").getByRole("button", { name: /^Font, / })
    );
    fireEvent.click(screen.getByRole("button", { name: "Manage fonts…" }));
    expect(onManageFonts).toHaveBeenCalledTimes(1);
  });
});

describe("what the Style tab tells the panel's filter", () => {
  it("reports the shared style's own values while one is the target", () => {
    // The block holds a background; Card, the target, holds a colour. The
    // filter keeps what these controls show: Card's.
    register({ color: true, background: true });
    const editor = editorFor(
      documentOf({
        base: { [BASE_BREAKPOINT]: { backgroundColor: "#123456" } },
      } as NodeStyles)
    );
    const target = {
      kind: "shared" as const,
      worn: [],
      style: {
        id: "cls-1",
        name: "Card",
        styles: { base: { [BASE_BREAKPOINT]: { color: "#ff0000" } } },
      } as never,
      readOnly: undefined,
      write: async () => undefined,
    };
    const report = vi.fn();
    render(
      <SettingsFilterProvider initial={{ onlyChanged: true }}>
        <StyleReportContext.Provider value={report}>
          <StyleInspectorPanel editor={editor} target={target} />
        </StyleReportContext.Provider>
      </SettingsFilterProvider>
    );
    const sections = report.mock.lastCall?.[0]?.sections as
      | readonly { properties: readonly { property: string; set: boolean }[] }[]
      | undefined;
    const set = (sections ?? [])
      .flatMap(section => section.properties)
      .filter(property => property.set)
      .map(property => property.property);
    expect(set).toContain("color");
    expect(set).not.toContain("backgroundColor");
    // And says a shared style is the target, which draws no block shortcuts.
    expect(report.mock.lastCall?.[0]?.shared).toBe(true);
    // And reports the style's own values at every state and device, which
    // "Also changed on" reads, not the block's.
    expect(report.mock.lastCall?.[0]?.styles).toEqual({
      base: { [BASE_BREAKPOINT]: { color: "#ff0000" } },
    });
  });
});
