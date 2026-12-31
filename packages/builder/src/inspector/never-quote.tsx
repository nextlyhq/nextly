"use client";

/**
 * "Leave this text out of Google's search snippets" in the Advanced tab: one
 * switch that marks a container so its root element carries `data-nosnippet`,
 * which keeps its text out of search snippets, Google's AI Overviews and AI
 * Mode among them, while visitors still see it and the page stays in search.
 * A Page Builder setting about the block's own HTML, so it works with or
 * without an SEO plugin.
 *
 * Offered on every container: a block that holds other blocks and renders a
 * root element of the tag its author picks. Google reads the mark on `span`,
 * `div` and `section` elements only
 * (https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag),
 * so a container whose tag is another one says so rather than being wrapped
 * in an element the page did not ask for.
 *
 * @module never-quote
 */

import { findNode, type BlockNode } from "@nextlyhq/blocks-engine";
import { containerRootTag } from "@nextlyhq/blocks-react";
import { Switch } from "@nextlyhq/ui";
import * as React from "react";

import { SEARCH_SNIPPET_WORDS } from "../glossary/words";
import type { BuilderOp } from "../op-vocabulary";
import { HELD_KINDS } from "../rights/held-kinds";
import type { EditorState } from "../store/editor-state";

import { BUILT_IN_WRITES } from "./code-hints";
import { CssHint } from "./css-hint";
import { FieldRow } from "./field-row";
import { HeldForRole } from "./held-for-role";

/**
 * The containers the mark is offered on. Each draws its root as the tag its
 * author picks, a linked one too, whose link is drawn inside it.
 */
const MARKABLE: ReadonlySet<string> = new Set([
  "core/section",
  "core/box",
  "core/card",
  "core/columns",
  "core/column",
  "core/accordion",
  "core/gallery",
  // The two containers that draw what a query or an entry holds: a
  // Collection list on the tag its author picks, an Entry content on a div.
  "core/collection-loop",
  "core/entry-content",
]);

/** The tags Google reads `data-nosnippet` on that a container may render. */
const READ_ON: ReadonlySet<string> = new Set(["section", "div"]);

/** Whether the mark is offered on `node`: a container. */
export function offersNeverQuote(node: Pick<BlockNode, "type">): boolean {
  return MARKABLE.has(node.type);
}

/** Whether Google reads the mark on the element `node` renders as its root. */
function readByGoogle(node: BlockNode): boolean {
  return READ_ON.has(containerRootTag(node.props));
}

/**
 * The op that marks the node or clears its mark: stored only while on, so a
 * block never marked keeps the document it had.
 */
function neverQuoteOp(nodeId: string, on: boolean): BuilderOp {
  return on
    ? { kind: "update", id: nodeId, patch: { nosnippet: true } }
    : { kind: "update", id: nodeId, patch: {}, unset: ["nosnippet"] };
}

export interface NeverQuoteProps {
  readonly editor: EditorState;
  readonly nodeId: string;
  /**
   * Why a lock holds the block's design, or `undefined` while nothing does:
   * what its root element carries is part of it, as its id and attributes are.
   */
  readonly heldBy?: string | undefined;
  /** The id of the element saying why, which a held switch points to. */
  readonly reasonId?: string;
}

export function NeverQuote({
  editor,
  nodeId,
  heldBy,
  reasonId,
}: NeverQuoteProps): React.JSX.Element | null {
  const id = React.useId();
  const node = findNode(editor.document.nodes, nodeId);
  if (node === undefined || !offersNeverQuote(node)) return null;
  const on = node.nosnippet === true;
  const switchId = `${id}-switch`;
  const describedBy = [
    `${id}-help`,
    ...(heldBy !== undefined && reasonId !== undefined ? [reasonId] : []),
  ].join(" ");
  return (
    // Whether search engines may quote the block is words, as the server
    // reads a change to it: held for a role that can't change them.
    <HeldForRole kind={HELD_KINDS.neverQuote}>
      {/* A row like every other: its words are a sentence too long for the
        label column, so above the switch, the help line under it. */}
      <FieldRow
        type="above"
        label={SEARCH_SNIPPET_WORDS.leaveOut}
        htmlFor={switchId}
        className="nx-never-quote"
        data-never-quote=""
      >
        {/* What it writes: `data-nosnippet` on the block's root. */}
        <CssHint writes={BUILT_IN_WRITES.searchPreviews}>
          <Switch
            id={switchId}
            aria-describedby={describedBy}
            checked={on}
            disabled={heldBy !== undefined}
            onCheckedChange={next => editor.apply(neverQuoteOp(nodeId, next))}
          />
        </CssHint>
        <p className="nx-inspector__note" id={`${id}-help`}>
          Google won&apos;t show this block&apos;s text under the page&apos;s
          link, or use it as a direct source in AI Overviews and AI Mode.
          Visitors still see it.
        </p>
        {on ? (
          <p className="nx-inspector__note nx-never-quote__on">
            On: marked <code>data-nosnippet</code>.
          </p>
        ) : null}
        {on && !readByGoogle(node) ? (
          <p className="nx-inspector__note nx-never-quote__caution">
            Google reads this only when the HTML tag is section or div.
          </p>
        ) : null}
      </FieldRow>
    </HeldForRole>
  );
}
