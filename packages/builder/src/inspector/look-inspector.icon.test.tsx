// @vitest-environment jsdom
/**
 * A button style's own icon, in its editor's Style › Icon: the Button's own
 * Icon and Place settings, above Size and Gap, writing the style through the
 * host's whole-list class write. A block type with no icon of its own offers
 * none of it.
 */
import {
  clearBlocks,
  registerBlocks,
  type BlockDocument,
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
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { EditorState } from "../store/editor-state";
import type { ClassListEdit } from "../styles/block-style-actions";

import { InspectorPanel } from "./inspector-panel";

/* Two icons, drawn as one line each: the control's behaviour, not the set's. */
vi.mock("./content/lucide-icon-source", () => {
  const icon = (name: string) => ({
    id: `lucide:${name}`,
    name,
    body: '<path d="M0 0h24"/>',
    viewBox: "0 0 24 24",
    stroked: true,
  });
  const icons = [icon("arrow-right"), icon("map-pin")];
  const source = {
    prefix: "lucide",
    label: "Lucide",
    search: (query: string) =>
      Promise.resolve(icons.filter(each => each.name.includes(query))),
    resolve: (id: string) =>
      Promise.resolve(icons.find(each => each.id === id) ?? null),
  };
  return { loadLucideIcons: () => Promise.resolve(source) };
});

beforeAll(() => {
  registerBlocks(coreBlocks, { source: "look-inspector-icon-test" });
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  // The picker's grid renders only the rows in view, sized from a
  // ResizeObserver and the scroll box's client size (what
  // @tanstack/virtual-core 3.20 reads), neither of which jsdom provides, so
  // the observer reports once on observe, as a real one does.
  globalThis.ResizeObserver = class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      this.callback(
        [
          {
            target,
            contentRect: target.getBoundingClientRect(),
          } as ResizeObserverEntry,
        ],
        this as unknown as ResizeObserver
      );
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  for (const [key, size] of [
    ["clientHeight", 320],
    ["clientWidth", 360],
  ] as const) {
    Object.defineProperty(HTMLElement.prototype, key, {
      configurable: true,
      get: () => size,
    });
  }
  Element.prototype.scrollTo ??= () => {};
});
afterAll(clearBlocks);
afterEach(cleanup);

const plain: NamedClass = {
  id: "look-plain",
  slug: "button-plain",
  label: "Plain",
  orderIndex: 1,
  blockType: "core/button",
  styles: {},
};
const withArrow: NamedClass = {
  id: "look-arrow",
  slug: "button-arrow",
  label: "Primary with arrow",
  orderIndex: 2,
  blockType: "core/button",
  styles: {},
  icon: "lucide:arrow-right",
};
const boxStyle: NamedClass = {
  id: "look-box",
  slug: "box-soft",
  label: "Soft",
  orderIndex: 3,
  blockType: "core/box",
  styles: {},
};
const library = [plain, withArrow, boxStyle];

const page = {
  formatVersion: 1,
  kind: "page",
  nodes: [],
} as unknown as BlockDocument;

function mount(
  look: NamedClass,
  { mayChange = true }: { mayChange?: boolean } = {}
) {
  const editor = {
    document: page,
    selectedId: null,
    selection: { ids: [], primary: null },
    applyAll: vi.fn(() => page),
    select: vi.fn(),
    apply: vi.fn(() => page),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState;
  const editClasses = vi.fn(
    async (_compose: ClassListEdit) => undefined as string | undefined
  );
  render(
    <InspectorPanel
      editor={editor}
      classLibrary={library}
      sharedStyles={{
        mayChange,
        writeStyles: async () => undefined,
        editClasses,
      }}
      lookEditing={{
        look: { id: look.id, blockType: look.blockType as string },
        onExit: () => {},
      }}
    />
  );
  return { editClasses };
}

/** Open Style › Icon unless it already is. */
function openIconSection(): HTMLElement {
  const toggle = screen.getByRole("button", { name: /^Icon/ });
  if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
  // The section's body, which the trigger controls.
  const body = document.getElementById(
    toggle.getAttribute("aria-controls") ?? ""
  );
  if (body === null) throw new Error("no Icon section");
  return body;
}

describe("a button style's Icon, in its editor", () => {
  it("offers Icon in Style › Icon, with Size and Gap, before the style has one", async () => {
    mount(plain);
    const section = openIconSection();
    expect(
      await within(section).findByRole("button", {
        name: "Icon: Choose an icon",
      })
    ).toBeDefined();
    // Place waits for an icon: it is stored only with one.
    expect(screen.queryByRole("combobox", { name: "Place" })).toBeNull();
    expect(within(section).getByText("Size")).toBeDefined();
    expect(within(section).getByText("Gap")).toBeDefined();
  });

  it("writes the icon chosen to the style, and only the style", async () => {
    const { editClasses } = mount(plain);
    openIconSection();
    fireEvent.click(
      await screen.findByRole("button", { name: "Icon: Choose an icon" })
    );
    fireEvent.click(await screen.findByRole("option", { name: "Arrow right" }));
    expect(editClasses).toHaveBeenCalledTimes(1);
    const compose = editClasses.mock.calls[0]?.[0] as ClassListEdit;
    const result = compose(library);
    if (!("classes" in result)) throw new Error(result.reason);
    expect(result.classes).toEqual([
      { ...plain, icon: "lucide:arrow-right" },
      withArrow,
      boxStyle,
    ]);
  });

  it("shows the style's icon, and its Place, after the text by default", async () => {
    mount(withArrow);
    openIconSection();
    expect(
      await screen.findByRole("button", { name: "Icon: Arrow right" })
    ).toBeDefined();
    const place = screen.getByRole("combobox", { name: "Place" });
    expect(place.textContent).toContain("After the text");
  });

  it("removes the icon and its place when the icon is cleared", async () => {
    const { editClasses } = mount(withArrow);
    openIconSection();
    fireEvent.click(await screen.findByRole("button", { name: "Clear icon" }));
    const compose = editClasses.mock.calls[0]?.[0] as ClassListEdit;
    const result = compose([
      plain,
      { ...withArrow, iconPlace: "before" },
      boxStyle,
    ]);
    if (!("classes" in result)) throw new Error(result.reason);
    const { icon: _icon, ...bare } = withArrow;
    expect(result.classes).toEqual([plain, bare, boxStyle]);
  });

  it("lays a place on the icon the queue holds, never the one last read", async () => {
    const { editClasses } = mount(withArrow);
    const section = openIconSection();
    fireEvent.click(within(section).getByRole("combobox", { name: "Place" }));
    fireEvent.click(
      await screen.findByRole("option", { name: "Before the text" })
    );
    expect(editClasses).toHaveBeenCalledTimes(1);
    const compose = editClasses.mock.calls[0]?.[0] as ClassListEdit;
    // A new icon chosen just before is still on its way: the queue holds it,
    // the read the editor drew from does not.
    const result = compose([
      plain,
      { ...withArrow, icon: "lucide:map-pin" },
      boxStyle,
    ]);
    if (!("classes" in result)) throw new Error(result.reason);
    expect(result.classes[1]).toEqual({
      ...withArrow,
      icon: "lucide:map-pin",
      iconPlace: "before",
    });
  });

  it("keeps the place the queue holds when a new icon is chosen", async () => {
    const { editClasses } = mount(withArrow);
    const section = openIconSection();
    fireEvent.click(
      await within(section).findByRole("button", { name: "Icon: Arrow right" })
    );
    fireEvent.click(await screen.findByRole("option", { name: "Map pin" }));
    const compose = editClasses.mock.calls[0]?.[0] as ClassListEdit;
    const result = compose([
      plain,
      { ...withArrow, iconPlace: "before" },
      boxStyle,
    ]);
    if (!("classes" in result)) throw new Error(result.reason);
    expect(result.classes[1]).toEqual({
      ...withArrow,
      icon: "lucide:map-pin",
      iconPlace: "before",
    });
  });

  it("says why, and writes nothing, when the style is gone meanwhile", async () => {
    const { editClasses } = mount(withArrow);
    openIconSection();
    fireEvent.click(await screen.findByRole("button", { name: "Clear icon" }));
    const compose = editClasses.mock.calls[0]?.[0] as ClassListEdit;
    expect(compose([plain])).toEqual({
      reason: expect.stringMatching(/no longer in the site's styles/),
    });
  });

  it("can't be changed by an author who may not change the design", async () => {
    mount(withArrow, { mayChange: false });
    openIconSection();
    const icon = await screen.findByRole("button", {
      name: "Icon: Arrow right",
    });
    expect((icon as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Clear icon" })).toBeNull();
  });

  it("offers no icon in the style of a block type without one", () => {
    mount(boxStyle);
    expect(screen.queryByRole("button", { name: /^Icon/ })).toBeNull();
    expect(document.querySelector("[data-style-icon-fields]")).toBeNull();
  });
});
