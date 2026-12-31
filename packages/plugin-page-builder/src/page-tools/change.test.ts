/**
 * What a coding tool's change makes of a page: what it says is made, and nothing else of the page
 * goes, changes or is given up without a word.
 *
 * What separates it from a plausible broken one: a whole page made from a part of it wipes the rest;
 * an update that writes the props given alone drops the others; one failed change that ends the
 * list hides what is wrong with those after it; and custom CSS left out of what is sent is lost.
 */
import {
  createBlockRegistry,
  type AnyBlockDefinition,
  type BlockDocument,
  type BlockNode,
  DEFAULT_LIMITS,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { changedPage, patternsAsked } from "./change";
import type { ChangeAsked } from "./change-shapes";
import { partOf, startOf } from "./page-parts";
import type { Named } from "./reading-shapes";

const definition = (
  name: string,
  more: Partial<AnyBlockDefinition> = {}
): AnyBlockDefinition => ({
  name,
  version: 1,
  description: `The ${name} block`,
  example: { props: { text: "Words" } },
  props: { text: { type: "text" } },
  render: () => null,
  ...more,
});

const blocks = createBlockRegistry();
blocks.register(
  [
    definition("acme/text", {
      version: 3,
      migrate: { 1: props => props, 2: props => props },
    }),
    definition("acme/box", { slots: { inside: {} }, props: {} }),
  ],
  { source: "acme" }
);

const text = (
  id: string,
  words: string,
  more: Partial<BlockNode> = {}
): BlockNode => ({
  id,
  type: "acme/text",
  version: 3,
  props: { text: words, tone: "calm" },
  ...more,
});

const box = (id: string, inside: BlockNode[]): BlockNode => ({
  id,
  type: "acme/box",
  version: 1,
  props: {},
  slots: { inside },
});

const page = (
  nodes: BlockNode[],
  settings?: BlockDocument["settings"]
): BlockDocument => ({
  formatVersion: 1,
  kind: "page",
  nodes,
  ...(settings === undefined ? {} : { settings }),
});

const PAGE = page([
  text("a", "One"),
  box("b", [text("c", "Two"), text("d", "Three")]),
]);

const make = (
  asked: ChangeAsked,
  before = PAGE,
  patterns = new Map<string, BlockDocument>(),
  shown = before
) =>
  changedPage(before, asked, {
    blocks,
    limits: DEFAULT_LIMITS,
    patterns,
    shown,
  });

const codes = ({ problems }: ReturnType<typeof make>) =>
  problems.map(({ block, code }) => [block, code]);

/** The page's blocks by ID, each with those inside it. */
const outline = (nodes: readonly BlockNode[]): unknown[] =>
  nodes.map(({ id, slots }) =>
    slots === undefined ? id : [id, ...outline(Object.values(slots).flat())]
  );

describe("changes of single blocks", () => {
  it("adds a block with an ID and its version, at the end or where it is told", () => {
    const { document, problems, added } = make({
      changes: [
        {
          kind: "insert",
          block: { type: "acme/text", props: { text: "New" } },
        },
        {
          kind: "insert",
          block: { type: "acme/text", id: "first" },
          at: { index: 0 },
        },
        {
          kind: "insert",
          block: { type: "acme/text", id: "in" },
          at: { in: "b" },
        },
      ],
    });
    expect(problems).toEqual([]);
    const made = document.nodes.at(-1);
    expect(made).toMatchObject({ version: 3, props: { text: "New" } });
    expect(outline(document.nodes)).toEqual([
      "first",
      "a",
      // The one slot of the box, which nobody had to name.
      ["b", "c", "d", "in"],
      made?.id,
    ]);
    expect(added).toEqual([
      { id: made?.id, type: "acme/text" },
      { id: "first", type: "acme/text" },
      { id: "in", type: "acme/text" },
    ]);
  });

  it("changes the props given and leaves the others, and the page as it was where nothing changes", () => {
    const { document } = make({
      changes: [
        {
          kind: "update",
          id: "c",
          props: { text: "Changed" },
          set: { name: "Lead" },
        },
        { kind: "update", id: "d", removeProps: ["tone"] },
      ],
    });
    const [c, d] = document.nodes[1]?.slots?.inside ?? [];
    expect(c).toEqual(text("c", "Changed", { name: "Lead" }));
    expect(d?.props).toEqual({ text: "Three" });

    const same = make({
      changes: [{ kind: "update", id: "a", props: { text: "One" } }],
    });
    expect(same).toEqual({ document: PAGE, problems: [], added: [] });
  });

  it("moves and removes blocks", () => {
    const { document, problems } = make({
      changes: [
        { kind: "move", id: "a", to: { in: "b", slot: "inside", index: 1 } },
        { kind: "move", id: "c", to: { in: "b" } },
        { kind: "remove", id: "d" },
      ],
    });
    expect(problems).toEqual([]);
    expect(outline(document.nodes)).toEqual([["b", "a", "c"]]);
  });

  it("goes on past a change that can't be made, naming each with its block", () => {
    const made = make({
      changes: [
        { kind: "update", id: "gone", props: { text: "x" } },
        { kind: "remove", id: "a" },
        { kind: "insert", block: { type: "acme/text" }, at: { in: "nope" } },
        { kind: "move", id: "b", to: { in: "c" } },
        { kind: "insertPattern", pattern: "p1" },
      ],
    });
    expect(made.problems.map(({ block, path }) => [block, path])).toEqual([
      ["gone", "changes[0]"],
      ["nope", "changes[2]"],
      ["b", "changes[3]"],
      [null, "changes[4]"],
    ]);
    expect(outline(made.document.nodes)).toEqual([["b", "c", "d"]]);
  });

  it("copies a pattern's blocks in under new IDs", () => {
    const asked: ChangeAsked = {
      changes: [
        { kind: "insertPattern", pattern: "p1", at: { index: 0 } },
        { kind: "insertPattern", pattern: "p1" },
      ],
    };
    expect(patternsAsked(asked)).toEqual(["p1"]);
    const pattern: BlockDocument = {
      ...page([text("a", "From the pattern")]),
      kind: "pattern",
    };
    const { document, problems, added } = make(
      asked,
      PAGE,
      new Map([["p1", pattern]])
    );
    expect(problems).toEqual([]);
    expect(document.nodes[0]?.props.text).toBe("From the pattern");
    expect(document.nodes).toHaveLength(4);
    expect(new Set(document.nodes.map(({ id }) => id)).size).toBe(4);
    expect(added).toHaveLength(2);
  });

  it("changes no custom CSS and no lock, and no locked block", () => {
    const before = page([
      text("a", "One", { customCss: "selector { color: red }" }),
      text("l", "Locked", { locked: true }),
    ]);
    const made = make(
      {
        changes: [
          {
            kind: "insert",
            block: { type: "acme/text", id: "n", customCss: "selector {}" },
          },
          {
            kind: "insert",
            block: { type: "acme/text", id: "m", locked: false },
          },
          { kind: "update", id: "l", props: { text: "x" } },
          { kind: "update", id: "a", props: { text: "Two" } },
        ],
      },
      before
    );
    expect(codes(made)).toEqual([
      ["n", "CUSTOM_CSS_IS_A_PERSONS"],
      ["l", "CHANGE_NOT_MADE"],
    ]);
    const [a, l] = made.document.nodes;
    expect(a).toMatchObject({
      props: { text: "Two" },
      customCss: "selector { color: red }",
    });
    expect(l).toEqual(before.nodes[1]);
  });
});

describe("a whole page", () => {
  it("takes the place of the page, new blocks with the old", () => {
    const { document, problems, added } = make({
      page: {
        nodes: [
          { type: "acme/text", props: { text: "Intro" } },
          text("a", "One, said again"),
          { ...PAGE.nodes[1] },
        ] as Record<string, unknown>[],
      },
    });
    expect(problems).toEqual([]);
    expect(document.nodes).toHaveLength(3);
    expect(document.nodes[1]?.props.text).toBe("One, said again");
    expect(added).toEqual([{ id: document.nodes[0]?.id, type: "acme/text" }]);
  });

  it("is refused where it leaves out a block nobody asked to remove, however deep", () => {
    const rest = [
      { ...text("a", "One") },
      {
        id: "b",
        type: "acme/box",
        props: {},
        slots: { inside: [text("c", "Two")] },
      },
    ];
    expect(codes(make({ page: { nodes: rest } }))).toEqual([
      ["d", "BLOCK_LEFT_OUT"],
    ]);
    expect(
      make({ page: { nodes: rest }, removeBlocks: ["d"] }).problems
    ).toEqual([]);
    // One with others in it is named once, and removed with them.
    const [first] = rest;
    expect(codes(make({ page: { nodes: [first ?? {}] } }))).toEqual([
      ["b", "BLOCK_LEFT_OUT"],
    ]);
    expect(
      make({ page: { nodes: [first ?? {}] }, removeBlocks: ["b"] }).problems
    ).toEqual([]);
  });

  it("keeps what isn't shown or can't be changed: custom CSS, page code, locks and settings", () => {
    const settings = {
      customCss: ".menu {}",
      code: { head: "<meta>" },
      seo: { title: ["Menu"] },
    };
    const before = page(
      [text("a", "One", { customCss: "selector {}", locked: true })],
      settings
    );
    const nodes = [{ ...text("a", "One") }];
    expect(make({ page: { nodes } }, before)).toEqual({
      document: before,
      problems: [],
      added: [],
    });
    const given = make(
      { page: { nodes, settings: { seo: { title: ["New"] } } } },
      before
    );
    expect(given.document.settings).toEqual({
      ...settings,
      seo: { title: ["New"] },
    });
    const refused = make(
      {
        page: {
          nodes: [{ ...text("a", "One"), locked: false }],
          settings: { customCss: "", code: { head: "<script>" } },
        },
      },
      before
    );
    expect(codes(refused).toSorted()).toEqual(
      [
        ["a", "LOCK_IS_A_PERSONS"],
        [null, "CUSTOM_CSS_IS_A_PERSONS"],
        [null, "PAGE_CODE_IS_A_PERSONS"],
      ].toSorted()
    );
    expect(refused.document.settings).toEqual(settings);
  });

  it("gives a block no other type where a person locked it or wrote it CSS", () => {
    const kept = [
      { locked: true },
      { customCss: "selector {}" },
      { locked: true, customCss: "selector {}" },
    ];
    for (const more of kept) {
      const before = page([text("a", "One", more)]);
      const nodes = [{ id: "a", type: "acme/box", props: {} }];
      const made = make({ page: { nodes } }, before);
      expect(codes(made), JSON.stringify(more)).toEqual([
        ["a", "TYPE_OF_A_KEPT_BLOCK"],
      ]);
      expect(made.document.nodes[0]).toMatchObject(more);
    }
    // The control: a block with neither may become another.
    const plain = make(
      { page: { nodes: [{ id: "a", type: "acme/box", props: {} }] } },
      page([text("a", "One")])
    );
    expect(plain.problems).toEqual([]);
    expect(plain.document.nodes[0]?.type).toBe("acme/box");
  });

  it("changes the parts of the settings that are given, and takes away what is given as null", () => {
    const before = page([text("a", "One")], {
      seo: { title: ["Menu"] },
      styles: {},
    });
    const nodes = [{ ...text("a", "One") }];
    const settings = (given: Record<string, unknown>) =>
      make({ page: { nodes, settings: given } }, before).document.settings;
    expect(settings({ seo: { title: ["New"] } })).toEqual({
      seo: { title: ["New"] },
      styles: {},
    });
    expect(settings({ seo: null })).toEqual({ styles: {} });
    expect(settings({ seo: null, styles: null })).toBeUndefined();
  });

  it("is refused where a text comes back as a read cut it", () => {
    const long = "word ".repeat(9_000);
    const before = page([text("a", long)]);
    const cut = { ...text("a", startOf(long)) };
    expect(make({ page: { nodes: [cut] } }, before).problems).toMatchObject([
      { block: "a", code: "CUT_TEXT", path: "blocks[a].props.text" },
    ]);
    expect(
      codes(
        make(
          {
            changes: [
              { kind: "update", id: "a", props: { text: startOf(long) } },
            ],
          },
          before
        )
      )
    ).toEqual([["a", "CUT_TEXT"]]);
  });

  it("is refused where a block it has comes without its props, and takes empty ones as said", () => {
    const { props: _props, ...bare } = text("a", "One");
    const before = page([text("a", "One")]);
    for (const props of [undefined, null]) {
      const made = make({ page: { nodes: [{ ...bare, props }] } }, before);
      expect(made.problems).toMatchObject([
        { block: "a", code: "PROPS_LEFT_OUT", path: "blocks[a].props" },
      ]);
    }
    const emptied = make({ page: { nodes: [{ ...bare, props: {} }] } }, before);
    expect(emptied.problems).toEqual([]);
    expect(emptied.document.nodes[0]?.props).toEqual({});
    // A new block has none to lose.
    const added = make(
      { page: { nodes: [{ ...text("a", "One") }, { type: "acme/box" }] } },
      before
    );
    expect(added.problems).toEqual([]);
  });

  it("starts a block anew that becomes another type, which has to say its props", () => {
    const before = page([
      text("a", "One", { name: "Lead", classes: ["c-card"] }),
    ]);
    const as = (more: Record<string, unknown>) =>
      make(
        { page: { nodes: [{ id: "a", type: "acme/box", ...more }] } },
        before
      );
    expect(as({}).problems).toMatchObject([
      { block: "a", code: "PROPS_LEFT_OUT", path: "blocks[a].props" },
    ]);
    const made = as({ props: {}, name: "Box" });
    expect(made.problems).toEqual([]);
    // Nothing of what the text had: its styles and bindings are for its own props.
    expect(made.document.nodes[0]).toEqual({
      id: "a",
      type: "acme/box",
      version: 1,
      props: {},
      name: "Box",
    });
  });

  it("refuses to take custom CSS or a lock away, however that is said", () => {
    const kept = { customCss: "selector {}", locked: true };
    const before = page([text("a", "One", kept)], { customCss: ".menu {}" });
    for (const [customCss, locked] of [
      [null, null],
      ["", false],
    ]) {
      const made = make(
        {
          page: {
            nodes: [{ ...text("a", "One"), customCss, locked }],
            settings: { customCss },
          },
        },
        before
      );
      expect(codes(made).toSorted()).toEqual([
        [null, "CUSTOM_CSS_IS_A_PERSONS"],
        ["a", "CUSTOM_CSS_IS_A_PERSONS"],
        ["a", "LOCK_IS_A_PERSONS"],
      ]);
      expect(made.document).toEqual(before);
    }
    // The control: where there is none, it takes nothing away.
    const plain = page([text("a", "One")]);
    const same = make(
      {
        page: {
          nodes: [{ ...text("a", "One"), customCss: null, locked: null }],
          settings: { customCss: null },
        },
      },
      plain
    );
    expect(same).toEqual({ document: plain, problems: [], added: [] });
  });

  it("keeps each other part of a block that is left out, and takes away one given as null", () => {
    const more: Partial<BlockNode> = {
      name: "Lead",
      classes: ["c-card"],
      visibility: { hideOn: ["phone"] } as BlockNode["visibility"],
      bindings: { text: { path: "title" } } as unknown as BlockNode["bindings"],
    };
    const before = page([text("a", "One", more)]);
    const bare = { id: "a", type: "acme/text", props: { text: "Two" } };
    const node = (given: Record<string, unknown>) => {
      const { document, problems } = make(
        { page: { nodes: [{ ...bare, ...given }] } },
        before
      );
      expect(problems).toEqual([]);
      return document.nodes[0];
    };
    expect(node({})).toEqual({ ...bare, version: 3, ...more });
    const { classes: _classes, ...rest } = more;
    expect(node({ classes: null, styles: null, name: "New" })).toEqual({
      ...bare,
      version: 3,
      ...rest,
      name: "New",
    });
  });

  it("is refused where props a read left out for their size come back as it showed them", () => {
    const rows = Array.from({ length: 900 }, (_, row) => `${row} `.repeat(20));
    const before = page([text("a", "One", { props: { rows }, name: "Lead" })]);
    const [shown] = partOf({ nodes: before.nodes, in: null }).nodes;
    const given = (more: Record<string, unknown>) =>
      codes(make({ page: { nodes: [{ ...shown, ...more }] } }, before));
    expect(given({})).toEqual([["a", "CUT_PART"]]);
    expect(given({ props: undefined })).toEqual([["a", "CUT_PART"]]);
    expect(given({ props: { rows: ["One row"] } })).toEqual([]);

    // Any other part that was left out stays as every part does that isn't given.
    const classes = rows.map((_, at) => `c-${"x".repeat(60)}-${at}`);
    const styled = page([text("a", "One", { classes })]);
    const [plain] = partOf({ nodes: styled.nodes, in: null }).nodes;
    const back = make({ page: { nodes: [{ ...plain }] } }, styled);
    expect(back).toEqual({ document: styled, problems: [], added: [] });
  });

  it("is refused where a cut text comes back in another place or another block", () => {
    const long = (of: string) => `${of} `.repeat(6_000);
    const notes = [long("first"), long("second")];
    const before = page([text("a", "One", { props: { notes } })]);
    const cut = startOf(long("second"));
    const asked: ChangeAsked[] = [
      { changes: [{ kind: "update", id: "a", props: { notes: [cut] } }] },
      { page: { nodes: [{ ...text("a", "One"), props: { notes: [cut] } }] } },
      {
        changes: [
          {
            kind: "insert",
            block: { type: "acme/text", id: "a2", props: { text: cut } },
          },
        ],
      },
    ];
    for (const each of asked) {
      expect(codes(make(each, before)).map(([, code]) => code)).toEqual([
        "CUT_TEXT",
      ]);
    }
  });

  describe("where a read shows the page otherwise than it is stored", () => {
    // A read hook that decorates a text, leaves one out, hides a block and adds one of its own.
    const before = page(
      [
        text("a", "One", { name: "Lead", customCss: "selector {}" }),
        box("b", [text("c", "Two"), text("hidden", "Not shown")]),
      ],
      { seo: { title: ["Menu"] }, styles: {} }
    );
    const shown = page(
      [
        text("a", "One!", { props: { text: "One!" }, name: "LEAD" }),
        box("b", [text("c", "Two!"), text("banner", "By the hook")]),
      ],
      { seo: { title: ["Menu!"] }, styles: {} }
    );
    const seen = (nodes = shown.nodes) => nodes as unknown as Named[];
    const change = (asked: ChangeAsked, stored = before) =>
      make(asked, stored, new Map(), shown);

    it("keeps every untouched value as it is stored, through a change of another", () => {
      const made = change({
        changes: [{ kind: "update", id: "c", props: { text: "New" } }],
      });
      expect(made.problems).toEqual([]);
      expect(made.document.nodes[0]).toEqual(before.nodes[0]);
      expect(made.document.nodes[1]?.slots?.inside).toEqual([
        text("c", "New"),
        text("hidden", "Not shown"),
      ]);
      // Given as it was shown, a value changes nothing.
      expect(
        change({
          changes: [
            {
              kind: "update",
              id: "a",
              props: { text: "One!" },
              set: { name: "LEAD" },
            },
          ],
        }).document
      ).toEqual(before);
    });

    it("puts a value back to what is stored where it was changed before in the same list", () => {
      const back = (text: string) => [
        { kind: "update" as const, id: "a", props: { text: "Else" } },
        { kind: "update" as const, id: "a", props: { text } },
      ];
      expect(change({ changes: back("One!") }).document).toEqual(before);
      expect(make({ changes: back("One") }).document).toEqual(PAGE);
    });

    it("reads a whole page given as it was shown as no change, but for what isn't shown", () => {
      const open = page(
        [before.nodes[0], box("b", [text("c", "Two")])] as BlockNode[],
        before.settings
      );
      const same = change(
        { page: { nodes: seen(), settings: { seo: { title: ["Menu!"] } } } },
        open
      );
      expect(same).toEqual({ document: open, problems: [], added: [] });

      const [a, b] = seen();
      const other = change(
        {
          page: {
            nodes: [{ ...a, props: { text: "One, said again" } }, b ?? {}],
          },
        },
        open
      );
      expect(other.problems).toEqual([]);
      expect(other.document.nodes[0]).toEqual({
        ...open.nodes[0],
        // The tone wasn't shown, so it can't be meant to go.
        props: { text: "One, said again", tone: "calm" },
      });
      expect(other.document.nodes[1]).toEqual(open.nodes[1]);
    });

    it("answers a change of a block that isn't shown as one of an ID that isn't there", () => {
      const asked = (id: string): ChangeAsked[] => [
        { changes: [{ kind: "update", id, props: { text: "x" } }] },
        { changes: [{ kind: "move", id, to: {} }] },
        { changes: [{ kind: "remove", id }] },
        {
          changes: [
            { kind: "insert", block: { type: "acme/box" }, at: { in: id } },
          ],
        },
      ];
      const none = asked("nowhere").map(each => change(each).problems);
      expect(none.flat()).toHaveLength(4);
      expect(asked("hidden").map(each => change(each).problems)).toEqual(
        JSON.parse(JSON.stringify(none).replaceAll("nowhere", "hidden"))
      );
      for (const each of asked("hidden")) {
        expect(change(each).document).toEqual(before);
      }
      // Nor does it go with the block that holds it.
      const gone = change({ changes: [{ kind: "remove", id: "b" }] });
      expect(codes(gone)).toEqual([["b", "HOLDS_BLOCKS_NOT_SHOWN"]]);
      expect(gone.document).toEqual(before);
    });

    it("says of a block the site adds that it isn't stored", () => {
      const made = change({ changes: [{ kind: "remove", id: "banner" }] });
      expect(codes(made)).toEqual([["banner", "BLOCK_OF_THE_SITE"]]);
    });

    it("counts a place by the blocks that are shown", () => {
      const stored = page([
        text("h1", "Hidden"),
        text("a", "One"),
        text("h2", "Hidden"),
        text("b", "Two"),
      ]);
      const seenAs = page([
        text("top", "By the hook"),
        text("a", "One"),
        text("b", "Two"),
      ]);
      const placed = (index: number) => {
        const { document, problems } = make(
          {
            changes: [
              {
                kind: "insert",
                block: { id: "n", type: "acme/box" },
                at: { index },
              },
            ],
          },
          stored,
          new Map(),
          seenAs
        );
        expect(problems).toEqual([]);
        return outline(document.nodes);
      };
      expect(placed(1)).toEqual(["n", "h1", "a", "h2", "b"]);
      expect(placed(2)).toEqual(["h1", "a", "n", "h2", "b"]);
      expect(placed(3)).toEqual(["h1", "a", "h2", "b", "n"]);
      // Past the last one is the end, as in any list.
      expect(placed(9)).toEqual(["h1", "a", "h2", "b", "n"]);
      const moved = make(
        { changes: [{ kind: "move", id: "b", to: { index: 1 } }] },
        stored,
        new Map(),
        seenAs
      );
      expect(outline(moved.document.nodes)).toEqual(["b", "h1", "a", "h2"]);
    });

    describe("and wraps blocks in one of its own", () => {
      const open = page([
        text("a", "One"),
        text("b", "Two"),
        text("c", "Three"),
      ]);
      const wrapped = page([
        box("w", [box("w2", [text("a", "One")]), text("b", "Two")]),
        text("c", "Three"),
      ]);
      const given = (nodes: unknown[]) =>
        make({ page: { nodes: nodes as Named[] } }, open, new Map(), wrapped);

      it("reads the page given as it was shown as no change, and a change in it as that", () => {
        expect(given(wrapped.nodes)).toEqual({
          document: open,
          problems: [],
          added: [],
        });
        const made = given([
          box("w", [box("w2", [text("a", "Changed")]), text("b", "Two")]),
          text("c", "Three"),
        ]);
        expect(made.problems).toEqual([]);
        expect(outline(made.document.nodes)).toEqual(["a", "b", "c"]);
        expect(made.document.nodes[0]?.props.text).toBe("Changed");
      });

      it("still names a block that is left out of it", () => {
        expect(
          codes(given([box("w", [text("b", "Two")]), text("c", "Three")]))
        ).toEqual([["a", "BLOCK_LEFT_OUT"]]);
      });

      it("counts the wrapper as the blocks in it", () => {
        const { document } = make(
          {
            changes: [
              {
                kind: "insert",
                block: { id: "n", type: "acme/box" },
                at: { index: 1 },
              },
            ],
          },
          open,
          new Map(),
          wrapped
        );
        expect(outline(document.nodes)).toEqual(["a", "b", "n", "c"]);
      });
    });

    it("refuses a whole page whose blocks are shown in other places than they are stored in", () => {
      const open = page([text("a", "One"), text("b", "Two")]);
      const turned = page([text("b", "Two"), text("a", "One")]);
      const made = make(
        { page: { nodes: turned.nodes as unknown as Named[] } },
        open,
        new Map(),
        turned
      );
      expect(codes(made)).toEqual([[null, "BLOCKS_SHOWN_ELSEWHERE"]]);
      expect(made.document).toEqual(open);
    });

    it("takes no index where blocks are shown in other places, one of them hidden or not", () => {
      const open = page([
        text("a", "One"),
        text("b", "Two"),
        text("h", "Three"),
      ]);
      const turned = [text("b", "Two"), text("a", "One")];
      for (const nodes of [[...turned, text("h", "Three")], turned]) {
        const placed = (at?: { index: number }) =>
          make(
            {
              changes: [
                {
                  kind: "insert",
                  block: { id: "n", type: "acme/box" },
                  ...(at === undefined ? {} : { at }),
                },
              ],
            },
            open,
            new Map(),
            page(nodes)
          );
        const refused = placed({ index: 1 });
        expect(codes(refused)).toEqual([[null, "BLOCKS_SHOWN_ELSEWHERE"]]);
        expect(refused.document).toEqual(open);
        // The end is one place, however the blocks are shown.
        expect(outline(placed().document.nodes)).toEqual(["a", "b", "h", "n"]);
      }
    });

    it("refuses a whole page where a block isn't shown, and doesn't name it", () => {
      const made = change({ page: { nodes: seen() } });
      expect(codes(made)).toEqual([[null, "BLOCKS_NOT_SHOWN"]]);
      expect(JSON.stringify(made.problems)).not.toMatch(/hidden|acme/);
    });

    it("takes a block the hook added for a new one once it is changed", () => {
      const open = page([box("b", [text("c", "Two")])]);
      const made = change(
        {
          page: {
            nodes: [
              box("b", [text("c", "Two!"), text("banner", "Mine now")]),
            ] as unknown as Named[],
          },
        },
        open
      );
      expect(made.added).toEqual([{ id: "banner", type: "acme/text" }]);
    });
  });

  it("keeps what is no block for the judgement to name", () => {
    const { document } = make({
      page: { nodes: [{ ...text("a", "One") }, {}] },
      removeBlocks: ["b"],
    });
    expect(document.nodes).toHaveLength(2);
    expect(document.nodes[1]).not.toHaveProperty("type");
  });
});
