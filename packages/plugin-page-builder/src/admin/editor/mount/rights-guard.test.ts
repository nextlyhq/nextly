// @vitest-environment jsdom
/**
 * The rights guard: each edit read by the server's own classifier, refused
 * where it makes a kind of change the person's role lacks the switch for,
 * saying why, and passed through to the state otherwise. A block placed from
 * the site's saved sections brings its design whole, as the server vouches.
 */
import {
  COMPONENT_INSTANCE_TYPE,
  type BlockDocument,
  type BlockNode,
  type BuilderOp,
  type PageEditDefinitions,
  type PageEditKind,
} from "@nextlyhq/blocks-engine";
import { ROLE_RIGHT_WORDS, type EditorState } from "@nextlyhq/builder/shell";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  refusalForEdit,
  rightsGuardedState,
  useActiveRightsGuard,
} from "./rights-guard";

/** A Text block whose `text` is on its Content tab. */
const DEFINITIONS: PageEditDefinitions = {
  get: type =>
    type === "core/text"
      ? { props: { text: { type: "text", group: "content" } } }
      : undefined,
} as PageEditDefinitions;

function text(id: string, extra: Partial<BlockNode> = {}): BlockNode {
  return {
    id,
    type: "core/text",
    version: 1,
    props: { text: "Hello" },
    ...extra,
  } as BlockNode;
}

const PAGE: BlockDocument = {
  formatVersion: 1,
  kind: "page",
  nodes: [text("a")],
} as BlockDocument;

/** Words and images, the role a client gets. */
const WORDS: ReadonlySet<PageEditKind> = new Set(["content"]);

const at = { index: 1 } as const;

