/**
 * What the page's Publish names of the design changes waiting: the changes
 * to the shared styles the page draws with, and beside them the changes
 * making the variables those styles name that the live site lacks, which
 * the server refuses the styles without. A variable the live site defines,
 * changed or not, and a new one no style the page draws with names, are left
 * to the site-wide question. Where a changed style the page draws with is
 * its block type's default ★ now, the change taking ★ from the type's live
 * default is named too, since the server refuses a block type two.
 *
 * Each site is kept as the Site Style Single keeps it (`draftedChanges`
 * between the live sections and the edited ones) and read as the editor's
 * fresh read answers it (`settledOf`).
 */
import {
  DEFAULT_LIMITS,
  type BlockDocument,
  type NamedClass,
  type StyleValues,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import {
  draftedChanges,
  NO_DESIGN_CHANGES,
  type DesignSections,
  type EditorSiteStyle,
} from "../../../site-style-drafts";
import { pageWearing } from "../../__tests__/page-style.fixture";

import { settledOf } from "./design-changes";
import { pageStyleChanges } from "./page-style-changes";

const colour = (id: string, light: string) => ({
  id,
  name: `color.${id}`,
  kind: "color",
  values: { light },
});

/** A shared style whose base styles are `values`. */
const style = (id: string, values: StyleValues): NamedClass => ({
  id,
  slug: id,
  label: id,
  orderIndex: 0,
  styles: { base: { base: values } },
});

/** The site with `edited` as its sections and `live` as the live ones. */
function site(live: DesignSections, edited: DesignSections): EditorSiteStyle {
  return {
    ...edited,
    breakpoints: null,
    designChanges: draftedChanges(NO_DESIGN_CHANGES, {
      before: live,
      after: edited,
      by: "ana",
      at: "2026-12-24T08:00:00.000Z",
    }),
  };
}

/** What the page's Publish names for `page`, by key. */
function named(read: EditorSiteStyle, page: BlockDocument) {
  const changes = pageStyleChanges(
    settledOf(read, undefined),
    [page],
    new Map(),
    DEFAULT_LIMITS
  );
  return {
    items: changes.items.map(item => item.key),
    needs: changes.needs.map(item => item.key),
  };
}

/** A text block's look, the type's default ★ where `starred`. */
const look = (
  id: string,
  starred: boolean,
  values: StyleValues = { fontSize: "1rem" },
  blockType = "core/text"
): NamedClass => ({
  ...style(id, values),
  blockType,
  ...(starred ? { starred: true } : {}),
});

/** What the page's Publish names for `page`: the styles, and each need with why. */
function namedWithReasons(read: EditorSiteStyle, page: BlockDocument) {
  const changes = pageStyleChanges(
    settledOf(read, undefined),
    [page],
    new Map(),
    DEFAULT_LIMITS
  );
  return {
    items: changes.items.map(item => item.key),
    needs: changes.needs
      .map(item => [item.key, item.because])
      .sort(([a], [b]) => String(a).localeCompare(String(b))),
  };
}

/** No variables and no fonts, with `classes` as the shared styles. */
const styled = (classes: readonly NamedClass[]): DesignSections => ({
  tokens: null,
  fonts: null,
  classes,
});

describe("a text style the site's text follows", () => {
  const text = (values: StyleValues): NamedClass => ({
    ...style("display", values),
    role: "text",
  });
  const withRow = (
    row: Record<string, unknown> | undefined,
    values: StyleValues
  ): DesignSections => ({
    tokens: {
      tokens: [],
      ...(row === undefined ? {} : { siteText: { h1: row } }),
    },
    fonts: null,
    classes: [text(values)],
  });
  const small = { fontSize: "2rem" };
  const large = { fontSize: "3rem" };

  it("is named though no block wears it, since every page's text takes the row", () => {
    const follows = { textStyle: "display" };
    expect(
      named(
        site(withRow(follows, small), withRow(follows, large)),
        pageWearing()
      )
    ).toEqual({ items: ["style:display"], needs: [] });
  });

  it("is left to the site-wide question where the live row follows none, though the edited one does", () => {
    expect(
      named(
        site(
          withRow({ fontSize: "1rem" }, small),
          withRow({ textStyle: "display" }, large)
        ),
        pageWearing()
      )
    ).toEqual({ items: [], needs: [] });
  });
});

describe("the default ★ a page's changed style takes over", () => {
  // Lead held the text block's ★ live; Large, made since, holds it now.
  const moved = () =>
    site(
      styled([look("lead", true)]),
      styled([look("lead", false), look("large", true, { fontSize: "2rem" })])
    );

  it.each([
    ["by its ★, naming no style", pageWearing()],
    ["by name", pageWearing("large")],
  ])(
    "names the change taking ★ from the live default, beside the style drawn %s",
    (_, page) => {
      expect(namedWithReasons(moved(), page)).toEqual({
        items: ["style:large"],
        needs: [["style:lead", "starred"]],
      });
    }
  );

  it("leaves out another changed look of the type, and a live default of a type it does not take over", () => {
    // Quote is a text look, never ★; Title is the heading block's live ★,
    // changed and still ★. Both changes wait, and the page draws neither.
    const read = site(
      styled([
        look("lead", true),
        look("quote", false),
        look("title", true, { fontSize: "3rem" }, "core/heading"),
      ]),
      styled([
        look("lead", false),
        look("large", true, { fontSize: "2rem" }),
        look("quote", false, { fontSize: "0.9rem" }),
        look("title", true, { fontSize: "3.5rem" }, "core/heading"),
      ])
    );
    expect(namedWithReasons(read, pageWearing())).toEqual({
      items: ["style:large"],
      needs: [["style:lead", "starred"]],
    });
  });

  it("names a new variable the old default's change names, beside it", () => {
    // Lead's change takes its ★ away and colours it with Accent, as new.
    const read = site(
      { tokens: { tokens: [] }, fonts: null, classes: [look("lead", true)] },
      {
        tokens: { tokens: [colour("accent", "#0F766E")] },
        fonts: null,
        classes: [
          look("lead", false, { color: { $token: "accent" } }),
          look("large", true, { fontSize: "2rem" }),
        ],
      }
    );
    expect(namedWithReasons(read, pageWearing())).toEqual({
      items: ["style:large"],
      needs: [
        ["style:lead", "starred"],
        ["token:accent", "variable"],
      ],
    });
  });

  it("names nothing more where the style keeps the ★ it held live", () => {
    // Large was the live default and stays it; Lead, never ★, changed too.
    const read = site(
      styled([look("lead", false), look("large", true)]),
      styled([
        look("lead", false, { fontSize: "0.9rem" }),
        look("large", true, { fontSize: "2rem" }),
      ])
    );
    expect(namedWithReasons(read, pageWearing())).toEqual({
      items: ["style:large"],
      needs: [],
    });
  });
});

describe("the variables a page's changed styles need", () => {
  it("names the new variable a changed style the page wears uses, beside the style", () => {
    const callout = style("callout", { color: { $token: "accent" } });
    const read = site(
      { tokens: { tokens: [] }, fonts: null, classes: [] },
      {
        tokens: { tokens: [colour("accent", "#0F766E")] },
        fonts: null,
        classes: [callout],
      }
    );
    expect(named(read, pageWearing("callout"))).toEqual({
      items: ["style:callout"],
      needs: ["token:accent"],
    });
  });

  it("leaves out a live variable it uses, changed or not, and a new one no style it wears names", () => {
    // Brand is live and changed; Spare is new, named only by a style the
    // page does not wear.
    const callout = style("callout", {
      color: { $token: "brand" },
      borderColor: { $token: "accent" },
    });
    const spareStyle = style("spare-style", { color: { $token: "spare" } });
    const read = site(
      {
        tokens: { tokens: [colour("brand", "#111111")] },
        fonts: null,
        classes: [],
      },
      {
        tokens: {
          tokens: [
            colour("brand", "#222222"),
            colour("accent", "#0F766E"),
            colour("spare", "#333333"),
          ],
        },
        fonts: null,
        classes: [callout, spareStyle],
      }
    );
    expect(named(read, pageWearing("callout"))).toEqual({
      items: ["style:callout"],
      needs: ["token:accent"],
    });
  });

  it("names the new variable a needed one names through var(), and one the style's own CSS names", () => {
    // Lift's shadow names Ink; the style names Lift, and Edge in its own CSS.
    const lift = {
      id: "lift",
      name: "shadow.lift",
      kind: "shadow",
      values: { light: "0 1px 2px var(--site-ink)" },
    };
    const callout = style("callout", {
      boxShadow: { $token: "lift" },
      outline: "1px solid var(--site-edge)",
    });
    const read = site(
      { tokens: { tokens: [] }, fonts: null, classes: [] },
      {
        tokens: {
          tokens: [colour("ink", "#111111"), lift, colour("edge", "#444444")],
        },
        fonts: null,
        classes: [callout],
      }
    );
    const { needs } = named(read, pageWearing("callout"));
    expect([...needs].sort()).toEqual([
      "token:edge",
      "token:ink",
      "token:lift",
    ]);
  });

  it("names no variable for a page wearing no changed style", () => {
    const callout = style("callout", { color: { $token: "accent" } });
    const read = site(
      { tokens: { tokens: [] }, fonts: null, classes: [] },
      {
        tokens: { tokens: [colour("accent", "#0F766E")] },
        fonts: null,
        classes: [callout],
      }
    );
    expect(named(read, pageWearing())).toEqual({ items: [], needs: [] });
  });
});
