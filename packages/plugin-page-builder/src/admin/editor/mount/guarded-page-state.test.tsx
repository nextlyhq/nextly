// @vitest-environment jsdom
/**
 * The page's state for a person whose role narrows what they may change: a
 * recovery point's restore and the guard share one record of what the
 * library placed. So a section restored from a recovery point vouches for a
 * child cut from it, as the same section placed from the library does, and
 * stops vouching once no block on the page names it.
 */
import {
  clearBlocks,
  getBlock,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type BuilderOp,
  type PageEditDefinitions,
  type PageEditKind,
} from "@nextlyhq/blocks-engine";
import { ROLE_RIGHT_WORDS, type EditorState } from "@nextlyhq/builder/shell";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { restore } = vi.hoisted(() => ({
  restore: { current: undefined as ((value: unknown) => boolean) | undefined },
}));

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  useDocumentRestore: (answer: (value: unknown) => boolean) => {
    restore.current = answer;
  },
}));

import { useRightsGuardedPage } from "./guarded-page-state";

const DEFINITIONS: PageEditDefinitions = { get: getBlock };

beforeEach(() => {
  registerBlocks(
    [
      {
        name: "acme/text",
        version: 1,
        description: "Some words.",
        example: { props: {} },
        props: { text: { type: "text", role: "content" } },
        supports: { spacing: true, layout: true },
        render: () => null,
      },
      {
        name: "acme/section",
        version: 1,
        description: "A section.",
        example: { props: {} },
        props: {},
        slots: { children: {} },
        render: () => null,
      },
    ] as never,
    { source: "guarded-page-state-test" }
  );
});

afterEach(() => {
  clearBlocks();
  restore.current = undefined;
});

const text = (id: string, extra: Partial<BlockNode> = {}): BlockNode =>
  ({
    id,
    type: "acme/text",
    version: 1,
    props: { text: "Hello" },
    ...extra,
  }) as BlockNode;

/** A child whose spacing is its own, which only the section vouches for. */
const CHILD = text("child", {
  styles: { default: { base: { gap: "inherit" } } },
} as Partial<BlockNode>);

const SECTION = {
  id: "sec",
  type: "acme/section",
  version: 1,
  props: {},
  origin: { from: "pattern", id: "p1", digest: "d1" },
  slots: { children: [CHILD] },
} as unknown as BlockNode;

const page = (nodes: BlockNode[]): BlockDocument =>
  ({ formatVersion: 1, kind: "page", nodes }) as BlockDocument;

const SAVED = page([text("a")]);

/** Words, images and placing blocks, without layout. */
const BUILDS: ReadonlySet<PageEditKind> = new Set(["content", "structure"]);

/**
 * The child cut from the section, then pasted later on the page as a new
 * block, two edits as a cut and a paste are: what the paste copies is no
 * longer on the page it is judged against.
 */
function cutAndPaste(state: { current: EditorState }): BlockDocument | null {
  act(() => {
    state.current.applyAll([
      { kind: "remove", id: "child" },
    ] as unknown as BuilderOp[]);
  });
  let pasted: BlockDocument | null = null;
  act(() => {
    pasted = state.current.applyAll([
      { kind: "insert", node: { ...CHILD, id: "child2" }, at: { index: 0 } },
    ] as unknown as BuilderOp[]);
  });
  return pasted;
}

function guarded() {
  const raise = vi.fn();
  const view = renderHook(() =>
    useRightsGuardedPage(
      { initialDocument: SAVED, stored: SAVED },
      ["page"],
      BUILDS,
      DEFINITIONS,
      raise
    )
  );
  return { ...view, raise };
}

describe("a section restored from a recovery point", () => {
  it("vouches for a child cut from it, as the same section placed from the library does", () => {
    const { result, raise } = guarded();
    let restored = false;
    act(() => {
      restored = restore.current?.(page([text("a"), SECTION])) ?? false;
    });
    expect(restored).toBe(true);
    expect(raise).not.toHaveBeenCalled();

    expect(cutAndPaste(result)).not.toBeNull();
    expect(raise).not.toHaveBeenCalled();
  });

  it("matches the section placed block by block", () => {
    const { result, raise } = guarded();
    act(() => {
      result.current.applyAll([
        { kind: "insert", node: SECTION, at: { index: 1 } },
      ] as unknown as BuilderOp[]);
    });
    expect(cutAndPaste(result)).not.toBeNull();
    expect(raise).not.toHaveBeenCalled();
  });

  it("stops vouching once the section is cut whole", () => {
    const { result, raise } = guarded();
    act(() => {
      restore.current?.(page([text("a"), SECTION]));
    });
    // Cut whole, then pasted later as a new block with no origin.
    act(() => {
      result.current.applyAll([
        { kind: "remove", id: "sec" },
      ] as unknown as BuilderOp[]);
    });
    expect(raise).not.toHaveBeenCalled();
    let pasted: BlockDocument | null = null;
    act(() => {
      pasted = result.current.applyAll([
        { kind: "insert", node: { ...CHILD, id: "child2" }, at: { index: 0 } },
      ] as unknown as BuilderOp[]);
    });
    expect(pasted).toBeNull();
    expect(raise).toHaveBeenCalledWith(ROLE_RIGHT_WORDS.layout);
  });
});