describe("what the guard refuses", () => {
  it("lets a role that can change words change a block's words", () => {
    const op: BuilderOp = {
      kind: "update",
      id: "a",
      patch: { props: { text: "Bye" } },
    };
    expect(refusalForEdit(PAGE, [op], WORDS, DEFINITIONS)).toBeUndefined();
  });

  it("refuses adding a block without the structure switch, saying why", () => {
    const op = { kind: "insert", node: text("b"), at } as unknown as BuilderOp;
    expect(refusalForEdit(PAGE, [op], WORDS, DEFINITIONS)).toBe(
      ROLE_RIGHT_WORDS.structure
    );
  });

  it("refuses a spacing value of one's own without the layout switch, and lets a named one through", () => {
    const own: BuilderOp = {
      kind: "update",
      id: "a",
      patch: { styles: { default: { base: { gap: "inherit" } } } },
    };
    expect(refusalForEdit(PAGE, [own], WORDS, DEFINITIONS)).toBe(
      ROLE_RIGHT_WORDS.layout
    );
    const named: BuilderOp = {
      kind: "update",
      id: "a",
      patch: {
        styles: { default: { base: { gap: { $token: "space-4" } } } },
      },
    };
    expect(refusalForEdit(PAGE, [named], WORDS, DEFINITIONS)).toBeUndefined();
  });

  it("refuses a block's HTML id without the code switch", () => {
    const op: BuilderOp = {
      kind: "update",
      id: "a",
      patch: { cssId: "hero" },
    };
    expect(refusalForEdit(PAGE, [op], WORDS, DEFINITIONS)).toBe(
      ROLE_RIGHT_WORDS.code
    );
  });

  it("lets a section placed from the library bring its design, as the server vouches", () => {
    const placed = text("s", {
      origin: { from: "pattern", id: "p1", digest: "d1" },
      styles: { default: { base: { gap: "inherit" } } },
    } as Partial<BlockNode>);
    const op = { kind: "insert", node: placed, at } as unknown as BuilderOp;
    const builds: ReadonlySet<PageEditKind> = new Set(["content", "structure"]);
    expect(refusalForEdit(PAGE, [op], builds, DEFINITIONS)).toBeUndefined();
    // The same block typed in, from nowhere, brings layout of its own.
    const typed = {
      kind: "insert",
      node: text("t", {
        styles: { default: { base: { gap: "inherit" } } },
      } as Partial<BlockNode>),
      at,
    } as unknown as BuilderOp;
    expect(refusalForEdit(PAGE, [typed], builds, DEFINITIONS)).toBe(
      ROLE_RIGHT_WORDS.layout
    );
  });

  it("judges a block pasted into a section placed earlier on its own", () => {
    const section = text("sec", {
      origin: { from: "pattern", id: "p1", digest: "d1" },
      slots: { children: [] },
    } as Partial<BlockNode>);
    const withSection = {
      ...PAGE,
      nodes: [...PAGE.nodes, section],
    } as BlockDocument;
    // A block with spacing of its own, pasted from another page into the
    // section placed earlier: the section vouches for nothing it didn't bring.
    const pasted = text("pasted", {
      styles: { default: { base: { gap: "inherit" } } },
    } as Partial<BlockNode>);
    const op = {
      kind: "insert",
      node: pasted,
      at: { parentId: "sec", slot: "children", index: 0 },
    } as unknown as BuilderOp;
    const builds: ReadonlySet<PageEditKind> = new Set(["content", "structure"]);
    expect(refusalForEdit(withSection, [op], builds, DEFINITIONS)).toBe(
      ROLE_RIGHT_WORDS.layout
    );
  });

  it("keeps a placed section's design for a child cut from it and pasted elsewhere", () => {
    const child = text("child", {
      styles: { default: { base: { gap: "inherit" } } },
    } as Partial<BlockNode>);
    const section = text("sec", {
      origin: { from: "pattern", id: "p1", digest: "d1" },
      slots: { children: [child] },
    } as Partial<BlockNode>);
    const state = {
      document: PAGE,
      apply: vi.fn(() => PAGE),
      applyAll: vi.fn(() => PAGE),
    } as unknown as EditorState;
    const placements: BlockNode[] = [];
    const builds: ReadonlySet<PageEditKind> = new Set(["content", "structure"]);
    const raise = vi.fn();
    // The section placed from the library: allowed, and remembered as placed.
    rightsGuardedState(
      state,
      builds,
      DEFINITIONS,
      raise,
      undefined,
      placements
    ).apply({
      kind: "insert",
      node: section,
      at,
    } as unknown as BuilderOp);
    expect(raise).not.toHaveBeenCalled();
    expect(placements.map(node => node.id)).toEqual(["sec"]);
    // Later, its child cut away and pasted as a new block with no origin,
    // the section still on the page, which names the library document.
    const withSection: BlockDocument = {
      ...PAGE,
      nodes: [...PAGE.nodes, { ...section, slots: { children: [] } }],
    };
    const pasted = { ...child, id: "child2" } as BlockNode;
    const op = { kind: "insert", node: pasted, at } as unknown as BuilderOp;
    expect(
      refusalForEdit(
        withSection,
        [op],
        builds,
        DEFINITIONS,
        undefined,
        undefined,
        placements
      )
    ).toBeUndefined();
    // Without what the session placed, its spacing would be new.
    expect(refusalForEdit(withSection, [op], builds, DEFINITIONS)).toBe(
      ROLE_RIGHT_WORDS.layout
    );
  });

  it("vouches for nothing once no block on the page names the section it came from", () => {
    // The server finds a section's library document by an origin on the
    // page it is sent; a section cut whole and pasted back has lost its own.
    const section = text("sec", {
      origin: { from: "pattern", id: "p1", digest: "d1" },
      styles: { default: { base: { gap: "inherit" } } },
    } as Partial<BlockNode>);
    const placements: BlockNode[] = [section];
    const builds: ReadonlySet<PageEditKind> = new Set(["content", "structure"]);
    const { origin: _lost, ...copy } = section as BlockNode & {
      origin?: unknown;
    };
    const pasted = { ...copy, id: "sec2" } as BlockNode;
    const op = { kind: "insert", node: pasted, at } as unknown as BuilderOp;
    const judged = (page: BlockDocument) =>
      refusalForEdit(
        page,
        [op],
        builds,
        DEFINITIONS,
        undefined,
        undefined,
        placements
      );
    expect(judged(PAGE)).toBe(ROLE_RIGHT_WORDS.layout);
    // While a block placed from it is still on the page, it vouches.
    expect(
      judged({ ...PAGE, nodes: [...PAGE.nodes, section] })
    ).toBeUndefined();
  });

  it("keeps a detached component's design only while the saved page places that component", () => {
    // The server finds a component's library document by an instance of it
    // in the stored form.
    const left = text("left", {
      origin: { from: "component", id: "c1" },
      styles: { default: { base: { gap: "inherit" } } },
    } as Partial<BlockNode>);
    const builds: ReadonlySet<PageEditKind> = new Set(["content", "structure"]);
    const { origin: _lost, ...copy } = left as BlockNode & { origin?: unknown };
    const op = {
      kind: "insert",
      node: { ...copy, id: "left2" },
      at,
    } as unknown as BuilderOp;
    const saved = (componentId: string): BlockDocument => ({
      ...PAGE,
      nodes: [
        {
          id: "inst",
          type: COMPONENT_INSTANCE_TYPE,
          props: { componentId },
        } as unknown as BlockNode,
      ],
    });
    const judged = (stored: BlockDocument) =>
      refusalForEdit(PAGE, [op], builds, DEFINITIONS, undefined, stored, [
        left,
      ]);
    expect(judged(saved("c1"))).toBeUndefined();
    expect(judged(saved("c2"))).toBe(ROLE_RIGHT_WORDS.layout);
  });

  it("lets a detached component leave its design only where the saved page places it, as the server vouches", () => {
    const left = text("d", {
      origin: { from: "component", id: "c1" },
      styles: { default: { base: { gap: "inherit" } } },
    } as Partial<BlockNode>);
    const op = { kind: "insert", node: left, at } as unknown as BuilderOp;
    const builds: ReadonlySet<PageEditKind> = new Set(["content", "structure"]);
    const placing: BlockDocument = {
      ...PAGE,
      nodes: [
        {
          id: "inst",
          type: COMPONENT_INSTANCE_TYPE,
          props: { componentId: "c1" },
        } as unknown as BlockNode,
      ],
    };
    // The saved page places c1: the server reads its library document.
    expect(
      refusalForEdit(PAGE, [op], builds, DEFINITIONS, undefined, placing)
    ).toBeUndefined();
    // Placed and detached before the first save, no saved page places it, so
    // the server has nothing to vouch for its design with and refuses the
    // save: the editor refuses the edit now rather than leave one it can't save.
    expect(refusalForEdit(PAGE, [op], builds, DEFINITIONS)).toBe(
      ROLE_RIGHT_WORDS.layout
    );
  });

  it("lets a block cut from the saved page be pasted back, as the server vouches", () => {
    const styled = text("k", {
      styles: { default: { base: { gap: "inherit" } } },
    } as Partial<BlockNode>);
    const saved = { ...PAGE, nodes: [...PAGE.nodes, styled] } as BlockDocument;
    // Cut: the page no longer holds it; pasted back under a new id.
    const pasted = { ...styled, id: "k2" } as BlockNode;
    const op = { kind: "insert", node: pasted, at } as unknown as BuilderOp;
    const builds: ReadonlySet<PageEditKind> = new Set(["content", "structure"]);
    expect(
      refusalForEdit(PAGE, [op], builds, DEFINITIONS, undefined, saved)
    ).toBeUndefined();
    // Without the saved page to vouch for it, its spacing is new.
    expect(refusalForEdit(PAGE, [op], builds, DEFINITIONS)).toBe(
      ROLE_RIGHT_WORDS.layout
    );
  });

  it("refuses nothing for a role that holds every switch", () => {
    const op = { kind: "insert", node: text("b"), at } as unknown as BuilderOp;
    expect(refusalForEdit(PAGE, [op], undefined, DEFINITIONS)).toBeUndefined();
  });
});

