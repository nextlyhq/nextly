// @vitest-environment jsdom

/**
 * The Icon block's Content tab, as an author meets it:
 *
 * - under the icon, the way to its size, which is in Style › Size;
 * - "Decorative", which hides the icon from screen readers, or, off, the
 *   name it is read out by;
 * - a linked icon offers no Decorative (a link is always named), and its
 *   Screen reader label is offered to say where it goes, a bound link too;
 * - a row not offered leaves nothing behind, not even its bind button;
 * - an icon stored before the choice existed shows the choice it reads as,
 *   once upgraded as the editor reads every page: decorative with an empty
 *   label, named with one.
 *
 * @module content-controls.icon-block.test
 */
import {
  clearBlocks,
  migrateDocument,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { icon } from "@nextlyhq/blocks-react/blocks";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { ContentServices } from "./content-controls";
import type { EditorState } from "../../store/editor-state";
import { InspectorPanel } from "../inspector-panel";

/* One icon, drawn as one line: the control's behaviour, not the set's. */
vi.mock("./lucide-icon-source", () => {
  const star = {
    id: "lucide:star",
    name: "star",
    body: '<path d="M0 0h24"/>',
    viewBox: "0 0 24 24",
    stroked: true,
  };
  const source = {
    prefix: "lucide",
    label: "Lucide",
    search: () => Promise.resolve([star]),
    resolve: (id: string) => Promise.resolve(id === star.id ? star : null),
  };
  return { loadLucideIcons: () => Promise.resolve(source) };
});

beforeAll(() => {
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

afterEach(() => {
  cleanup();
  clearBlocks();
});

/**
 * A page holding one Icon with `props` (stored at `version`, upgraded as the
 * editor upgrades every page it reads), and an editor recording its writes.
 */
function mount(
  props: Record<string, unknown>,
  {
    version = icon.version,
    bindings,
    services,
  }: {
    version?: number;
    bindings?: Record<string, unknown>;
    services?: ContentServices;
  } = {}
) {
  registerBlocks([icon] as never, { source: "icon-block-test" });
  const stored = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "i",
        type: icon.name,
        version,
        props,
        ...(bindings === undefined ? {} : { bindings }),
      } as BlockNode,
    ],
  } as BlockDocument;
  const { doc: document } = migrateDocument(stored, {
    get: name =>
      name === icon.name
        ? { version: icon.version, migrate: icon.migrate ?? {} }
        : undefined,
  });
  const editor = {
    document,
    selectedId: "i",
    selection: { ids: ["i"], primary: "i" },
    applyAll: vi.fn(() => document),
    select: vi.fn(),
    apply: vi.fn(() => document),
    askSetting: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState & {
    apply: ReturnType<typeof vi.fn>;
    askSetting: ReturnType<typeof vi.fn>;
  };
  render(
    <InspectorPanel
      editor={editor}
      {...(services === undefined ? {} : { contentServices: services })}
    />
  );
  return editor;
}

/** The props the editor was last asked to write. */
function written(editor: {
  apply: ReturnType<typeof vi.fn>;
}): Record<string, unknown> {
  const op = editor.apply.mock.calls.at(-1)?.[0] as {
    patch: { props: Record<string, unknown> };
  };
  return op.patch.props;
}

const decorativeSwitch = () =>
  screen.queryByRole("switch", { name: "Decorative" });
/** The words the Decorative switch is described by, as a screen reader hears them. */
const decorativeHint = (): string => {
  const id = decorativeSwitch()?.getAttribute("aria-describedby") ?? "";
  return document.getElementById(id)?.textContent ?? "";
};
const nameField = () =>
  screen.queryByRole("textbox", { name: "Screen reader label" });

describe("the Icon's Content tab", () => {
  it("leads to the icon's size, in Style › Size", () => {
    const editor = mount({ icon: "lucide:star", decorative: true });
    fireEvent.click(screen.getByRole("button", { name: "Style › Size" }));
    expect(editor.askSetting).toHaveBeenCalledWith("i", {
      tab: "style",
      id: "shortcut:size",
    });
  });

  it("marks an icon decorative, with no name to give, and named once turned off", () => {
    const editor = mount({ icon: "lucide:star", label: "", decorative: true });
    const decorative = decorativeSwitch();
    expect(decorative?.getAttribute("aria-checked")).toBe("true");
    expect(nameField()).toBeNull();
    fireEvent.click(decorative!);
    expect(written(editor).decorative).toBe(false);
  });

  it("describes Decorative as it is: how to name the icon while on, how it is read while off", () => {
    mount({ icon: "lucide:star", label: "", decorative: true });
    expect(decorativeHint()).toBe(
      "Hidden from screen readers. Turn off to name it for what it means."
    );
    cleanup();
    clearBlocks();
    mount({ icon: "lucide:star", label: "Rated", decorative: false });
    // Already off, so it never asks to be turned off.
    expect(decorativeHint()).toBe(
      "Screen readers read out the label below, or the icon's name until you give one."
    );
  });

  it("gives a named icon its name", () => {
    const editor = mount({
      icon: "lucide:star",
      label: "Rated",
      decorative: false,
    });
    expect(decorativeSwitch()?.getAttribute("aria-checked")).toBe("false");
    const name = nameField() as HTMLInputElement;
    expect(name.value).toBe("Rated");
    fireEvent.change(name, { target: { value: "Top rated" } });
    expect(written(editor).label).toBe("Top rated");
  });

  it("never offers a linked icon as decorative, and offers its name for where it goes", () => {
    mount({
      icon: "lucide:star",
      label: "",
      decorative: true,
      href: "https://example.com/reviews",
    });
    expect(decorativeSwitch()).toBeNull();
    expect(nameField()).not.toBeNull();
    expect(screen.getByText(/or where its link goes/)).toBeDefined();
  });

  it("treats a link a binding fills as a link", () => {
    mount(
      { icon: "lucide:star", label: "", decorative: true },
      { bindings: { href: { $bind: "url" } } }
    );
    expect(decorativeSwitch()).toBeNull();
    expect(nameField()).not.toBeNull();
  });

  it("leaves nothing of a row it does not offer, not even its bind button", () => {
    mount(
      { icon: "lucide:star", label: "", decorative: true },
      {
        services: {
          listBindingFields: async () => [],
        } as unknown as ContentServices,
      }
    );
    expect(nameField()).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Screen reader label/ })
    ).toBeNull();
  });

  it("offers the label of an icon stored before the choice whose label a binding fills", () => {
    mount(
      { icon: "lucide:star", label: "" },
      { version: 1, bindings: { label: { $bind: "title" } } }
    );
    // Drawn as its binding, not a box to type in.
    expect(screen.getByText("Screen reader label")).toBeDefined();
  });

  it("shows an icon stored before the choice as it reads: decorative with no label, named with one", () => {
    mount({ icon: "lucide:star", label: "" }, { version: 1 });
    expect(decorativeSwitch()?.getAttribute("aria-checked")).toBe("true");
    expect(nameField()).toBeNull();
    // Unset, the default decides: on, so it is described as on.
    expect(decorativeHint()).toBe(
      "Hidden from screen readers. Turn off to name it for what it means."
    );
    cleanup();
    clearBlocks();
    mount({ icon: "lucide:star", label: "Rated" }, { version: 1 });
    expect(decorativeSwitch()?.getAttribute("aria-checked")).toBe("false");
    expect((nameField() as HTMLInputElement).value).toBe("Rated");
  });
});
