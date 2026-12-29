/**
 * What makes `core/accordion` and `core/accordion-item` worth being two blocks.
 *
 * The group delegates to `renderContainer`, so asserting that it draws a `div`
 * would pass equally on a `core/box` and would keep passing if the pair were
 * deleted and aliased. What SEPARATES this pair is the nesting rule's two
 * halves, the native disclosure element the item renders, and the fact that a
 * section's body is a SLOT rather than a string — that last one being the whole
 * reason this is a port rather than a copy of the older repeater block.
 */
import {
  blockPartClassName,
  DISCLOSURE_ICON_CLASS,
  DISCLOSURE_TITLE_CLASS,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";
import { resolvePageStyles } from "../styles";

import { accordion, ACCORDION_BASE_STYLES } from "./accordion";
import {
  accordionItem,
  ACCORDION_BLOCK,
  ACCORDION_ITEM_BLOCK,
  ACCORDION_ITEM_SUPPORTS,
} from "./accordion-item";
import { coreBlocks } from "./index";

/** Render args with only what these blocks read, so a test states its inputs. */
function args(
  props: Record<string, unknown>,
  slot = "BODY",
  stored: unknown[] = [{ id: "c1", type: "core/text", version: 1, props: {} }]
) {
  return {
    props,
    node: {
      id: "n1",
      type: ACCORDION_ITEM_BLOCK,
      version: 1,
      props,
      slots: { children: stored },
    },
    className: "cls",
    // Outside any accordion's render, as a section drawn alone is.
    ctx: {},
    // Required by the render contract; these fixtures declare no parts.
    partClass: (name: string) => `nx-part-${name}`,
    renderSlot: (name: string) => (name === "children" ? slot : null),
  } as never;
}

describe("the accordion pair", () => {
  it("states BOTH halves of the nesting rule", () => {
    // Neither half implies the other: `block.ts` is explicit that a slot naming
    // a type does not confine that type to it, so a group that only declared
    // `allow` would still let a section be dropped at the document root.
    expect(accordion.slots?.children?.allow).toEqual([ACCORDION_ITEM_BLOCK]);
    expect(accordionItem.parent).toEqual([ACCORDION_BLOCK]);
  });

  describe("what a fresh accordion starts with", () => {
    it("declares its three questions by type, never as stored nodes", () => {
      // The declaration names a TYPE and carries no id, which is what lets
      // two accordions on one page expand from it without colliding. What
      // they expand to is `accordion-questions.test.tsx`'s.
      const declared = accordion.slots?.children?.defaultBlock ?? [];
      expect(declared.map(entry => entry.type)).toEqual([
        ACCORDION_ITEM_BLOCK,
        ACCORDION_ITEM_BLOCK,
        ACCORDION_ITEM_BLOCK,
      ]);
      expect(JSON.stringify(declared)).not.toContain('"id"');
    });

    it("gives a question a Text to start, and no allow-list", () => {
      // The child half is unrestricted (a section holds whatever a section
      // holds); it starts with the answer to write over.
      expect(
        accordionItem.slots?.children?.defaultBlock?.map(entry => entry.type)
      ).toEqual(["core/text"]);
      expect(accordionItem.slots?.children?.allow).toBeUndefined();
    });
  });

  it("is registered, parent before child", () => {
    // A resolver built by iterating `coreBlocks` should meet the group first,
    // which is the ordering the columns pair records and this one follows.
    const names = coreBlocks.map(block => block.name);
    expect(names).toContain(ACCORDION_BLOCK);
    expect(names).toContain(ACCORDION_ITEM_BLOCK);
    expect(names.indexOf(ACCORDION_BLOCK)).toBeLessThan(
      names.indexOf(ACCORDION_ITEM_BLOCK)
    );
  });

  it("renders a native <details> whose body comes from the SLOT", () => {
    // The property that separates this from the block it replaces. The older
    // page-builder stored section bodies as strings and ran them through a
    // Markdown pass, so no block could live inside one.
    const out = accordionItem.render?.(args({ title: "T", open: false }));
    const el = out as { type: string; props: Record<string, unknown> };

    expect(el.type).toBe("details");
    expect(el.props.className).toBe("cls nx-part-disclosure");
    // The slot's output is placed as a child, not a prop-derived string, in
    // the body that arranges it, after the summary.
    const [summary, body] = el.props.children as {
      type: string;
      props: { className: string; children: unknown };
    }[];
    expect(summary?.type).toBe("summary");
    expect(body?.type).toBe("div");
    expect(body?.props.className).toBe("nx-part-body");
    expect(body?.props.children).toBe("BODY");
  });

  it("draws no body while the question holds no block, so it is its title alone", () => {
    const out = accordionItem.render?.(
      args({ title: "T", open: false }, "BODY", [])
    );
    const el = out as { props: { children: unknown[] } };
    const drawn = el.props.children.filter(
      child => child !== null && child !== undefined && child !== false
    );
    expect(drawn.map(child => (child as { type: string }).type)).toEqual([
      "summary",
    ]);
  });

  it("honours `open`, so a section can start expanded", () => {
    const closed = accordionItem.render?.(args({ title: "T", open: false }));
    const open = accordionItem.render?.(args({ title: "T", open: true }));

    expect((closed as { props: { open: boolean } }).props.open).toBe(false);
    expect((open as { props: { open: boolean } }).props.open).toBe(true);
  });

  it("survives a stored title that is not a string", () => {
    // Validation asks only that props be an object, so the type states what an
    // author may write and the document states what is stored. A stored object
    // reaching React as a child throws and takes the page with it.
    const out = accordionItem.render?.(args({ title: { a: 1 }, open: false }));

    expect(() => JSON.stringify(out)).not.toThrow();
    expect(JSON.stringify(out)).not.toContain('"a":1');
  });

  it("separates sections with spacing, never a hardcoded divider colour", () => {
    // The spacing is the `space.stack` token, the space every container puts
    // between the blocks it holds.
    //
    // That the reference RESOLVES is proved against a rendered page in
    // `columns.test.tsx`. This asserts what this block declares.
    const declared = JSON.stringify(ACCORDION_BASE_STYLES);

    expect(declared).toContain('"$token":"space.stack"');
    // Must-differ: a raw length would pass the check above if the object
    // carried both, and would stop following the site's own spacing.
    expect(declared).not.toContain("1rem");
    // The older block drew its dividers with `var(--nx-color-border)` — the
    // ADMIN namespace, which this renderer never emits, so that rule resolves
    // to nothing on a published page while looking right in an admin preview.
    expect(declared).not.toContain("--nx-");
    expect(declared).not.toContain("border");
  });

  it("offers `layout`, arranging its blocks in its body rather than the <details>", () => {
    // On the `<details>` a row would set the title beside the body, so the
    // body takes every arranging property from the root, and nothing else.
    expect(ACCORDION_ITEM_SUPPORTS).toHaveProperty("layout", true);
    const parts = accordionItem.parts as Record<
      string,
      { takesFromRoot?: { properties: string[]; whenRootIs: string[] } }
    >;
    const takes = parts.body?.takesFromRoot;
    expect(takes?.whenRootIs).toEqual(["disclosure"]);
    expect(takes?.properties).toEqual(
      expect.arrayContaining([
        "display",
        "flexDirection",
        "flexWrap",
        "justifyContent",
        "alignItems",
        "gap",
        "rowGap",
        "columnGap",
        "gridTemplateColumns",
      ])
    );
    // How the item's own box is sized stays on the item.
    expect(takes?.properties).not.toContain("boxSizing");
    // Every key must be a STYLE CATALOG group — the registry refuses unknown
    // ones, which is what caught `visibility` copied from the older block.
    expect(ACCORDION_ITEM_SUPPORTS).not.toHaveProperty("visibility");
  });
});

/** The title's part class, which carries its typography reset. */
const TITLE_PART = blockPartClassName(ACCORDION_ITEM_BLOCK, "title");

describe("an accordion's titles and icon, on a rendered page", () => {
  /** An accordion of one section, with what the accordion is given. */
  const page = (
    accordionProps: Record<string, unknown>,
    body: unknown[] = []
  ): BlockDocument =>
    ({
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "acc",
          type: ACCORDION_BLOCK,
          version: 1,
          props: { as: "div", contained: false, ...accordionProps },
          slots: {
            children: [
              {
                id: "s1",
                type: ACCORDION_ITEM_BLOCK,
                version: 1,
                props: { title: "What is included?", open: false },
                slots: { children: body },
              },
            ],
          },
        },
      ],
    }) as unknown as BlockDocument;
  const resolver = createBlockResolver([...coreBlocks]);
  const CONTEXT = {
    breakpoints: {
      viewport: [{ id: "base", label: "Desktop" }],
      container: [],
    },
  };
  const markup = (document: BlockDocument): string =>
    renderToStaticMarkup(
      <PageRenderer
        document={document}
        blocks={resolver}
        styles={resolvePageStyles(document, undefined, CONTEXT, resolver)}
      />
    );
  const summaryOf = (html: string): string =>
    /<summary[^>]*>(.*?)<\/summary>/.exec(html)?.[1] ?? "";

  it("draws each title as the heading Titles as names, inside its summary", () => {
    expect(summaryOf(markup(page({ titlesAs: "h3" })))).toBe(
      `<span class="${DISCLOSURE_ICON_CLASS}" aria-hidden="true"></span><h3 class="${DISCLOSURE_TITLE_CLASS} ${TITLE_PART}">What is included?</h3>`
    );
  });

  it("draws a title as text by default, and for a level it does not offer", () => {
    for (const props of [{}, { titlesAs: "h1" }, { titlesAs: "div" }]) {
      expect(summaryOf(markup(page(props)))).toBe(
        `<span class="${DISCLOSURE_ICON_CLASS}" aria-hidden="true"></span><span class="${DISCLOSURE_TITLE_CLASS} ${TITLE_PART}">What is included?</span>`
      );
    }
  });

  it("gives a nested accordion its own titles, not its parent's", () => {
    const nested = {
      id: "inner",
      type: ACCORDION_BLOCK,
      version: 1,
      props: { as: "div", contained: false },
      slots: {
        children: [
          {
            id: "s2",
            type: ACCORDION_ITEM_BLOCK,
            version: 1,
            props: { title: "Inner", open: false },
            slots: { children: [] },
          },
        ],
      },
    };
    const html = markup(page({ titlesAs: "h2" }, [nested]));
    expect(html).toContain(
      `<h2 class="${DISCLOSURE_TITLE_CLASS} ${TITLE_PART}">What is included?</h2>`
    );
    expect(html).toContain(
      `<span class="${DISCLOSURE_TITLE_CLASS} ${TITLE_PART}">Inner</span>`
    );
  });

  it("draws a plus after the title, a minus while open", () => {
    const html = markup(page({}));
    expect(html).toContain(`> details > summary > .${DISCLOSURE_ICON_CLASS}`);
    expect(html).toContain("list-style: none");
    // The plus's upright stroke closed, the minus alone while open.
    expect(html).toContain(encodeURIComponent("M8 3.5v9M3.5 8h9"));
    expect(html).not.toContain("rotate(180deg)");
    expect(html).toContain("margin-inline-start: auto");
  });
});

