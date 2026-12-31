// @vitest-environment jsdom

/**
 * The canvas's first-add chooser for a Collection list: asked right after
 * the list is added and whenever a list with no source is selected, and put
 * away by Skip until the list is selected again.
 */
import type { BlockDocument } from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { EditorState } from "../store/editor-state";
import type { FirstAdd } from "./first-add";
import { CANVAS_ROOT_CLASS } from "../shell-state";

import { shownRectOf } from "./block-shown-rect";
import { FirstAddChoosers } from "./first-add-choosers";

// The real measure, unless a test answers it itself.
vi.mock("./block-shown-rect", async importOriginal => {
  const actual = await importOriginal<typeof import("./block-shown-rect")>();
  return { ...actual, shownRectOf: vi.fn(actual.shownRectOf) };
});

afterEach(() => {
  cleanup();
});

function documentWith(props: Record<string, unknown>): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [{ id: "list", type: "core/collection-loop", version: 1, props }],
  };
}

function editorOf(document: BlockDocument, firstAdd?: FirstAdd): EditorState {
  return {
    document,
    selectedId: "list",
    selection: { ids: ["list"], primary: "list" },
    select: vi.fn(),
    apply: vi.fn(() => document),
    applyAll: vi.fn(() => document),
    composed: () => undefined,
    ...(firstAdd === undefined ? {} : { firstAdd }),
  } as unknown as EditorState;
}

function Host({ editor }: { editor: EditorState }): React.JSX.Element {
  return (
    <div className={CANVAS_ROOT_CLASS}>
      <div data-nx-node="list" />
      <FirstAddChoosers
        editor={editor}
        services={{ listLoopCollections: () => Promise.resolve([]) }}
      />
    </div>
  );
}

// The plate is hidden until the canvas lays it out, which jsdom never does,
// so the question and its buttons are found by their words.
const question = () => screen.queryByText("Show entries from");

describe("a list with no source", () => {
  it("asks which entries it shows whenever it is selected, and Skip puts that away", async () => {
    render(<Host editor={editorOf(documentWith({}))} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(question()).not.toBeNull();
    fireEvent.click(screen.getByText("Skip"));
    expect(question()).toBeNull();
  });

  it("asks nothing once it has a source", () => {
    render(<Host editor={editorOf(documentWith({ collection: "posts" }))} />);
    expect(question()).toBeNull();
  });

  it("does not ask again straight after the just-added list's question is skipped", async () => {
    const document = documentWith({});
    const skip = vi.fn();
    const firstAdd: FirstAdd = {
      nodeId: "list",
      chooser: "collection-source",
      choose: vi.fn(() => true),
      skip,
    };
    const { rerender } = render(<Host editor={editorOf(document, firstAdd)} />);
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByText("Skip"));
    expect(skip).toHaveBeenCalledTimes(1);
    // The editor ends its step; the list is still selected with no source.
    rerender(<Host editor={editorOf(document)} />);
    expect(question()).toBeNull();
  });
});

describe("one picker per list", () => {
  it("starts a newly selected list on its own first step", async () => {
    const two: BlockDocument = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        { id: "a", type: "core/collection-loop", version: 1, props: {} },
        { id: "b", type: "core/collection-loop", version: 1, props: {} },
      ],
    };
    const services = {
      listLoopCollections: () =>
        Promise.resolve([{ slug: "posts", label: "Posts", fields: [] }]),
    };
    const selecting = (id: string) =>
      ({
        ...editorOf(two),
        selectedId: id,
        selection: { ids: [id], primary: id },
      }) as EditorState;
    const host = (editor: EditorState) => (
      <div className={CANVAS_ROOT_CLASS}>
        <div data-nx-node="a" />
        <div data-nx-node="b" />
        <FirstAddChoosers editor={editor} services={services} />
      </div>
    );
    const { rerender } = render(host(selecting("a")));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.click(screen.getByText("Posts"));
    expect(
      screen.queryByText("Posts · choose a starting layout")
    ).not.toBeNull();
    rerender(host(selecting("b")));
    await act(async () => {
      await Promise.resolve();
    });
    // List B asks its own first question, not A's layout step.
    expect(screen.queryByText("Posts · choose a starting layout")).toBeNull();
    expect(question()).not.toBeNull();
  });
});

/** The real measure, put back after a test answers it itself. */
async function realMeasure(): Promise<void> {
  const actual =
    await vi.importActual<typeof import("./block-shown-rect")>(
      "./block-shown-rect"
    );
  vi.mocked(shownRectOf).mockImplementation(actual.shownRectOf);
}

/** The list's block on the canvas, at `width`, `height` tall. */
function measuredAt(
  layer: HTMLElement,
  width: number,
  height: number
): ReturnType<typeof shownRectOf> {
  const element = layer.ownerDocument.querySelector('[data-nx-node="list"]');
  return element === null
    ? null
    : { rect: { x: 0, y: 0, width, height }, element, scale: 1 };
}

describe("a block whose place never settles", () => {
  afterEach(realMeasure);

  // A page whose layout answers each measure with a different place (a
  // scrollbar coming and going, a fraction of a pixel rounded another way
  // each time) must not make the chooser measure again and again in one go:
  // React stops that with "Maximum update depth exceeded", the admin's error
  // boundary takes the editor down, and the author sees the page start over.
  it("measures once for the step, however the place moves", async () => {
    const reads = vi.mocked(shownRectOf);
    reads.mockClear();
    // A pixel more on every read: never the same place twice.
    reads.mockImplementation(layer =>
      measuredAt(layer, 600, 120 + reads.mock.calls.length)
    );
    expect(() =>
      render(<Host editor={editorOf(documentWith({}))} />)
    ).not.toThrow();
    await act(async () => {
      await Promise.resolve();
    });
    expect(question()).not.toBeNull();
    // One measure: where the block is, and where it is once room is made
    // for the chooser. None for the place that measure set.
    expect(reads.mock.calls.length).toBe(2);
  });

  // The chooser wraps to its width, so the room it needs is read with its
  // plate already at the block's width: read at any other width, the block
  // would keep a room the chooser does not fill, since nothing measures
  // again on the place alone.
  it("makes room for the chooser as tall as it is at the block's width", async () => {
    vi.mocked(shownRectOf).mockImplementation(layer =>
      measuredAt(layer, 600, 80)
    );
    const heights = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockImplementation(function (this: HTMLElement) {
        if (!this.classList.contains("nx-first-add__room")) return 0;
        // Narrower than the block, the chooser wraps to three times as tall.
        return this.parentElement?.style.width === "600px" ? 120 : 360;
      });
    try {
      render(<Host editor={editorOf(documentWith({}))} />);
      await act(async () => {
        await Promise.resolve();
      });
      const block = document.querySelector<HTMLElement>(
        '[data-nx-node="list"]'
      );
      expect(block?.style.getPropertyValue("min-block-size")).toBe("120px");
    } finally {
      heights.mockRestore();
    }
  });
});
