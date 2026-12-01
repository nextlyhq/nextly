"use client";

/**
 * One block drawn for the style guide: a stand-in block of a type, drawn
 * through the renderer a page is drawn with, from the canvas's own inputs,
 * so a Default text row, a type size or a text style in the guide is what
 * the canvas would draw. Looked at, never used.
 *
 * @module style-guide/guide-block
 */

import {
  BASE_BREAKPOINT,
  toOneParagraph,
  type BlockDocument,
  type BlockNode,
  type NodeStyles,
  type SiteTextRole,
} from "@nextlyhq/blocks-engine";
import { PageRenderer } from "@nextlyhq/blocks-react";
import * as React from "react";

import type { CanvasInputs } from "../canvas/canvas-inputs";
import {
  typeScaleProperty,
  type VariableEntry,
} from "../panels/design/tokens-studio";
import { standInBlock } from "../specimen/sample-document";
import { sampleContext } from "../specimen/style-sample";

/** A stand-in block of a type, with props and classes of its own. */
function guideNode(
  blockType: string,
  id: string,
  parts: {
    readonly props?: Record<string, unknown>;
    readonly classes?: readonly string[];
    readonly styles?: NodeStyles;
  } = {}
): BlockNode {
  const block = standInBlock(blockType, id);
  return {
    ...block,
    props: { ...block.props, ...parts.props },
    ...(parts.classes === undefined ? {} : { classes: [...parts.classes] }),
    ...(parts.styles === undefined ? {} : { styles: parts.styles }),
  };
}

/** Words as a Text block holds them. */
function paragraph(words: string): unknown {
  return toOneParagraph(words).value;
}

/** Words as a link, in a Text block: what the Links row styles. */
function linkParagraph(words: string): unknown {
  return toOneParagraph({
    root: {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            {
              type: "link",
              url: "https://example.com",
              children: [{ type: "text", text: words, format: 0 }],
            },
          ],
        },
      ],
    },
  }).value;
}

/**
 * The block a Default text row's look shows on: a heading of its level, a
 * Button, a link in a line of text, or a line of text.
 *
 * A caption's look is written on `figcaption`, which only an Image with a
 * picture draws, so the Captions row's words are a line of text wearing the
 * row's own look, handed in as `look`.
 */
export function siteTextNode(
  role: SiteTextRole,
  id: string,
  words: string,
  look?: NodeStyles
): BlockNode {
  if (role.startsWith("h")) {
    return guideNode("core/heading", id, {
      props: { text: words, level: role },
    });
  }
  if (role === "button") {
    return guideNode("core/button", id, { props: { label: words } });
  }
  if (role === "link") {
    return guideNode("core/text", id, {
      props: { text: linkParagraph(words) },
    });
  }
  if (role === "caption") {
    return guideNode("core/text", id, {
      props: { text: paragraph(words) },
      ...(look === undefined ? {} : { styles: look }),
    });
  }
  return guideNode("core/text", id, { props: { text: paragraph(words) } });
}

/**
 * A line of text at a type size: the size variable, and its paired line
 * height, as a block sets them. A line height with no size of its name is
 * listed among the type sizes too, and sets only the line height.
 */
export function typeSizeNode(
  entry: VariableEntry,
  id: string,
  words: string
): BlockNode {
  const own = { $token: entry.row.identity };
  const paired = entry.lineHeight?.identity;
  const values =
    typeScaleProperty(entry.row) === "line-height"
      ? { lineHeight: own }
      : {
          fontSize: own,
          ...(paired === undefined ? {} : { lineHeight: { $token: paired } }),
        };
  return guideNode("core/text", id, {
    props: { text: paragraph(words) },
    styles: { base: { [BASE_BREAKPOINT]: values } },
  });
}

export function GuideBlock({
  node,
  inputs,
}: {
  readonly node: BlockNode;
  readonly inputs: Pick<CanvasInputs, "siteStyles" | "render">;
}): React.JSX.Element {
  const document = React.useMemo<BlockDocument>(
    () => ({ formatVersion: 1, kind: "page", nodes: [node] }),
    [node]
  );
  return (
    // Looked at, never used: no pointer, key or reader reaches it, so the
    // item around it is what an author reaches.
    <div className="nx-guide__block" inert>
      <PageRenderer
        {...inputs.render}
        document={document}
        siteStyles={inputs.siteStyles}
        context={sampleContext(inputs.render?.context)}
      />
    </div>
  );
}
