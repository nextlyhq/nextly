/**
 * The link text check: a link or button with no words, or with only vague
 * ones ("click here", "read more"), and a linked icon with no label. Called
 * over stored documents with no DOM.
 */
import {
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LINK_TEXT_CHECK } from "./link-text-check";
import { runPageChecks } from "./page-checks";

// The core blocks registered, as the editor registers them: a linked Box,
// Card or Column is known by its definition, as the page's compile knows it.
beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));
afterEach(() => clearBlocks());

function block(
  id: string,
  type: string,
  props: Record<string, unknown>,
  extra: Partial<BlockNode> = {}
): BlockNode {
  return { id, type, version: 1, props, ...extra };
}

const button = (id: string, props: Record<string, unknown>, extra = {}) =>
  block(id, "core/button", { type: "button", ...props }, extra);

/** A rich text block holding one link with these words. */
function richLink(id: string, words: string): BlockNode {
  return block(id, "core/rich-text", {
    content: {
      root: {
        type: "root",
        children: [
          {
            type: "paragraph",
            children: [
              { type: "text", text: "Our story. " },
              {
                type: "link",
                url: "/about",
                children: words === "" ? [] : [{ type: "text", text: words }],
              },
            ],
          },
        ],
      },
    },
  });
}

describe("inside a component", () => {
  it("lists a vague button a placed component draws, on the placement", () => {
    const card: BlockDocument = {
      formatVersion: 1,
      kind: "component",
      nodes: [button("cta", { label: "Read more", href: "/x" })],
    };
    const document: BlockDocument = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        block("p1", "nextly/component-instance", { componentId: "card" }),
      ],
    };
    const found = runPageChecks(
      { document, definitions: new Map([["card", card]]) },
      [LINK_TEXT_CHECK]
    ).findings;
    expect(found).toEqual([
      expect.objectContaining({
        nodeId: "p1",
        what: "Button text doesn’t say where it goes",
      }),
    ]);
    // Its words are the component's to change, not a setting on the page.
    expect(found[0]?.fix).toBeUndefined();
  });
});

function findings(...nodes: BlockNode[]) {
  const document: BlockDocument = { formatVersion: 1, kind: "page", nodes };
  return runPageChecks({ document }, [LINK_TEXT_CHECK]).findings;
}

