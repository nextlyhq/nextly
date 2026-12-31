import { describe, expect, it } from "vitest";

import type { BlockDocument, BlockNode } from "./document";
import { COMPONENT_INSTANCE_TYPE } from "./document";
import { pageEditKinds, type PageEditKind } from "./page-edit-kinds";
import type { SlotDefaultSource } from "./tree-slot-defaults";

/**
 * A heading whose `text` is what it says, a `level` on its Content tab, and a
 * `size` on its Style tab: the three places a prop can sit.
 */
const definitions: SlotDefaultSource = {
  get: type =>
    type === "test/heading"
      ? {
          version: 1,
          defaultProps: { level: 2, size: "m" },
          props: {
            text: { type: "text", role: "content" },
            level: { type: "select" },
            size: { type: "select", group: "style" },
          },
        }
      : type === "test/section"
        ? {
            version: 1,
            props: { width: { type: "length", group: "style" } },
          }
        : undefined,
};

function heading(id: string, extra: Partial<BlockNode> = {}): BlockNode {
  return {
    id,
    type: "test/heading",
    version: 1,
    props: { text: "Hello", level: 2, size: "m" },
    ...extra,
  };
}

function page(nodes: BlockNode[]): BlockDocument {
  return { formatVersion: 1, kind: "page", nodes };
}

const section = (id: string, children: BlockNode[]): BlockNode => ({
  id,
  type: "test/section",
  version: 1,
  props: {},
  slots: { children },
});

/** The kinds of change `written` makes to `stored`, sorted for comparison. */
function kinds(
  stored: BlockDocument | null,
  written: BlockDocument,
  vouched: readonly BlockDocument[] = []
): PageEditKind[] {
  return [
    ...pageEditKinds(written, stored === null ? [] : [stored], {
      definitions,
      vouched,
    }),
  ].sort();
}

const styled = (styles: BlockNode["styles"]) =>
  page([heading("h", { styles })]);
const padding = (value: unknown) =>
  ({ base: { base: { padding: value } } }) as BlockNode["styles"];
const textColor = (value: unknown) =>
  ({ base: { base: { color: value } } }) as BlockNode["styles"];

