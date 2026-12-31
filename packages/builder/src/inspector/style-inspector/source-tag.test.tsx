// @vitest-environment jsdom

/**
 * The tag beside an inherited value: where it comes from in at most three
 * words, the whole source in its tooltip and its accessible name.
 *
 * @module source-tag.test
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  DEFAULT_TOKEN_PREFIX,
  registerBlocks,
  type BlockDocument,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import * as React from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { EditorState } from "../../store/editor-state";
import { CssHint } from "../css-hint";

import { SourceTag } from "./source-tag";
import { StyleInspectorPanel } from "./style-inspector-panel";
import { describeProvenance, sourceWords } from "./style-provenance-indicators";

beforeAll(() => {
  // Radix measures; jsdom provides no observer.
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

afterEach(() => {
  cleanup();
  clearBlocks();
});

const editing = {
  nodeId: "a",
  blockType: "core/heading",
  state: "base" as never,
  breakpoint: BASE_BREAKPOINT,
  labelOf: (id: string) => id,
  sharedStyleName: (slug: string) =>
    ({ eyebrow: "Eyebrow", "section-hero": "Hero" })[slug],
};

/** What the panel says for a value reaching it from `from`. */
function said(from: unknown, entry: Record<string, unknown>) {
  const described = describeProvenance(
    {
      kind: "inherited",
      entry: { state: "base", breakpoint: BASE_BREAKPOINT, ...entry },
      from,
    } as never,
    editing as never,
    undefined,
    DEFAULT_TOKEN_PREFIX
  );
  if (described?.kind !== "inherited") throw new Error("not inherited");
  return { tag: described.source, full: described.full };
}

describe("the source tag's words", () => {
  it("names a type size by its heading and Site text", () => {
    expect(
      said(
        { kind: "element", tag: "h1" },
        { property: "font-size", value: "48px" }
      )
    ).toEqual({
      tag: "H1 · default text",
      full: "Comes from Default text: Heading 1",
    });
  });

  it("says a text style is one, and which in full", () => {
    expect(
      said(
        { kind: "class", id: "t-eyebrow", slug: "eyebrow", role: "text" },
        { property: "font-size", value: "12px" }
      )
    ).toEqual({ tag: "Text style", full: "Comes from text style: Eyebrow" });
  });

  it("names a block style by its name, never its class", () => {
    expect(
      said(
        {
          kind: "class",
          id: "look-hero",
          slug: "section-hero",
          blockType: "core/section",
        },
        { property: "min-height", value: "60vh" }
      )
    ).toEqual({ tag: "Hero style", full: "Comes from Hero block style" });
  });

  it("says a site default, and which setting in full", () => {
    expect(
      said(
        { kind: "blockType", type: "core/section" },
        {
          property: "padding-block-start",
          value: "var(--site-space-section-y)",
        }
      )
    ).toEqual({
      tag: "site default",
      full: "Comes from Site default: Section spacing",
    });
  });

  it("keeps every tag to three words at most", () => {
    const tags = [
      said(
        { kind: "element", tag: "h2" },
        { property: "font-size", value: "1px" }
      ),
      said({ kind: "page" }, { property: "color", value: "#000" }),
      said(
        { kind: "blockType", type: "core/heading" },
        { property: "margin-top", value: "0" }
      ),
      said(
        { kind: "element", tag: "h2" },
        { property: "font-weight", value: "700" }
      ),
    ].map(each => each.tag);
    for (const tag of tags) {
      expect(
        tag.split(/\s+/).filter(word => word !== "·").length
      ).toBeLessThanOrEqual(3);
    }
  });
});

