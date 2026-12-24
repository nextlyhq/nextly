/**
 * A word style on a few words, as stored rich text becomes HTML.
 *
 * The words keep their style by id in the text node's own state
 * (`"$": { "wordStyle": "accent" }`), and the React renderer in
 * `blocks-react` draws that as the class `nx-w-accent` outside the format
 * wrappers. This serializer must draw the same stored node the same way, and
 * let nothing else the state holds reach the HTML.
 *
 * @module shared/lib/__tests__/rich-text-html.word-style.test
 */
import { describe, expect, it } from "vitest";

import type { RichTextValue } from "../../../collections/fields/types/rich-text";
import { convertRichTextToHtml } from "../rich-text-html";

const BOLD = 1;

const html = (node: Record<string, unknown>, styles?: "none"): string =>
  convertRichTextToHtml(
    {
      root: {
        type: "root",
        children: [
          {
            type: "paragraph",
            children: [{ type: "text", text: "Growth", ...node }],
          },
        ],
      },
    } as unknown as RichTextValue,
    styles === undefined ? {} : { styles }
  ) ?? "";

describe("a word style on a few words", () => {
  it("is drawn as its class around the words, in both outputs", () => {
    for (const styles of [undefined, "none"] as const) {
      expect(html({ $: { wordStyle: "accent" } }, styles)).toContain(
        '<span class="nx-w-accent">Growth</span>'
      );
    }
  });

  it("sits outside bold and keeps an author's own colour inside", () => {
    const out = html(
      { format: BOLD, style: "color: #ff0000", $: { wordStyle: "accent" } },
      "none"
    );
    expect(out).toContain(
      '<span class="nx-w-accent"><strong class="nextly-rich-text-bold"><span style="color:#ff0000">Growth</span></strong></span>'
    );
  });

  it("lets nothing else the words' state holds reach the HTML", () => {
    for (const state of [
      { wordStyle: 'x" onclick="alert(1)' },
      { wordStyle: "x}body{color:red" },
      { wordStyle: "Accent" },
      { wordStyle: 42 },
      { other: "nx-w-accent" },
      "accent",
    ]) {
      const out = html({ $: state });
      expect(out).not.toContain("nx-w-");
      expect(out).not.toContain("onclick");
      expect(out).toContain("Growth");
    }
  });
});

describe("bold words wearing a word style, in the default output", () => {
  it("draw bolder than the style's weight, as the page does, and plain bold stays 700", () => {
    const styled = html({ format: BOLD, $: { wordStyle: "heavy" } });
    expect(styled).toContain('<span class="nx-w-heavy"><strong');
    expect(styled).toContain('style="font-weight:bolder"');
    expect(styled).not.toContain("font-weight:700");
    expect(html({ format: BOLD })).toContain('style="font-weight:700"');
  });
});

describe("a word style on words in a code block", () => {
  const code = (token: Record<string, unknown>): string =>
    convertRichTextToHtml({
      root: {
        type: "root",
        children: [
          { type: "code", children: [{ type: "code-highlight", ...token }] },
        ],
      },
    } as unknown as RichTextValue) ?? "";

  it("draws a token with its style's class around its syntax class, as the page does", () => {
    expect(
      code({
        text: "const",
        highlightType: "keyword",
        $: { wordStyle: "accent" },
      })
    ).toMatch(
      /<span class="nx-w-accent"><span class="[^"]+">const<\/span><\/span>/
    );
  });

  it("draws an untyped token's words with the style's class alone", () => {
    expect(code({ text: "x", $: { wordStyle: "accent" } })).toContain(
      '<span class="nx-w-accent">x</span>'
    );
  });

  it("lets no unusable id through", () => {
    expect(
      code({ text: "x", highlightType: "keyword", $: { wordStyle: "Accent" } })
    ).not.toContain("nx-w-");
  });
});