describe("an accordion's title levels, as offered and as drawn", () => {
  const resolver = createBlockResolver([...coreBlocks]);
  const CONTEXT = {
    breakpoints: {
      viewport: [{ id: "base", label: "Desktop" }],
      container: [],
    },
  };
  const withTitles = (titlesAs: string, itemStyles?: unknown): BlockDocument =>
    ({
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "acc",
          type: ACCORDION_BLOCK,
          version: 1,
          props: { as: "div", contained: false, titlesAs },
          slots: {
            children: [
              {
                id: "s1",
                type: ACCORDION_ITEM_BLOCK,
                version: 1,
                props: { title: "Q", open: false },
                ...(itemStyles === undefined ? {} : { styles: itemStyles }),
                slots: { children: [] },
              },
            ],
          },
        },
      ],
    }) as unknown as BlockDocument;
  const html = (document: BlockDocument) =>
    renderToStaticMarkup(
      <PageRenderer
        document={document}
        blocks={resolver}
        styles={resolvePageStyles(document, undefined, CONTEXT, resolver)}
      />
    );

  it("draws every level the select offers as that element", () => {
    const offered = accordion.props?.titlesAs?.options as string[];
    expect(offered.length).toBeGreaterThan(1);
    for (const level of offered) {
      const tag = level === "text" ? "span" : level;
      expect(html(withTitles(level))).toMatch(
        new RegExp(
          `<${tag} class="[^"]*${DISCLOSURE_TITLE_CLASS}[^"]*">Q</${tag}>`
        )
      );
    }
  });

  it("gives a heading title the section's own typography, not the site's heading look", () => {
    // The site's baseline styles h3 directly; the title resets it after, so
    // the item's weight and size (on <details>) reach it by inheritance.
    const out = html(
      withTitles("h3", {
        base: { base: { fontWeight: 400, fontSize: "1rem" } },
      })
    );
    const baseline = out.indexOf(":where(.nx-pb-page) h3 {");
    const reset = out.search(
      /accordion-item--title\)? \{[^}]*font-weight: inherit/
    );
    expect(baseline).toBeGreaterThan(-1);
    expect(reset).toBeGreaterThan(baseline);
    expect(out).toMatch(/accordion-item--title\)? \{[^}]*font-size: inherit/);
    expect(out).toMatch(
      /accordion-item--title\)? \{[^}]*margin-block-start: 0/
    );
  });
});

