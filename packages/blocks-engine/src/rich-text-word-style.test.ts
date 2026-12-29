import { describe, expect, it } from "vitest";

import {
  TEXT_FORMAT,
  toOneParagraph,
  type RichTextNode,
  type RichTextValue,
} from "./rich-text";

const value = (...children: RichTextNode[]): RichTextValue => ({
  root: { type: "root", children: [{ type: "paragraph", children }] },
});

const text = (words: string, format = 0): RichTextNode => ({
  type: "text",
  text: words,
  format,
});

const styled = (words: string, id: unknown, format = 0): RichTextNode => ({
  type: "text",
  text: words,
  format,
  $: { wordStyle: id },
});

/** The one paragraph's children, which is everything a restriction keeps. */
const kept = (input: unknown): unknown =>
  toOneParagraph(input).value.root.children[0]?.children;

describe("toOneParagraph: a word style on a few words", () => {
  it("keeps the words' style by its id, and drops nothing", () => {
    const input = value(
      text("Ready to take your "),
      styled("Business Growth", "accent"),
      text(" to the next level?")
    );
    expect(kept(input)).toEqual([
      text("Ready to take your "),
      styled("Business Growth", "accent"),
      text(" to the next level?"),
    ]);
    expect(toOneParagraph(input).dropped).toBe(false);
  });

  it("keeps it beside bold and inside a link", () => {
    const input = value({
      type: "link",
      url: "https://example.com",
      children: [styled("Plans", "accent", TEXT_FORMAT.BOLD)],
    });
    expect(kept(input)).toEqual([
      {
        type: "link",
        url: "https://example.com",
        children: [styled("Plans", "accent", TEXT_FORMAT.BOLD)],
      },
    ]);
  });

  it("joins words only where their style and format both match", () => {
    expect(
      kept(
        value(
          styled("Big ", "accent"),
          styled("deal", "accent"),
          styled(" now", "small-print"),
          text(" plain")
        )
      )
    ).toEqual([
      styled("Big deal", "accent"),
      styled(" now", "small-print"),
      text(" plain"),
    ]);
  });

  it("drops what the words' state holds beyond a usable style, and says so", () => {
    const bad = toOneParagraph(value(styled("x", "Not An Id;")));
    expect(bad.value.root.children[0]?.children).toEqual([text("x")]);
    expect(bad.dropped).toBe(true);
    const other = toOneParagraph(
      value({
        type: "text",
        text: "y",
        format: 0,
        $: { wordStyle: "accent", somethingElse: 1 },
      })
    );
    expect(other.value.root.children[0]?.children).toEqual([
      styled("y", "accent"),
    ]);
    expect(other.dropped).toBe(true);
  });

  it("reads what it wrote the same way again", () => {
    const once = toOneParagraph(value(styled("a", "accent"), text(" b"))).value;
    expect(toOneParagraph(once)).toEqual({ value: once, dropped: false });
  });
});