describe("the link text check", () => {
  it("passes buttons and links that say where they go", () => {
    expect(
      findings(
        button("a", { label: "Book a call", href: "/book" }),
        richLink("r", "about our team")
      )
    ).toEqual([]);
  });

  it("flags a button with no text, opening its Label", () => {
    expect(findings(button("a", { label: "  " }))).toEqual([
      expect.objectContaining({
        group: "accessibility",
        nodeId: "a",
        what: "Button has no text",
        fix: { tab: "content", id: "label" },
      }),
    ]);
  });

  it("flags a button with an icon and no text, opening its Screen reader label", () => {
    // The icon is hidden from screen readers, so only a Screen reader label
    // can name the button; Label is not what is missing.
    expect(
      findings(button("a", { label: "", icon: "lucide:arrow-right" }))
    ).toEqual([
      expect.objectContaining({
        group: "accessibility",
        nodeId: "a",
        what: "Icon button has no label",
        todo: "Say what it does in Screen reader label, like “Open the menu”.",
        fix: { tab: "content", id: "ariaLabel" },
      }),
    ]);
  });

  it("flags a button whose icon is bound to a field and has no text", () => {
    // The bound icon draws, hidden from screen readers, as a chosen one does.
    expect(
      findings(
        button(
          "a",
          { label: "" },
          {
            bindings: {
              icon: { source: "entry", path: "badge" } as never,
            },
          }
        )
      )
    ).toEqual([
      expect.objectContaining({
        nodeId: "a",
        what: "Icon button has no label",
        fix: { tab: "content", id: "ariaLabel" },
      }),
    ]);
  });

  it("leaves an icon button named by its Screen reader label, or by its text", () => {
    expect(
      findings(
        button("a", {
          label: "",
          icon: "lucide:arrow-right",
          ariaLabel: "Next page",
        }),
        button("b", { label: "Start Browsing", icon: "lucide:arrow-right" })
      )
    ).toEqual([]);
  });

  it("judges a screen reader label's own words, opening it", () => {
    expect(
      findings(
        button("a", { label: "See our pricing", ariaLabel: "Click here" })
      )
    ).toEqual([
      expect.objectContaining({
        nodeId: "a",
        what: "Screen reader label doesn’t say where it goes",
        fix: { tab: "content", id: "ariaLabel" },
      }),
    ]);
  });

  it("leaves a passage bound to a field, and a table of contents's passage", () => {
    const content = {
      root: {
        type: "root",
        children: [
          {
            type: "paragraph",
            children: [
              {
                type: "link",
                url: "/x",
                children: [{ type: "text", text: "Read more" }],
              },
            ],
          },
        ],
      },
    };
    expect(
      findings(
        block(
          "bound",
          "core/rich-text",
          { content },
          {
            bindings: { content: { source: "entry", path: "body" } as never },
          }
        ),
        block("toc", "core/table-of-contents", { content })
      )
    ).toEqual([]);
    // The control: the same passage, stored and drawn, is listed.
    expect(
      findings(block("drawn", "core/rich-text", { content }))
    ).toHaveLength(1);
  });

  it("reads a line break inside a link as a space between its words", () => {
    const passage = block("r", "core/rich-text", {
      content: {
        root: {
          type: "root",
          children: [
            {
              type: "paragraph",
              children: [
                {
                  type: "link",
                  url: "/more",
                  children: [
                    { type: "text", text: "Read" },
                    { type: "linebreak" },
                    { type: "text", text: "more" },
                  ],
                },
              ],
            },
          ],
        },
      },
    });
    expect(findings(passage)).toEqual([
      expect.objectContaining({
        what: "Link text doesn’t say where it goes: “Read more”",
      }),
    ]);
  });

  it("leaves a rich text link or button with nowhere to go, drawn as plain words", () => {
    const passage = block("r", "core/rich-text", {
      content: {
        root: {
          type: "root",
          children: [
            {
              type: "paragraph",
              children: [
                {
                  type: "link",
                  url: "",
                  children: [{ type: "text", text: "Read more" }],
                },
              ],
            },
            { type: "button-link", text: "Click here" },
          ],
        },
      },
    });
    expect(findings(passage)).toEqual([]);
  });

  it("takes a screen reader label in place of the words", () => {
    expect(
      findings(button("a", { label: "", ariaLabel: "Open the menu" }))
    ).toEqual([]);
    expect(
      findings(
        button("b", {
          label: "Read more",
          ariaLabel: "Read more about pricing",
        })
      )
    ).toEqual([]);
  });

  it("leaves a button whose screen reader label is bound to a field", () => {
    expect(
      findings(
        button(
          "a",
          { label: "Read more" },
          {
            bindings: {
              ariaLabel: { source: "entry", path: "summary" } as never,
            },
          }
        )
      )
    ).toEqual([]);
  });

  it("reads a rich text link holding only an image by the image's alt text", () => {
    const passage = (alt: string) =>
      block("r", "core/rich-text", {
        content: {
          root: {
            type: "root",
            children: [
              {
                type: "paragraph",
                children: [
                  {
                    type: "link",
                    url: "/team",
                    children: [{ type: "image", src: "/t.jpg", altText: alt }],
                  },
                ],
              },
            ],
          },
        },
      });
    expect(findings(passage("Our team at the office"))).toEqual([]);
    expect(findings(passage(""))).toEqual([
      expect.objectContaining({ what: "Link has no text" }),
    ]);
  });

  it("leaves a button whose words are bound to a field", () => {
    expect(
      findings(
        button(
          "a",
          { label: "" },
          {
            bindings: { label: { source: "entry", path: "title" } as never },
          }
        )
      )
    ).toEqual([]);
  });

  it.each(["Click here", "read more", "Learn more…", "HERE", "More"])(
    "flags a button that only says %j",
    words => {
      expect(findings(button("a", { label: words, href: "/x" }))).toEqual([
        expect.objectContaining({
          nodeId: "a",
          what: "Button text doesn’t say where it goes",
          fix: { tab: "content", id: "label" },
        }),
      ]);
    }
  );

  it("flags a linked icon with no label, opening its label", () => {
    expect(
      findings(
        block("i", "core/icon", {
          icon: "lucide:menu",
          label: "",
          href: "/menu",
        })
      )
    ).toEqual([
      expect.objectContaining({
        nodeId: "i",
        what: "Icon button has no label",
        fix: { tab: "content", id: "label" },
      }),
    ]);
  });

  it("leaves an icon that links nowhere, or has a label", () => {
    expect(
      findings(
        block("i", "core/icon", { icon: "lucide:star", label: "" }),
        block("j", "core/icon", {
          icon: "lucide:menu",
          label: "Menu",
          href: "/m",
        }),
        block("k", "core/icon", {
          icon: "lucide:menu",
          label: "",
          entryCollection: "pages",
          entryId: "p-1",
        })
      )
    ).toEqual([
      expect.objectContaining({
        nodeId: "k",
        what: "Icon button has no label",
      }),
    ]);
  });

  it("flags a link in rich text with no words, or only vague ones", () => {
    expect(findings(richLink("r", ""), richLink("s", "click here"))).toEqual([
      expect.objectContaining({ nodeId: "r", what: "Link has no text" }),
      expect.objectContaining({
        nodeId: "s",
        what: "Link text doesn’t say where it goes: “click here”",
      }),
    ]);
  });

  it("flags a button in rich text, alone or in a group, with only vague words", () => {
    const passage = (children: unknown[]) =>
      block("r", "core/rich-text", {
        content: { root: { type: "root", children } },
      });
    expect(
      findings(
        passage([
          { type: "button-link", url: "/a", text: "Read more" },
          {
            type: "button-group",
            buttons: [
              { url: "/b", text: "See pricing" },
              { url: "/c", text: "Click here" },
              // Not drawn: a button with no words.
              { url: "/d", text: "" },
            ],
          },
        ])
      )
    ).toEqual([
      expect.objectContaining({
        nodeId: "r",
        what: "Button text doesn’t say where it goes: “Read more”",
      }),
      expect.objectContaining({
        nodeId: "r",
        what: "Button text doesn’t say where it goes: “Click here”",
      }),
    ]);
  });

  it("flags a heading that links with only vague words", () => {
    expect(
      findings(
        block("h", "core/heading", {
          text: "Read more",
          level: "h2",
          href: "/x",
        })
      )
    ).toEqual([
      expect.objectContaining({
        nodeId: "h",
        what: "Link text doesn’t say where it goes: “Read more”",
        fix: { tab: "content", id: "text" },
      }),
    ]);
  });

  /** A heading's words with bold on some of them, and a word's own link. */
  const formatted = (...children: unknown[]) => ({
    root: { type: "root", children: [{ type: "paragraph", children }] },
  });

  it("reads a linked heading's formatted words as its words", () => {
    // Bold on one word changes nothing about what the link says.
    const text = formatted(
      { type: "text", text: "Read ", format: 1 },
      { type: "text", text: "more", format: 0 }
    );
    expect(
      findings(block("h", "core/heading", { text, level: "h2", href: "/x" }))
    ).toEqual([
      expect.objectContaining({
        nodeId: "h",
        what: "Link text doesn’t say where it goes: “Read more”",
      }),
    ]);
    const named = formatted({
      type: "text",
      text: "Our pricing plans",
      format: 1,
    });
    expect(
      findings(
        block("h", "core/heading", { text: named, level: "h2", href: "/x" })
      )
    ).toEqual([]);
  });

  it("judges a word's link in a heading, and not one inside a heading that links as a whole", () => {
    // Inside the heading's own link a word's link is drawn as its words, so
    // only the heading's words are judged there.
    const text = formatted(
      { type: "text", text: "Our pricing plans, ", format: 0 },
      {
        type: "link",
        url: "/more",
        children: [{ type: "text", text: "click here", format: 0 }],
      }
    );
    expect(findings(block("h", "core/heading", { text, level: "h2" }))).toEqual(
      [
        expect.objectContaining({
          nodeId: "h",
          what: "Link text doesn’t say where it goes: “click here”",
        }),
      ]
    );
    expect(
      findings(block("h", "core/heading", { text, level: "h2", href: "/x" }))
    ).toEqual([]);
  });
});