describe("pageEditKinds", () => {
  it("finds no change in a write equal to the stored page", () => {
    const stored = page([heading("h")]);
    expect(kinds(stored, structuredClone(stored))).toEqual([]);
  });

  it("calls a change to what a block says, or its Content tab, a words change", () => {
    const stored = page([heading("h")]);
    expect(
      kinds(
        stored,
        page([heading("h", { props: { text: "Hi", level: 2, size: "m" } })])
      )
    ).toEqual(["content"]);
    expect(
      kinds(
        stored,
        page([heading("h", { props: { text: "Hello", level: 3, size: "m" } })])
      )
    ).toEqual(["content"]);
  });

  it("calls a change to a prop on the Style tab a layout change", () => {
    const stored = page([heading("h")]);
    expect(
      kinds(
        stored,
        page([heading("h", { props: { text: "Hello", level: 2, size: "l" } })])
      )
    ).toEqual(["layout"]);
  });

  it("calls adding, removing and moving a block a structure change", () => {
    const stored = page([section("s", [heading("a")]), heading("b")]);
    expect(
      kinds(
        stored,
        page([section("s", [heading("a")]), heading("b"), heading("c")])
      )
    ).toEqual(["structure"]);
    expect(kinds(stored, page([section("s", [heading("a")])]))).toEqual([
      "structure",
    ]);
    // `b` moved into the section: its parent changed, nothing else did.
    expect(
      kinds(stored, page([section("s", [heading("a"), heading("b")])]))
    ).toEqual(["structure"]);
  });

  it("asks only structure of a block that copies one the page or a saved section holds", () => {
    const original = heading("a", { styles: padding({ blockStart: "13px" }) });
    const stored = page([original]);
    // A duplicate: a new id, everything else as the stored block.
    expect(
      kinds(
        stored,
        page([original, { ...structuredClone(original), id: "copy" }])
      )
    ).toEqual(["structure"]);
    // A section placed from the library brings its design whole.
    const saved = page([
      section("x", [heading("y", { styles: textColor("#123456") })]),
    ]);
    expect(
      kinds(
        page([]),
        page([
          section("x2", [heading("y2", { styles: textColor("#123456") })]),
        ]),
        [saved]
      )
    ).toEqual(["structure"]);
  });

  it("judges a new block's own design as a change from nothing", () => {
    expect(
      kinds(
        page([]),
        page([
          heading("n", {
            props: { level: 2, size: "m" },
            styles: padding({ blockStart: "13px" }),
          }),
        ])
      )
    ).toEqual(["customValues", "layout", "structure"]);
  });

  it("asks only structure of a new block at its defaults, and the switch for each prop it starts beyond them", () => {
    const placed = (props: Record<string, unknown>) =>
      kinds(page([]), page([heading("n", { props })]));
    // Its defaults, and words left empty for the author to type.
    expect(placed({ text: "", level: 2, size: "m" })).toEqual(["structure"]);
    // Words of its own are words; a Style-tab setting off its default is layout.
    expect(placed({ text: "Typed", level: 2, size: "m" })).toEqual([
      "content",
      "structure",
    ]);
    expect(placed({ text: "", level: 2, size: "xl" })).toEqual([
      "layout",
      "structure",
    ]);
  });

  it("asks every kind of a prop the block does not declare, on a new block or a stored one", () => {
    const every = ["code", "content", "customValues", "layout", "structure"];
    expect(
      kinds(page([]), page([heading("n", { props: { level: 2, odd: 1 } })]))
    ).toEqual(every);
    const stored = page([heading("h")]);
    expect(
      kinds(
        stored,
        page([
          heading("h", {
            props: { text: "Hello", level: 2, size: "m", odd: 1 },
          }),
        ])
      )
    ).toEqual(every);
  });

  it("calls picking a named spacing step a words change, and typing one a layout change with a custom value", () => {
    const stored = page([heading("h")]);
    expect(
      kinds(stored, styled(padding({ blockStart: { $token: "space-m" } })))
    ).toEqual(["content"]);
    expect(kinds(stored, styled(padding({ blockStart: "13px" })))).toEqual([
      "customValues",
      "layout",
    ]);
  });

  it("calls a layout keyword a layout change, never a custom value", () => {
    const stored = page([heading("h")]);
    expect(
      kinds(
        stored,
        styled({ base: { base: { display: "flex" } } } as BlockNode["styles"])
      )
    ).toEqual(["layout"]);
    // `auto` is a keyword a margin accepts in place of a length.
    expect(
      kinds(
        stored,
        styled({
          base: { base: { margin: { inlineStart: "auto" } } },
        } as BlockNode["styles"])
      )
    ).toEqual(["layout"]);
  });

  it("calls a named color a words change, and a typed one a custom value too", () => {
    const stored = page([heading("h")]);
    expect(kinds(stored, styled(textColor({ $token: "brand" })))).toEqual([
      "content",
    ]);
    expect(kinds(stored, styled(textColor("#ff0000")))).toEqual([
      "content",
      "customValues",
    ]);
  });

  it("calls clearing a spacing value a layout change and clearing a color a words change", () => {
    const withPadding = styled(padding({ blockStart: { $token: "space-m" } }));
    expect(kinds(withPadding, page([heading("h")]))).toEqual(["layout"]);
    const withColor = styled(textColor({ $token: "brand" }));
    expect(kinds(withColor, page([heading("h")]))).toEqual(["content"]);
  });

  it("calls picking a site style a words change, and hiding on a device a layout change", () => {
    const stored = page([heading("h")]);
    expect(kinds(stored, page([heading("h", { classes: ["c1"] })]))).toEqual([
      "content",
    ]);
    expect(
      kinds(
        stored,
        page([heading("h", { visibility: { devices: { phone: false } } })])
      )
    ).toEqual(["layout"]);
    // Showing a block only for some entries is how it is bound to data.
    expect(
      kinds(
        stored,
        page([
          heading("h", {
            visibility: {
              conditions: [[{ field: "status", op: "eq", value: "vip" }]],
            },
          }),
        ])
      )
    ).toEqual(["structure"]);
  });

  it("calls an id, classes typed by hand or attributes a code change, and leaves custom CSS to its own check", () => {
    const stored = page([heading("h")]);
    expect(kinds(stored, page([heading("h", { cssId: "pricing" })]))).toEqual([
      "code",
    ]);
    expect(kinds(stored, page([heading("h", { cssClasses: "x y" })]))).toEqual([
      "code",
    ]);
    expect(
      kinds(stored, page([heading("h", { attributes: { "data-x": "1" } })]))
    ).toEqual(["code"]);
    expect(
      kinds(stored, page([heading("h", { customCss: "color: red;" })]))
    ).toEqual([]);
  });

  it("calls renaming or locking a block in Layers, or binding it, a structure change", () => {
    const stored = page([heading("h")]);
    expect(kinds(stored, page([heading("h", { name: "Title" })]))).toEqual([
      "structure",
    ]);
    expect(kinds(stored, page([heading("h", { locked: true })]))).toEqual([
      "structure",
    ]);
  });

  it("calls a placed component's chosen properties a words change and swapping it a structure change", () => {
    const instance = (props: Record<string, unknown>): BlockNode => ({
      id: "i",
      type: COMPONENT_INSTANCE_TYPE,
      version: 1,
      props,
    });
    const stored = page([
      instance({ componentId: "c1", overrides: { t: "a" } }),
    ]);
    expect(
      kinds(
        stored,
        page([instance({ componentId: "c1", overrides: { t: "b" } })])
      )
    ).toEqual(["content"]);
    expect(
      kinds(
        stored,
        page([instance({ componentId: "c2", overrides: { t: "a" } })])
      )
    ).toEqual(["structure"]);
  });

  it("calls the page's search settings a words change", () => {
    const stored = page([]);
    expect(
      kinds(stored, { ...page([]), settings: { seo: { title: ["About"] } } })
    ).toEqual(["content"]);
  });

  it("asks every kind of a change it does not recognise", () => {
    const stored = page([heading("h")]);
    const odd = page([{ ...heading("h"), unheard: 1 } as BlockNode]);
    expect(kinds(stored, odd)).toEqual([
      "code",
      "content",
      "customValues",
      "layout",
      "structure",
    ]);
  });

  it("judges a write against the stored form it changes least", () => {
    const published = page([heading("h")]);
    const draft = page([
      heading("h", { props: { text: "Draft", level: 2, size: "m" } }),
    ]);
    const written = page([
      heading("h", { props: { text: "Draft", level: 2, size: "m" } }),
    ]);
    expect([
      ...pageEditKinds(written, [published, draft], { definitions }),
    ]).toEqual([]);
  });

  it("sets aside only a block's own id when it recognises a copy, so a changed attribute id is still code", () => {
    const original = heading("a", { attributes: { id: "intro" } });
    const stored = page([original]);
    // A fresh block id, and an attribute id that differs: not a copy.
    expect(
      kinds(
        stored,
        page([original, { ...original, id: "b", attributes: { id: "other" } }])
      )
    ).toEqual(["code", "content", "structure"]);
  });

  it("calls a typed value on a prop that takes the site's named values a custom value", () => {
    const sized = (width: unknown) =>
      page([{ ...section("s", []), props: { width } }]);
    const stored = sized({ $token: "width.wide" });
    expect(kinds(stored, sized({ $token: "width.narrow" }))).toEqual([
      "layout",
    ]);
    expect(kinds(stored, sized("123px"))).toEqual(["customValues", "layout"]);
  });

  describe("a color of their own on words", () => {
    const run = (words: string, style = "") => ({
      type: "text",
      text: words,
      style,
    });
    /** A heading whose words are these runs. */
    const words = (id: string, ...runs: ReturnType<typeof run>[]) =>
      heading(id, {
        props: {
          text: {
            root: {
              type: "root",
              children: [{ type: "paragraph", children: runs }],
            },
          },
          level: 2,
          size: "m",
        },
      });
    const plain = page([words("h", run("Grow your business"))]);
    const colored = (style: string) =>
      page([words("h", run("Grow "), run("your business", style))]);

    it("is a words change for one of the site's colors, and a custom value too for any other", () => {
      expect(kinds(plain, colored("color: site-color(color.brand);"))).toEqual([
        "content",
      ]);
      for (const style of [
        "color: #ff0000;",
        "background-color: #ff0000;",
        "color: site-color(color.brand);background-color: red;",
      ]) {
        expect(kinds(plain, colored(style)), style).toEqual([
          "content",
          "customValues",
        ]);
      }
    });

    it("is no custom value for a keyword, or for a style that is no color", () => {
      expect(kinds(plain, colored("color: inherit;"))).toEqual(["content"]);
      expect(kinds(plain, colored("font-size: 20px;"))).toEqual(["content"]);
    });

    it("asks nothing more while the page keeps it, wherever its words go", () => {
      const red = "color: #ff0000;";
      const stored = colored(red);
      // Typed into, split into a block of its own, and taken off.
      expect(
        kinds(stored, page([words("h", run("Grow "), run("all of it", red))]))
      ).toEqual(["content"]);
      expect(
        kinds(
          stored,
          page([
            words("h", run("Grow ")),
            words("i", run("your business", red)),
          ])
        )
      ).toEqual(["content", "structure"]);
      expect(kinds(stored, plain)).toEqual(["content"]);
      // Another color, and the same one as a highlight, are new to the page.
      expect(kinds(stored, colored("color: #00ff00;"))).toContain(
        "customValues"
      );
      expect(kinds(stored, colored("background-color: #ff0000;"))).toContain(
        "customValues"
      );
    });

    it("is one on a placed component's words and on what a binding falls back to", () => {
      const red = words("h", run("Sale", "color: #ff0000;")).props?.text;
      const instance = (
        title: unknown,
        beside: Record<string, unknown> = {}
      ): BlockNode => ({
        id: "c",
        type: COMPONENT_INSTANCE_TYPE,
        version: 1,
        props: { componentId: "card", overrides: { title, ...beside } },
      });
      expect(kinds(page([instance("Sale")]), page([instance(red)]))).toEqual([
        "content",
        "customValues",
      ]);
      // A setting that makes the whole record look like a passage hides none.
      const root = { type: "root", children: [] };
      expect(
        kinds(
          page([instance("Sale", { root })]),
          page([instance(red, { root })])
        )
      ).toEqual(["content", "customValues"]);
      const bound = (fallback: unknown) =>
        page([
          heading("h", {
            bindings: { text: { path: "title", fallback } },
          } as unknown as Partial<BlockNode>),
        ]);
      expect(kinds(bound("Sale"), bound(red))).toEqual([
        "customValues",
        "structure",
      ]);
    });
  });

  it("asks every kind of a change to a component's variants, exposed properties or slots", () => {
    const every = ["code", "content", "customValues", "layout", "structure"];
    const component = (variants: unknown): BlockDocument =>
      ({
        formatVersion: 1,
        kind: "component",
        nodes: [heading("h")],
        variants,
      }) as unknown as BlockDocument;
    expect(
      kinds(
        component({ loud: { label: "Loud", overrides: {} } }),
        component({ loud: { label: "Loud", overrides: { t: "x" } } })
      )
    ).toEqual(every);
  });

  it("judges a structured style value leaf by leaf, so an image's address is never a custom value", () => {
    const stored = page([heading("h")]);
    const background = (value: Record<string, unknown>) =>
      styled({ base: { base: { background: value } } } as BlockNode["styles"]);
    // An image chosen by its address: a leaf that offers no named values.
    expect(kinds(stored, background({ url: "/hero.jpg" }))).toEqual([
      "content",
    ]);
    // A colour typed over it is a custom value; the site's named one is not.
    expect(
      kinds(stored, background({ url: "/hero.jpg", overlay: "#000000" }))
    ).toEqual(["content", "customValues"]);
    expect(
      kinds(
        stored,
        background({ url: "/hero.jpg", overlay: { $token: "color.ink" } })
      )
    ).toEqual(["content"]);
  });

  it("judges a value against the alternative that reads it, so a typed weight or layer is a custom value", () => {
    const stored = page([heading("h")]);
    const style = (value: Record<string, unknown>) =>
      styled({ base: { base: value } } as BlockNode["styles"]);
    // A number typed where the site names its weights and layers.
    expect(kinds(stored, style({ fontWeight: 537 }))).toEqual([
      "content",
      "customValues",
    ]);
    expect(kinds(stored, style({ position: { zIndex: 7 } }))).toContain(
      "customValues"
    );
    // A keyword the property accepts, or the site's named weight, is not.
    expect(kinds(stored, style({ fontWeight: "bold" }))).toEqual(["content"]);
    expect(
      kinds(stored, style({ fontWeight: { $token: "weight.heavy" } }))
    ).toEqual(["content"]);
  });

  it("calls a placed component's slot overridden with nothing a structure change", () => {
    const instance = (slots?: Record<string, BlockNode[]>): BlockNode => ({
      id: "i",
      type: COMPONENT_INSTANCE_TYPE,
      version: 1,
      props: { componentId: "c1" },
      ...(slots === undefined ? {} : { slots }),
    });
    expect(kinds(page([instance()]), page([instance({ tail: [] })]))).toEqual([
      "structure",
    ]);
  });
});
