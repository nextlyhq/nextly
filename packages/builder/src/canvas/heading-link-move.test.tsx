// @vitest-environment jsdom

/**
 * A heading given a link of its own inside a linked Card is refused, and the
 * refusal offers one button, "Use this heading's link for the card", which
 * moves the heading's link to the card and clears it from the heading as one
 * edit, so one Undo puts both back.
 *
 * On the real editor (`useEditorState`) and core blocks, so the refusal is
 * the op store's own and the move goes through the same apply as any edit.
 */
import {
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  findNode,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type LocatedPlacementBreak,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { act, cleanup, render } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useEditorState, type EditorState } from "../store/editor-state";
import type { RefusedEdit } from "../store/refused-edit";

import { headingLinkMove } from "./composition-refusal";

beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));
afterEach(() => {
  cleanup();
  clearBlocks();
});

const node = (
  id: string,
  type: string,
  props: Record<string, unknown>,
  children: BlockNode[] = []
): BlockNode => ({
  id,
  type,
  version: 1,
  props,
  ...(children.length === 0 ? {} : { slots: { children } }),
});

const PAGE: BlockDocument = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [
    node("card", "core/card", { as: "article", link: "/pricing" }, [
      node("title", "core/heading", { text: "Pricing plans", level: "h3" }),
      node("cta", "core/button", { label: "Start", href: "/signup" }),
    ]),
  ],
};

const labelOf = (type: string) =>
  coreBlocks.find(block => block.name === type)?.editor?.label ?? type;

let editor: EditorState | null = null;
let refused: { refusal: LocatedPlacementBreak; edit?: RefusedEdit }[] = [];

function Host(): null {
  editor = useEditorState({
    initialDocument: PAGE,
    onPlacementRefused: (refusal, edit) => {
      refused.push({ refusal, ...(edit === undefined ? {} : { edit }) });
    },
  });
  return null;
}

const props = (id: string) => findNode(editor?.document.nodes ?? [], id)?.props;

/** Give the heading a link, as its Link field writes one. */
function linkTheHeading(link: Record<string, unknown>): void {
  const heading = findNode(editor!.document.nodes, "title")!;
  act(() => {
    editor!.apply({
      kind: "update",
      id: "title",
      patch: { props: { ...heading.props, ...link } },
    });
  });
}

describe("a link set on a Heading inside a linked Card", () => {
  beforeEach(() => {
    refused = [];
    render(<Host />);
  });

  it("is refused in the decided words, with the edit it refused", () => {
    linkTheHeading({ href: "/plans" });
    expect(props("title")).not.toHaveProperty("href");
    expect(refused).toHaveLength(1);
    expect(refused[0]?.refusal.verdict).toMatchObject({
      reason: "content-model",
      kind: "linked-heading",
      refusedBy: { type: "core/card", id: "card" },
    });
    expect(refused[0]?.edit?.ops).toHaveLength(1);
  });

  it("offers to use the heading's link for the card, as one edit one Undo reverses", async () => {
    linkTheHeading({
      entryCollection: "pages",
      entryId: "p-9",
      target: "_blank",
    });
    const [{ refusal, edit }] = refused as [
      { refusal: LocatedPlacementBreak; edit: RefusedEdit },
    ];
    const move = headingLinkMove(refusal, edit, labelOf);
    expect(move?.label).toBe("Use this heading's link for the card");

    act(() => {
      edit.applyInstead(move!.ops);
    });
    // The card links where the heading would have, and the heading has none.
    expect(props("card")).toEqual({
      as: "article",
      entryCollection: "pages",
      entryId: "p-9",
      target: "_blank",
    });
    expect(props("title")).toEqual({ text: "Pricing plans", level: "h3" });
    // Nothing else moved: the Button keeps its own link.
    expect(props("cta")).toEqual({ label: "Start", href: "/signup" });

    await act(async () => {
      await editor!.undo();
    });
    expect(props("card")).toEqual({ as: "article", link: "/pricing" });
    expect(props("title")).toEqual({ text: "Pricing plans", level: "h3" });
  });

  it("moves a typed address to the card's own address setting", () => {
    linkTheHeading({ href: "/plans" });
    const [{ refusal, edit }] = refused as [
      { refusal: LocatedPlacementBreak; edit: RefusedEdit },
    ];
    act(() => {
      edit.applyInstead(headingLinkMove(refusal, edit, labelOf)!.ops);
    });
    expect(props("card")).toEqual({ as: "article", link: "/plans" });
    expect(props("title")).toEqual({ text: "Pricing plans", level: "h3" });
  });

  it("moves nothing once the page has changed since the refusal, which would put the change back", () => {
    linkTheHeading({ href: "/plans" });
    const [{ refusal, edit }] = refused as [
      { refusal: LocatedPlacementBreak; edit: RefusedEdit },
    ];
    const move = headingLinkMove(refusal, edit, labelOf);
    act(() => {
      editor!.apply({
        kind: "update",
        id: "title",
        patch: { props: { text: "Our plans", level: "h3" } },
      });
    });
    let outcome: BlockDocument | null = null;
    act(() => {
      outcome = edit.applyInstead(move!.ops);
    });
    expect(outcome).toBeNull();
    expect(props("title")).toEqual({ text: "Our plans", level: "h3" });
    expect(props("card")).toEqual({ as: "article", link: "/pricing" });
  });

  it("offers nothing where a field fills the card's link", () => {
    linkTheHeading({ href: "/plans" });
    const [{ refusal, edit }] = refused as [
      { refusal: LocatedPlacementBreak; edit: RefusedEdit },
    ];
    const result = {
      ...edit.result,
      nodes: edit.result.nodes.map(each =>
        each.id === "card"
          ? { ...each, bindings: { link: { $bind: "url" } } }
          : each
      ),
    };
    expect(headingLinkMove(refusal, { ...edit, result }, labelOf)).toBe(
      undefined
    );
  });

  it("offers nothing for a refusal that is not a linked heading's", () => {
    linkTheHeading({ href: "/plans" });
    const [{ refusal, edit }] = refused as [
      { refusal: LocatedPlacementBreak; edit: RefusedEdit },
    ];
    expect(
      headingLinkMove(
        {
          ...refusal,
          verdict: {
            allowed: false,
            reason: "holds-no-blocks",
            blockType: "core/button",
            parentType: "core/heading",
            slot: "children",
          },
        },
        edit,
        labelOf
      )
    ).toBeUndefined();
  });
});
