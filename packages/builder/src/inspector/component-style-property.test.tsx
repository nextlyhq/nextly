// @vitest-environment jsdom

/**
 * A component's block style property in the editor.
 *
 * Inside the component: the block style tiles of a block offer "Let each
 * page change Style", which adds a Style property whose default is the style
 * the block wears. On a copy: its Style row offers the block's type's styles,
 * picks one as the copy's own value, and says so when the style it holds is
 * gone. A copy of a component with no variants says "No variants yet · Add
 * one in the component" to someone who may edit the component, and nothing
 * to anyone else. A color is never offered as a property.
 */
import {
  blockLooks,
  clearBlocks,
  COMPONENT_INSTANCE_TYPE,
  DOCUMENT_FORMAT_VERSION,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type ComponentDocument,
  type NamedClass,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import {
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

import { useEditorState, type EditorState } from "../store/editor-state";
import { settingCandidates } from "../make-component-setting";
import { exposeOffer } from "../panels/components/component-fields";
import type { SharedBlockVerbs } from "../shell/keyboard-actions";

import { InspectorPanel } from "./inspector-panel";
import { styleChoiceOf } from "./instance-inspector";
import { blockStyleCards } from "./style-inspector/applied-style.fixture";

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

/** A site's own block style for a type, made in Design. */
function siteStyle(id: string, label: string, blockType: string): NamedClass {
  return {
    id,
    slug: id,
    label,
    orderIndex: 100,
    styles: {},
    blockType,
  };
}

const LIBRARY: readonly NamedClass[] = [
  ...blockLooks(coreBlocks as never),
  siteStyle("chip-dark", "Dark", "core/button"),
  siteStyle("chip-yellow", "Yellow", "core/button"),
  siteStyle("band-dark", "Band dark", "core/section"),
];

const button = coreBlocks.find(each => each.name === "core/button");

const chipButton: BlockNode = {
  id: "b",
  type: "core/button",
  version: button?.version ?? 1,
  props: { label: "News" },
  classes: ["chip-dark"],
};

const CHIP: ComponentDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "component",
  nodes: [chipButton],
  exposed: [
    {
      id: "style",
      label: "Style",
      nodeId: "b",
      propPath: "blockStyle",
      type: "style",
    },
  ],
};

function shared(verbs: Omit<SharedBlockVerbs, "withLocks">): SharedBlockVerbs {
  return { ...verbs, withLocks: () => verbs.actions };
}

const MAY_EDIT = shared({
  actions: [{ id: "edit-component", label: "Edit component", enabled: true }],
  run: vi.fn(),
});

/** An editor over a page holding one copy of the chip, selected. */
function copyEditor(props: Record<string, unknown> = {}) {
  const document = {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      {
        id: "p",
        type: COMPONENT_INSTANCE_TYPE,
        version: 1,
        props: { componentId: "chip", ...props },
      },
    ],
  } as BlockDocument;
  return {
    document,
    selectedId: "p",
    selection: { ids: ["p"], primary: "p" },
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
  } as unknown as EditorState & { apply: ReturnType<typeof vi.fn> };
}

function mountCopy(
  definition: ComponentDocument,
  props: Record<string, unknown> = {},
  options: { verbs?: SharedBlockVerbs; library?: readonly NamedClass[] } = {}
) {
  const editor = copyEditor(props);
  render(
    <InspectorPanel
      editor={editor}
      classLibrary={options.library ?? LIBRARY}
      componentLibrary={{
        definitions: new Map([["chip", definition]]),
        components: [{ id: "chip", title: "Category chip", document: CHIP }],
      }}
      {...(options.verbs === undefined ? {} : { verbs: options.verbs })}
    />
  );
  return editor;
}

describe("the styles a Style property offers", () => {
  it("are the block styles of the target's type, its own look first", () => {
    const choice = styleChoiceOf(
      {
        id: "style",
        type: "style",
        value: undefined,
        cleared: false,
        source: "definition",
      },
      CHIP,
      LIBRARY
    );
    const buttonStyles = LIBRARY.filter(
      cls => cls.blockType === "core/button" && cls.isDefault !== true
    ).map(cls => cls.id);
    expect(choice?.options.map(option => option.value)).toEqual([
      "",
      ...buttonStyles,
    ]);
    expect(choice?.options.map(option => option.value)).not.toContain(
      "band-dark"
    );
    // The component's own style is the default shown.
    expect(choice?.shown).toBe("chip-dark");
  });
});