describe("the guarded state", () => {
  function stateOf(): EditorState {
    return {
      document: PAGE,
      apply: vi.fn(() => PAGE),
      applyAll: vi.fn(() => PAGE),
    } as unknown as EditorState;
  }

  it("refuses a refused edit without applying it, and raises the reason", () => {
    const state = stateOf();
    const raise = vi.fn();
    const guarded = rightsGuardedState(state, WORDS, DEFINITIONS, raise);
    const op = { kind: "insert", node: text("b"), at } as unknown as BuilderOp;

    expect(guarded.apply(op)).toBeNull();
    expect(guarded.applyAll([op])).toBeNull();
    expect(state.apply).not.toHaveBeenCalled();
    expect(state.applyAll).not.toHaveBeenCalled();
    expect(raise).toHaveBeenCalledWith(ROLE_RIGHT_WORDS.structure);
  });

  it("hands an allowed edit to the state as it is", () => {
    const state = stateOf();
    const guarded = rightsGuardedState(state, WORDS, DEFINITIONS, vi.fn());
    const op: BuilderOp = {
      kind: "update",
      id: "a",
      patch: { props: { text: "Bye" } },
    };

    expect(guarded.apply(op)).toBe(PAGE);
    expect(state.apply).toHaveBeenCalledWith(op);
  });

  it("judges a block's first choice, made beside applyAll, the same way", () => {
    const choose = vi.fn(() => true);
    const state = {
      ...stateOf(),
      firstAdd: { nodeId: "a", chooser: "columns", choose, skip: vi.fn() },
    } as unknown as EditorState;
    const raise = vi.fn();
    const guarded = rightsGuardedState(state, WORDS, DEFINITIONS, raise);
    // A layout of the columns' own: layout, which the role can't change.
    const own: BuilderOp = {
      kind: "update",
      id: "a",
      patch: { styles: { default: { base: { gap: "inherit" } } } },
    };

    expect(guarded.firstAdd?.choose([own])).toBe(false);
    expect(choose).not.toHaveBeenCalled();
    expect(raise).toHaveBeenCalledWith(ROLE_RIGHT_WORDS.layout);
    const words: BuilderOp = {
      kind: "update",
      id: "a",
      patch: { props: { text: "Bye" } },
    };
    expect(guarded.firstAdd?.choose([words])).toBe(true);
    expect(choose).toHaveBeenCalledWith([words]);
  });

  it("is the state itself for a role that holds every switch", () => {
    const state = stateOf();
    expect(rightsGuardedState(state, undefined, DEFINITIONS, vi.fn())).toBe(
      state
    );
  });
});

describe("a header or footer edited in place", () => {
  it("lets a block cut from the region's saved form be pasted back", () => {
    const styled = text("k", {
      styles: { default: { base: { gap: "inherit" } } },
    } as Partial<BlockNode>);
    const saved = { ...PAGE, kind: "component", nodes: [styled] };
    const cut = { ...saved, nodes: [] } as unknown as BlockDocument;
    const apply = vi.fn(() => cut);
    const active = {
      document: cut,
      apply,
      applyAll: vi.fn(() => cut),
    } as unknown as EditorState;
    const page = { document: PAGE } as unknown as EditorState;
    const raise = vi.fn();
    const builds: ReadonlySet<PageEditKind> = new Set(["content", "structure"]);
    const { result } = renderHook(() =>
      useActiveRightsGuard(
        {
          active,
          target: {
            kind: "region",
            area: "header",
            document: saved as unknown as BlockDocument,
          } as never,
        },
        page,
        builds,
        DEFINITIONS,
        raise
      )
    );
    const pasted = { ...styled, id: "k2" } as BlockNode;
    const op = { kind: "insert", node: pasted, at } as unknown as BuilderOp;

    result.current.apply(op);
    expect(raise).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledWith(op);
  });
});