describe("a question set to Row, on a published page", () => {
  const resolver = createBlockResolver([...coreBlocks]);
  const CONTEXT = {
    breakpoints: {
      viewport: [{ id: "base", label: "Desktop" }],
      container: [],
    },
  };
  const BODY = blockPartClassName(ACCORDION_ITEM_BLOCK, "body");
  const DISCLOSURE = blockPartClassName(ACCORDION_ITEM_BLOCK, "disclosure");
  const words = (id: string, text: string) => ({
    id,
    type: "core/text",
    version: 1,
    props: { text },
  });
  /** An accordion of one question holding two blocks, styled as given. */
  const page = (itemStyles?: unknown): BlockDocument =>
    ({
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "acc",
          type: ACCORDION_BLOCK,
          version: 1,
          props: {},
          slots: {
            children: [
              {
                id: "q",
                type: ACCORDION_ITEM_BLOCK,
                version: 1,
                props: { title: "Q", open: true },
                ...(itemStyles === undefined ? {} : { styles: itemStyles }),
                slots: { children: [words("a", "Left"), words("b", "Right")] },
              },
            ],
          },
        },
      ],
    }) as unknown as BlockDocument;
  const markup = (document: BlockDocument): string =>
    renderToStaticMarkup(
      <PageRenderer
        document={document}
        blocks={resolver}
        styles={resolvePageStyles(document, undefined, CONTEXT, resolver)}
      />
    );
  const row = { base: { base: { display: "flex", flexDirection: "row" } } };

  it("lays its blocks out in a row in its body, under its title", () => {
    const html = markup(page(row));
    // Both blocks are in the body, which comes after the summary.
    expect(html).toMatch(
      new RegExp(
        `</summary><div class="${BODY}"><p [^>]*>Left</p><p [^>]*>Right</p></div></details>`
      )
    );
    // The row is written on the body, inside the question's <details>.
    expect(html).toMatch(
      new RegExp(
        `\\.${DISCLOSURE} > \\.${BODY} \\{ display: flex; flex-direction: row \\}`
      )
    );
    // The <details> itself is drawn as the browser draws it: its title
    // stays on a line of its own above the row.
    expect(html).toMatch(
      new RegExp(`\\.${DISCLOSURE} \\{ display: revert \\}`)
    );
    // And the blocks in the row keep no flow margin, the first one under
    // the title included: the gap spaces them.
    expect(html).toMatch(
      new RegExp(
        `\\.${DISCLOSURE} > \\.${BODY} > \\* \\+ \\*, [^{]*\\.${DISCLOSURE} > \\* \\+ \\.${BODY} > :first-child\\) \\{ margin-block-start: 0 \\}`
      )
    );
    // Flagged as a row's items, as a Box's blocks in a Row are.
    expect(html).toMatch(
      new RegExp(
        `\\.${DISCLOSURE} > \\.${BODY} > \\* \\{ --nx-sized-item: 1; --nx-column-flow: 0 \\}`
      )
    );
  });

  it("writes no arranging for a question that sets none", () => {
    const html = markup(page());
    expect(html).not.toContain("flex-direction: row");
    expect(html).not.toContain("display: revert");
  });
});