describe("a copy's Style where its block's styles are gone", () => {
  it("keeps the block's own look to go back to, and the warning", () => {
    const quote: ComponentDocument = {
      ...CHIP,
      nodes: [{ ...chipButton, type: "acme/plain" }],
    };
    registerBlocks(
      [
        {
          name: "acme/plain",
          version: 1,
          description: "A block with no styles.",
          example: { props: {} },
          render: () => null,
        },
      ] as never,
      { source: "plain" }
    );
    const choice = styleChoiceOf(
      {
        id: "style",
        type: "style",
        value: "plain-gone",
        cleared: false,
        source: "instance",
      },
      quote,
      LIBRARY
    );
    expect(choice?.options).toEqual([{ value: "", label: "Default" }]);
    expect(choice?.gone).toContain("no longer exists");
  });

  it("says a style that would push a class off the block shows the component's", () => {
    const full = Array.from({ length: 64 }, (_, at) => `shared-${String(at)}`);
    const crowded: ComponentDocument = {
      ...CHIP,
      nodes: [{ ...chipButton, classes: full }],
    };
    const choice = styleChoiceOf(
      {
        id: "style",
        type: "style",
        value: "chip-yellow",
        cleared: false,
        source: "instance",
      },
      crowded,
      LIBRARY
    );
    expect(choice?.shown).toBe("");
    expect(choice?.gone).toContain(
      "Yellow can’t be added: this block already wears as many styles as it can"
    );
  });
});

describe("a copy's Style row", () => {
  it("shows the component's style, and writes another as the copy's own value", () => {
    const editor = mountCopy(CHIP);
    const select = screen.getByRole("combobox", { name: "Style" });
    expect(select.textContent).toContain("Dark");
    fireEvent.click(select);
    fireEvent.click(screen.getByRole("option", { name: "Yellow" }));
    expect(editor.apply).toHaveBeenCalledTimes(1);
    const op = editor.apply.mock.calls[0]?.[0] as {
      patch: { props: { overrides: Record<string, unknown> } };
    };
    expect(op.patch.props.overrides).toEqual({ style: "chip-yellow" });
  });

  it("says a style that no longer exists shows the component's style", () => {
    mountCopy(CHIP, { overrides: { style: "chip-deleted" } });
    const select = screen.getByRole("combobox", { name: "Style" });
    expect(select.textContent).toContain("Dark");
    const note = document.getElementById(
      select.getAttribute("aria-describedby") ?? ""
    );
    // One line under the row, its detail in its tooltip and, for a screen
    // reader reading on, after it.
    expect(note?.className).toBe("nx-inspector__note");
    expect(note?.textContent).toBe(
      "Shows the component’s style, Dark. This style no longer exists for this block, so it shows the component’s style, Dark."
    );
    // In the room the row keeps for its notes, across the row's whole
    // width as a colour's notes sit, not wrapped beside the label.
    const room = note?.parentElement;
    expect(room?.className).toBe("nx-style-inspector__colour-notes");
    expect(room?.getAttribute("role")).toBe("status");
    expect(room?.parentElement?.className).toContain(
      "nx-inspector__field--exposed"
    );
  });

  it("keeps its notes' place, empty and taking no room, while there is nothing to say", () => {
    mountCopy(CHIP);
    const select = screen.getByRole("combobox", { name: "Style" });
    expect(select.getAttribute("aria-describedby")).toBeNull();
    const row = select.closest(".nx-inspector__field--exposed");
    const room = row?.querySelector(
      ":scope > .nx-style-inspector__colour-notes"
    );
    expect(room).not.toBeNull();
    expect(room?.hasAttribute("data-reserve")).toBe(false);
    expect(room?.childElementCount).toBe(0);
  });
});