describe("a source tag naming a variable", () => {
  /** The words for a value from `from` that reads the variable `label`. */
  function withVariable(
    from: unknown,
    entry: Record<string, unknown>,
    label: string | undefined
  ) {
    const described = describeProvenance(
      {
        kind: "inherited",
        entry: { state: "base", breakpoint: BASE_BREAKPOINT, ...entry },
        from,
      } as never,
      editing as never,
      undefined,
      DEFAULT_TOKEN_PREFIX
    );
    if (described?.kind !== "inherited") throw new Error("not inherited");
    return sourceWords(described, label);
  }

  it("says only the site over a Site text row, the variable in full", () => {
    expect(
      withVariable(
        { kind: "element", tag: "root" },
        { property: "font-family", value: "var(--site-font-body)" },
        "Body font"
      )
    ).toEqual({
      tag: "site",
      full: expect.stringMatching(/, as the Body font variable$/),
    });
  });

  it("says only the site for a value of the site's own settings", () => {
    // Which setting is the whole source's to say, not the tag's.
    expect(
      withVariable(
        { kind: "element", tag: "h1" },
        { property: "font-size", value: "48px" },
        undefined
      )
    ).toEqual({ tag: "site", full: "Comes from Default text: Heading 1" });
    expect(
      withVariable(
        { kind: "blockType", type: "core/section" },
        {
          property: "padding-block-start",
          value: "var(--site-space-section-y)",
        },
        undefined
      )
    ).toEqual({
      tag: "site",
      full: "Comes from Site default: Section spacing",
    });
  });

  it("says only the site for a variable a block's defaults read", () => {
    // A Divider's line reads the site's border color: the site sets it.
    expect(
      withVariable(
        { kind: "blockType", type: "core/divider" },
        {
          property: "border-block-start-color",
          value: "var(--site-color-border)",
        },
        "Border"
      ).tag
    ).toBe("site");
  });

  it("names no site for a block default that reads no site variable", () => {
    const described = describeProvenance(
      {
        kind: "inherited",
        entry: {
          state: "base",
          breakpoint: BASE_BREAKPOINT,
          property: "border-block-start-color",
          value: "var(--acme-line)",
        },
        from: { kind: "blockType", type: "core/divider" },
      } as never,
      editing as never,
      undefined,
      DEFAULT_TOKEN_PREFIX
    );
    expect(described).toMatchObject({ kind: "inherited", fromSite: false });
  });

  it("names a block style after the variable, said to be a style", () => {
    expect(
      withVariable(
        {
          kind: "class",
          id: "look-hero",
          slug: "section-hero",
          blockType: "core/section",
        },
        { property: "background-color", value: "var(--site-color-surface)" },
        "Surface"
      ).tag
    ).toBe("Surface · Hero style");
  });

  it("names the variable once: not on the tag of a field that names it", () => {
    const hero = {
      kind: "class",
      id: "look-hero",
      slug: "section-hero",
      blockType: "core/section",
    };
    const entry = {
      property: "background-color",
      value: "var(--site-color-surface)",
    };
    const described = describeProvenance(
      {
        kind: "inherited",
        entry: { state: "base", breakpoint: BASE_BREAKPOINT, ...entry },
        from: hero,
      } as never,
      editing as never,
      undefined,
      DEFAULT_TOKEN_PREFIX
    );
    if (described?.kind !== "inherited") throw new Error("not inherited");
    expect(sourceWords(described, "Surface", true)).toEqual({
      tag: "Hero style",
      full: "Comes from Hero block style, as the Surface variable",
    });
    // One of the site's own settings, named in the field: the tag says
    // "site", as it does for a value reading no variable.
    const site = describeProvenance(
      {
        kind: "inherited",
        entry: {
          state: "base",
          breakpoint: BASE_BREAKPOINT,
          property: "font-family",
          value: "var(--site-font-body)",
        },
        from: { kind: "element", tag: "root" },
      } as never,
      editing as never,
      undefined,
      DEFAULT_TOKEN_PREFIX
    );
    if (site?.kind !== "inherited") throw new Error("not inherited");
    expect(sourceWords(site, "Body font", true).tag).toBe("site");
  });
});

describe("a source tag in a state other than Normal", () => {
  const hovering = { ...editing, state: "hover" as never };
  /** The tag for a Normal value reaching a field edited in Hover. */
  function inHover(from: unknown): string {
    const described = describeProvenance(
      {
        kind: "inherited",
        entry: {
          state: "base",
          breakpoint: BASE_BREAKPOINT,
          property: "background-color",
          value: "#123456",
        },
        from,
      } as never,
      hovering as never,
      undefined,
      DEFAULT_TOKEN_PREFIX
    );
    if (described?.kind !== "inherited") throw new Error("not inherited");
    return described.source;
  }

  it("says Normal for the block's own Normal value", () => {
    expect(inHover({ kind: "node", id: "a" })).toBe("Normal");
  });

  it("names another tier as the tier, the state left to the tooltip", () => {
    expect(inHover({ kind: "blockType", type: "core/heading" })).toBe(
      "Block defaults"
    );
    expect(
      inHover({
        kind: "class",
        id: "look-hero",
        slug: "section-hero",
        blockType: "core/section",
      })
    ).toBe("Hero style");
  });
});

