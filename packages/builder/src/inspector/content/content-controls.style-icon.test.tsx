// @vitest-environment jsdom
/**
 * A Button wearing a style that carries an icon: its Content tab's Icon says
 * so, and offers "No icon", which removes the style's icon from this button
 * only. A Button whose styles carry none offers no such choice.
 */
import {
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type NamedClass,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { EditorState } from "../../store/editor-state";
import { InspectorPanel } from "../inspector-panel";

vi.mock("./lucide-icon-source", () => {
  const icon = {
    id: "lucide:arrow-right",
    name: "arrow-right",
    body: '<path d="M0 0h24"/>',
    viewBox: "0 0 24 24",
    stroked: true,
  };
  const source = {
    prefix: "lucide",
    label: "Lucide",
    search: () => Promise.resolve([icon]),
    resolve: (id: string) => Promise.resolve(id === icon.id ? icon : null),
  };
  return { loadLucideIcons: () => Promise.resolve(source) };
});

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  Element.prototype.scrollTo ??= () => {};
});

afterEach(() => {
  cleanup();
  clearBlocks();
});

const arrowStyle: NamedClass = {
  id: "look-arrow",
  slug: "button-arrow",
  label: "Primary with arrow",
  orderIndex: 1,
  blockType: "core/button",
  styles: {},
  icon: "lucide:arrow-right",
};
const plainStyle: NamedClass = {
  id: "look-plain",
  slug: "button-plain",
  label: "Plain",
  orderIndex: 2,
  blockType: "core/button",
  styles: {},
};

function mount(props: Record<string, unknown>, classes: string[]) {
  registerBlocks(coreBlocks as never, { source: "core" });
  const document = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "a",
        type: "core/button",
        version: 1,
        props: { label: "Shop", type: "button", iconPlace: "after", ...props },
        classes,
      } as BlockNode,
    ],
  } as BlockDocument;
  const apply = vi.fn(() => document);
  const editor = {
    document,
    selectedId: "a",
    selection: { ids: ["a"], primary: "a" },
    applyAll: vi.fn(() => document),
    select: vi.fn(),
    apply,
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    composed: () => undefined,
  } as unknown as EditorState;
  render(
    <InspectorPanel editor={editor} classLibrary={[arrowStyle, plainStyle]} />
  );
  return { apply };
}

/** The props the last write gave the block. */
function lastWrite(apply: ReturnType<typeof vi.fn>): unknown {
  const op = apply.mock.calls.at(-1)?.[0] as { props?: unknown } | undefined;
  return op;
}

describe("a Button wearing a style with an icon, in its Content tab", () => {
  it("offers No icon, off while the style's icon shows", async () => {
    mount({}, [arrowStyle.id]);
    const none = await screen.findByRole("switch", { name: "No icon" });
    expect(none.getAttribute("aria-checked")).toBe("false");
  });

  it("stores No icon on this button when it is turned on", async () => {
    const { apply } = mount({}, [arrowStyle.id]);
    fireEvent.click(await screen.findByRole("switch", { name: "No icon" }));
    expect(JSON.stringify(lastWrite(apply))).toContain('"icon":"none"');
  });

  it("shows No icon on, and no icon chosen, for a button set to it", async () => {
    mount({ icon: "none" }, [arrowStyle.id]);
    const none = await screen.findByRole("switch", { name: "No icon" });
    expect(none.getAttribute("aria-checked")).toBe("true");
    // "none" is no icon id: the field doesn't warn of an icon it can't find.
    expect(
      await screen.findByRole("button", { name: "Icon: Choose an icon" })
    ).toBeDefined();
  });

  it("gives the style's icon back when No icon is turned off", async () => {
    const { apply } = mount({ icon: "none" }, [arrowStyle.id]);
    fireEvent.click(await screen.findByRole("switch", { name: "No icon" }));
    expect(JSON.stringify(lastWrite(apply))).not.toContain('"none"');
  });

  it("offers no such choice where the button's styles carry no icon", async () => {
    mount({}, [plainStyle.id]);
    await screen.findByRole("button", { name: "Icon: Choose an icon" });
    expect(screen.queryByRole("switch", { name: "No icon" })).toBeNull();
  });
});
