import {
  TEXT_FORMAT,
  toOneParagraph,
  type RichTextNode,
  type RichTextValue,
} from "@nextlyhq/blocks-engine";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RichText, RichTextParagraphContent } from "./rich-text";

const value = (...children: RichTextNode[]): RichTextValue => ({
  root: { type: "root", children: [{ type: "paragraph", children }] },
});

const styled = (
  text: string,
  wordStyle: unknown,
  extra: Partial<RichTextNode> = {}
): RichTextNode => ({ type: "text", text, $: { wordStyle }, ...extra });

describe("a word style on a few words, as the page draws it", () => {
  it("draws the words with their style's class and nothing else of the mark", () => {
    const html = renderToStaticMarkup(
      <RichText
        value={value(
          { type: "text", text: "Ready to take your " },
          styled("Business Growth", "accent")
        )}
      />
    );
    expect(html).toBe(
      '<p>Ready to take your <span class="nx-w-accent">Business Growth</span></p>'
    );
  });

  it("puts the class outside bold, so bold stays bold, and inside a link", () => {
    const html = renderToStaticMarkup(
      <RichText
        value={value({
          type: "link",
          url: "https://example.com",
          children: [
            styled("Plans", "accent", {
              format: TEXT_FORMAT.BOLD,
              style: "color: #ff0000",
            }),
          ],
        })}
      />
    );
    expect(html).toContain(
      '<span class="nx-w-accent"><strong><span style="color:#ff0000">Plans</span></strong></span>'
    );
    expect(html.indexOf("<a ")).toBeLessThan(html.indexOf("nx-w-accent"));
  });

  it("draws a mark naming no usable id as plain words", () => {
    for (const id of ["x}body{color:red", "Accent", 7, ""]) {
      expect(
        renderToStaticMarkup(<RichText value={value(styled("w", id))} />)
      ).toBe("<p>w</p>");
    }
  });

  it("draws the words of a Text, kept to one paragraph, the same way", () => {
    const html = renderToStaticMarkup(
      <RichTextParagraphContent
        value={toOneParagraph(value(styled("Small", "small-print"))).value}
      />
    );
    expect(html).toBe('<span class="nx-w-small-print">Small</span>');
  });
});

describe("a word style on words in a code block, as the page draws it", () => {
  const code = (...children: RichTextNode[]): RichTextValue => ({
    root: { type: "root", children: [{ type: "code", children }] },
  });

  it("draws a token with its style's class around its syntax class", () => {
    const html = renderToStaticMarkup(
      <RichText
        value={code(
          {
            type: "code-highlight",
            text: "const",
            highlightType: "keyword",
            $: { wordStyle: "accent" },
          },
          { type: "code-highlight", text: " x", highlightType: "keyword" }
        )}
      />
    );
    expect(html).toMatch(
      /<span class="nx-w-accent"><span class="[^"]+">const<\/span><\/span>/
    );
    expect(html.match(/nx-w-accent/g)).toHaveLength(1);
  });

  it("draws an untyped token's words with the style's class alone", () => {
    const html = renderToStaticMarkup(
      <RichText
        value={code({
          type: "code-highlight",
          text: "x",
          $: { wordStyle: "accent" },
        })}
      />
    );
    expect(html).toContain('<span class="nx-w-accent">x</span>');
  });
});