describe("the source tag", () => {
  it("shows its few words after from, and is named by the whole source", () => {
    render(
      <SourceTag tag="H1 · site text" full="Comes from Site text: Heading 1" />
    );
    const tag = screen.getByRole("note", {
      name: "Comes from Site text: Heading 1",
    });
    expect(tag.textContent).toBe("from H1 · site text");
  });

  it("says the whole source in its tooltip", async () => {
    render(<SourceTag tag="Hero" full="Comes from Hero block style" />);
    fireEvent.pointerMove(screen.getByRole("note"));
    const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
    expect(tip.textContent).toBe("Comes from Hero block style");
  });

  describe("in a control that says what it writes", () => {
    /** Longer than either tooltip waits, with room for one to close another. */
    const BOTH_WOULD_HAVE_OPENED = 700;

    /** What the tooltips showing say, once each has had its time to open. */
    async function shownAfterPointingAt(element: Element): Promise<string[]> {
      fireEvent.pointerMove(element);
      await act(
        () =>
          new Promise(resolve => setTimeout(resolve, BOTH_WOULD_HAVE_OPENED))
      );
      return screen.queryAllByRole("tooltip").map(tip => tip.textContent ?? "");
    }

    beforeEach(() => {
      render(
        <CssHint writes="font-size: 15px">
          <div data-testid="control">
            <SourceTag tag="Hero" full="Comes from Hero block style" />
          </div>
        </CssHint>
      );
    });

    it("opens its own tooltip alone, which the control's would close", async () => {
      expect(await shownAfterPointingAt(screen.getByRole("note"))).toEqual([
        "Comes from Hero block style",
      ]);
    });

    it("CONTROL: the rest of the control still says what it writes", async () => {
      expect(await shownAfterPointingAt(screen.getByTestId("control"))).toEqual(
        ["font-size: 15px"]
      );
    });
  });
});

describe("a value that comes from a variable", () => {
  const TOKENS: SiteTokenSet = {
    tokens: [
      {
        name: "color.surface",
        label: "Surface",
        kind: "color",
        values: { light: "#f4f4f5" },
      },
    ],
  } as SiteTokenSet;

  /** A Section wearing the Hero block style, which paints its surface. */
  function mountHero(): void {
    registerBlocks(
      [
        {
          name: "core/section",
          version: 1,
          description: "A section.",
          example: { props: {} },
          editor: { label: "Section" },
          props: {},
          supports: { background: true },
          render: () => null,
        },
      ] as never,
      { source: "source-tag-test" }
    );
    const document_ = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "n",
          type: "core/section",
          version: 1,
          props: {},
          classes: ["look-hero"],
        },
      ],
    } as unknown as BlockDocument;
    const editor = {
      document: document_,
      selectedId: "n",
      selection: { ids: ["n"], primary: "n" },
      applyAll: vi.fn(() => document_),
      apply: vi.fn(() => document_),
      select: vi.fn(),
      undo: vi.fn(),
      redo: vi.fn(),
      canUndo: false,
      canRedo: false,
      undoDepth: 0,
      lockRefusalFor: () => undefined,
      composed: () => undefined,
    } as unknown as EditorState;
    render(
      <StyleInspectorPanel
        editor={editor}
        tokens={TOKENS}
        target={{
          kind: "block",
          worn: [
            { id: "look-hero", slug: "section-hero", name: "Hero" } as never,
          ],
        }}
        cascade={
          {
            nodes: document_.nodes,
            entries: [
              {
                origin: {
                  kind: "class",
                  id: "look-hero",
                  slug: "section-hero",
                  blockType: "core/section",
                },
                property: "background-color",
                value: "var(--site-color-surface)",
                state: "base",
                breakpoint: BASE_BREAKPOINT,
              },
            ],
          } as never
        }
      />
    );
    const header = screen.queryByRole("button", { name: /^Background/ });
    if (header !== null && header.getAttribute("aria-expanded") !== "true") {
      fireEvent.click(header);
    }
  }

  it("names a Hero's background by its variable in the field and its source on the tag, never as code", () => {
    mountHero();
    const field = document.querySelector<HTMLElement>(
      '[data-property="backgroundColor"]'
    );
    if (field === null) throw new Error("no Background color");
    const tag = field.querySelector("[data-source-tag]");
    expect(tag?.textContent).toBe("from Hero style");
    expect(field.querySelector("input")?.placeholder).toBe("Surface");
    // With the label, where it is seen: the box has the swatch beside it and
    // the variable's name in it.
    expect(tag?.closest("label")).not.toBeNull();
    expect(field.querySelector(".nx-style-inspector__in-field-tag")).toBeNull();
    expect(tag?.getAttribute("aria-label")).toBe(
      "Comes from Hero block style, as the Surface variable"
    );
    // Painted with the variable's colour, and no CSS anywhere in the row.
    const swatch = field.querySelector<HTMLElement>(
      ".nx-style-inspector__swatch"
    );
    expect(swatch?.style.getPropertyValue("--nx-swatch")).toBe("#f4f4f5");
    expect(field.textContent).not.toContain("var(");
    for (const input of field.querySelectorAll("input")) {
      expect(input.getAttribute("placeholder") ?? "").not.toContain("var(");
    }
  });
});
