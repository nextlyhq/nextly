// @vitest-environment jsdom
/**
 * A Rich text's lists and quotes as a page draws them: bullets and numbers
 * with their markers and a quote with its line, which a reset such as
 * Tailwind's Preflight (`list-style: none` on every list) otherwise takes
 * away. The rule is the block's own, so the page and the canvas, which draws
 * the same block while a passage is edited, both carry it; and it reaches no
 * other block's lists or quotes, the Quote block's included.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PageRenderer } from "../page-renderer";
import type { BlockResolver } from "../resolver";

import { coreBlocks } from "./index";

const resolver: BlockResolver = {
  get: (name: string) => coreBlocks.find(block => block.name === name) as never,
};

const line = (text: string) => ({
  type: "listitem",
  children: [{ type: "text", text, format: 0 }],
});

/** A page of a Rich text holding both lists and a quote, then a Quote. */
async function drawnPage(): Promise<HTMLElement> {
  const document = {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      {
        id: "r",
        type: "core/rich-text",
        version: 1,
        props: {
          content: {
            root: {
              type: "root",
              children: [
                { type: "list", listType: "bullet", children: [line("One")] },
                { type: "list", listType: "number", children: [line("Two")] },
                {
                  type: "quote",
                  children: [{ type: "text", text: "Said", format: 0 }],
                },
              ],
            },
          },
        },
      },
      {
        id: "q",
        type: "core/quote",
        version: 1,
        props: { text: "Quoted" },
      },
    ],
  } as BlockDocument;
  const stream = await renderToReadableStream(
    <PageRenderer document={document} blocks={resolver} />
  );
  await stream.allReady;
  const holder = window.document.createElement("div");
  holder.innerHTML = await new Response(stream).text();
  window.document.body.replaceChildren(holder);
  return holder;
}

/** Every declaration of the page's own sheets that applies to `element`. */
function declaredOn(page: HTMLElement, element: Element): Map<string, string> {
  const declared = new Map<string, string>();
  for (const sheet of page.querySelectorAll("style")) {
    const rules = (sheet as HTMLStyleElement).sheet?.cssRules ?? [];
    for (const rule of rules) {
      if (!(rule instanceof CSSStyleRule)) continue;
      if (!element.matches(rule.selectorText)) continue;
      for (let index = 0; index < rule.style.length; index++) {
        const property = rule.style.item(index);
        declared.set(property, rule.style.getPropertyValue(property));
      }
    }
  }
  return declared;
}

describe("a Rich text's lists and quotes", () => {
  it("draw a list's markers back, with the room a browser gives them", async () => {
    const page = await drawnPage();
    for (const tag of ["ul", "ol"]) {
      const list = page.querySelector(`.nx-bt-core--rich-text ${tag}`);
      expect(list, tag).not.toBeNull();
      const declared = declaredOn(page, list as Element);
      // `revert`: discs for one, numerals for the other, from one rule.
      expect(declared.get("list-style-type"), tag).toBe("revert");
      expect(declared.get("padding-inline-start"), tag).toBe("2.5em");
    }
  });

  it("draw a quote's line and indent", async () => {
    const page = await drawnPage();
    const quote = page.querySelector(".nx-bt-core--rich-text blockquote");
    expect(quote).not.toBeNull();
    const declared = declaredOn(page, quote as Element);
    expect(declared.get("border-inline-start-style")).toBe("solid");
    expect(declared.get("padding-inline-start")).toBe("1em");
  });

  it("leave the Quote block as it draws itself, with no line", async () => {
    const page = await drawnPage();
    const quote = page.querySelector(".nx-bt-core--quote");
    expect(quote).not.toBeNull();
    const declared = declaredOn(page, quote as Element);
    expect(declared.has("border-inline-start-style")).toBe(false);
  });
});