describe("a linked Box, Card or Column", () => {
  const heading = (id: string, text: string, extra = {}) =>
    block(id, "core/heading", { text, level: "h3" }, extra);
  const container = (
    type: string,
    props: Record<string, unknown>,
    children: BlockNode[] = []
  ) =>
    block("c", `core/${type}`, props, {
      ...(children.length === 0 ? {} : { slots: { children } }),
    });

  it.each([
    ["box", "Linked box has no link text"],
    ["card", "Linked card has no link text"],
    ["column", "Linked column has no link text"],
  ])(
    "flags a linked %s that nothing but its address names, opening its Screen reader label",
    (type, what) => {
      expect(
        findings(
          container(type, { link: "/pricing" }, [
            block("t", "core/text", { text: "Words" }),
          ])
        )
      ).toEqual([
        expect.objectContaining({
          group: "accessibility",
          nodeId: "c",
          what,
          todo: "Add link text so screen readers can name this link.",
          fix: { tab: "content", id: "linkLabel" },
        }),
      ]);
    }
  );

  it("flags one linked to an entry, which its entry's title alone would name", () => {
    expect(
      findings(container("card", { entryCollection: "pages", entryId: "p" }))
    ).toEqual([expect.objectContaining({ nodeId: "c" })]);
  });

  it("leaves one named by its Screen reader label, a heading inside, or a bound label", () => {
    expect(
      findings(
        container("card", { link: "/a", linkLabel: "Our pricing" }),
        {
          ...container("box", { link: "/b" }, [
            block(
              "i",
              "core/box",
              {},
              {
                slots: { children: [heading("h", "Pricing plans")] },
              }
            ),
          ]),
          id: "c2",
        },
        {
          ...container("column", { link: "/c" }),
          id: "c3",
          bindings: { linkLabel: { $bind: "title" } },
        }
      )
    ).toEqual([]);
  });

  it("leaves one that links nowhere, or somewhere the page refuses", () => {
    expect(
      findings(
        container("card", {}),
        { ...container("box", { link: "javascript:alert(1)" }), id: "c2" },
        { ...container("section", { link: "/x" }), id: "c3" }
      )
    ).toEqual([]);
  });
});