describe("a copy of a component with no variants", () => {
  it("says there are none yet to someone who may edit the component", () => {
    mountCopy(CHIP, {}, { verbs: MAY_EDIT });
    expect(
      screen.getByText("No variants yet · Add one in the component")
    ).toBeDefined();
  });

  it("says nothing of variants to anyone else", () => {
    mountCopy(CHIP);
    expect(
      screen.queryByText("No variants yet · Add one in the component")
    ).toBeNull();
    mountCopy(
      CHIP,
      {},
      {
        verbs: shared({
          actions: [
            { id: "edit-component", label: "Edit component", enabled: false },
          ],
          run: vi.fn(),
        }),
      }
    );
    expect(
      screen.queryByText("No variants yet · Add one in the component")
    ).toBeNull();
  });
});

describe("inside the component", () => {
  function mountOwnView(document: ComponentDocument) {
    const seen: { editor?: EditorState } = {};
    function Host() {
      const editor = useEditorState({ initialDocument: document });
      seen.editor = editor;
      React.useEffect(() => {
        editor.select("b");
      }, []);
      return (
        <InspectorPanel
          editor={editor}
          classLibrary={LIBRARY}
          componentFields={{ reserved: { properties: [], slots: [] } }}
        />
      );
    }
    render(<Host />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
    return () => seen.editor!;
  }

  it("lets each page change the block's Style, from its block style tiles", () => {
    const editor = mountOwnView({ ...CHIP, exposed: [] });
    // With the block style cards, which the "Applied style" row opens.
    const toggle = within(blockStyleCards()).getByRole("button", {
      name: "Let each page change Style",
    });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect((editor().document as ComponentDocument).exposed).toEqual([
      expect.objectContaining({
        label: "Style",
        nodeId: "b",
        type: "style",
        propPath: "blockStyle",
      }),
    ]);
    expect(
      within(blockStyleCards())
        .getByRole("button", { name: "Let each page change Style" })
        .getAttribute("aria-pressed")
    ).toBe("true");
  });
});

describe("a variant's Style, in the component's own view", () => {
  function mountVariants(variants: ComponentDocument["variants"]) {
    const initialDocument: ComponentDocument = { ...CHIP, variants };
    function Host() {
      const editor = useEditorState({ initialDocument });
      return (
        <InspectorPanel
          editor={editor}
          classLibrary={LIBRARY}
          componentFields={{ reserved: { properties: [], slots: [] } }}
        />
      );
    }
    render(<Host />);
    fireEvent.click(
      screen.getByRole("button", { name: "Show the values of Active" })
    );
    return screen.getByRole("region", { name: "Variants" });
  }

  it("shows the style the variant sets, chosen from the block's styles", () => {
    const section = mountVariants({
      active: { label: "Active", overrides: { style: "chip-yellow" } },
    });
    expect(
      within(section).getByRole("combobox", { name: "Style" }).textContent
    ).toContain("Yellow");
    expect(section.textContent).not.toContain("no longer exists");
  });

  it("shows a cleared style as the block's own look, with no warning", () => {
    const section = mountVariants({
      active: { label: "Active", overrides: { style: { $unset: true } } },
    });
    expect(
      within(section).getByRole("combobox", { name: "Style" }).textContent
    ).toContain("Primary");
    expect(section.textContent).not.toContain("no longer exists");
  });
});

describe("a color is never a property", () => {
  it("is not offered to be made a property of the component", () => {
    registerBlocks(
      [
        {
          name: "acme/swatch",
          version: 1,
          description: "A swatch.",
          example: { props: {} },
          render: () => null,
          props: {
            name: { type: "text", role: "content" },
            tint: { type: "color", role: "content" },
          },
        },
      ] as never,
      { source: "swatch" }
    );
    const swatch: ComponentDocument = {
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "component",
      nodes: [{ id: "s", type: "acme/swatch", version: 1, props: {} }],
    };
    expect(settingCandidates(swatch).map(each => each.propPath)).toEqual([
      "name",
    ]);
    expect(exposeOffer({ type: "color" } as never)).toHaveProperty("reason");
  });
});
