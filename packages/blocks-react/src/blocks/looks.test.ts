import {
  blockLooks,
  blockOwnLooks,
  checkContrast,
  compilePageCss,
  defaultSiteTokens,
  type BlockDocument,
  type StyleValue,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { sharedStyleInputsId } from "../shared-style-inputs";

import { button } from "./button";
import { card } from "./card";
import { image } from "./image";
import { section } from "./section";

const BREAKPOINTS = {
  viewport: [{ id: "base", label: "Desktop" }],
  container: [],
};

describe("the looks the core blocks ship with", () => {
  const looks = blockLooks([button, image, section]);

  it("are the seeds the site receives, each bound to its block type", () => {
    expect(looks.map(look => [look.blockType, look.slug, look.label])).toEqual([
      ["core/button", "button-secondary", "Secondary"],
      ["core/button", "button-outline", "Outline"],
      ["core/button", "button-text", "Link style"],
      ["core/image", "image-rounded", "Rounded"],
      ["core/image", "image-circle", "Circle"],
      ["core/section", "section-hero", "Hero"],
      ["core/section", "section-dark", "Dark"],
    ]);
  });

  it("each give the block's own look as a class with no edits", () => {
    const own = blockOwnLooks([button, image, section]);
    expect(own.map(look => [look.slug, look.isDefault, look.styles])).toEqual([
      ["button-primary", true, {}],
      ["image-square", true, {}],
      ["section-plain", true, {}],
    ]);
  });

  it("each name the block's own look", () => {
    const own = [button, image, section].map(
      definition =>
        definition.editor?.variations?.find(each => each.isDefault)?.label
    );
    expect(own).toEqual(["Primary", "Square", "Plain"]);
  });

  it.each(looks.map(look => [look.slug, look] as const))(
    "%s compiles with no warning, on the block it belongs to",
    (_slug, look) => {
      const document = {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "n1",
            type: look.blockType,
            version: 1,
            props: {},
            classes: [look.id],
          },
        ],
      } as unknown as BlockDocument;
      const { css, warnings } = compilePageCss(document, {
        breakpoints: BREAKPOINTS,
        namedClasses: [look],
      });
      expect(warnings).toEqual([]);
      // The population: the look's rule is written.
      expect(css).toContain(`.nx-l-${look.slug} {`);
    }
  );
});

describe("a look's binding in a stored sheet's stamp", () => {
  it("moves the stamp, and a class with no binding stamps as before", () => {
    const base = { breakpoints: BREAKPOINTS };
    const plain = { id: "c-x", slug: "x", orderIndex: 0, styles: {} };
    const bound = { ...plain, blockType: "core/button" };
    expect(sharedStyleInputsId({ ...base, namedClasses: [bound] })).not.toBe(
      sharedStyleInputsId({ ...base, namedClasses: [plain] })
    );
  });
});

describe("the stamp over a library at the cap", () => {
  it("moves when a look past the 2,000 shared styles changes", () => {
    const shared = Array.from({ length: 2000 }, (_, index) => ({
      id: `c-${index}`,
      slug: `s${index}`,
      orderIndex: index,
      styles: {},
    }));
    const look = (color: string) => ({
      id: "look:core/button:outline",
      slug: "button-outline",
      orderIndex: 0,
      blockType: "core/button",
      styles: { base: { base: { color } } } as never,
    });
    const id = (color: string) =>
      sharedStyleInputsId({
        breakpoints: BREAKPOINTS,
        namedClasses: [...shared, look(color)],
      });
    expect(id("red")).not.toBe(id("blue"));
  });
});

describe("a Section's Dark look", () => {
  const dark = blockLooks([section]).find(look => look.slug === "section-dark");
  const base = dark?.styles.base?.base as
    | Readonly<Record<string, StyleValue>>
    | undefined;

  /** A site color variable's value in one mode, from the default kit. */
  function valueOf(value: StyleValue | undefined, mode: "light" | "dark") {
    const name =
      typeof value === "object" && value !== null && "$token" in value
        ? value.$token
        : undefined;
    const token = defaultSiteTokens().find(each => each.name === name);
    return token?.values[mode] ?? token?.values.light;
  }

  it("sets the background and the text together, from the site's own variables", () => {
    // The site's Text color as the band, its Background color as the words:
    // every block inside inherits the light text.
    expect(base?.backgroundColor).toEqual({ $token: "color.text" });
    expect(base?.color).toEqual({ $token: "color.background" });
  });

  it.each(["light", "dark"] as const)(
    "keeps a Heading and a Text inside readable in %s preview",
    mode => {
      const text = valueOf(base?.color, mode);
      const ground = valueOf(base?.backgroundColor, mode);
      expect(text).toBeDefined();
      expect(ground).toBeDefined();
      // Body text's 4.5:1, which holds a Heading's 3:1 too.
      expect(
        checkContrast(String(text), String(ground))?.ratio
      ).toBeGreaterThanOrEqual(4.5);
    }
  );

  it("draws a Section wearing it, with a Heading and a Text inside, in its colors", () => {
    if (dark === undefined) throw new Error("no Dark look");
    const document = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "band",
          type: "core/section",
          version: 1,
          props: {},
          classes: [dark.id],
          slots: {
            children: [
              {
                id: "h",
                type: "core/heading",
                version: 1,
                props: { text: "Welcome", level: "h2" },
              },
              {
                id: "t",
                type: "core/text",
                version: 1,
                props: { text: "Words" },
              },
            ],
          },
        },
      ],
    } as unknown as BlockDocument;
    const { css, warnings } = compilePageCss(document, {
      breakpoints: BREAKPOINTS,
      namedClasses: [dark],
    });
    expect(warnings).toEqual([]);
    const rule = css.slice(css.indexOf(`.nx-l-${dark.slug} {`));
    const body = rule.slice(0, rule.indexOf("}"));
    expect(body).toMatch(/background-color:\s*var\(--[^)]*text/);
    expect(body).toMatch(/(^|[;{\s])color:\s*var\(--[^)]*background/);
  });
});

describe("a Card inside a Section wearing Dark", () => {
  const dark = blockLooks([section]).find(look => look.slug === "section-dark");
  const cardBase = (card.baseStyles?.base?.base ?? {}) as Readonly<
    Record<string, StyleValue>
  >;

  /** A site color variable's value in one mode, from the default kit. */
  function valueOf(value: StyleValue | undefined, mode: "light" | "dark") {
    const name =
      typeof value === "object" && value !== null && "$token" in value
        ? value.$token
        : undefined;
    const token = defaultSiteTokens().find(each => each.name === name);
    return token?.values[mode] ?? token?.values.light;
  }

  it("sets its own text color, so the band's light text doesn't reach its surface", () => {
    expect(cardBase.color).toEqual({ $token: "color.text" });
  });

  it.each(["light", "dark"] as const)(
    "keeps its text readable on its own surface in %s mode (AA)",
    mode => {
      const text = valueOf(cardBase.color, mode);
      const surface = valueOf(cardBase.backgroundColor, mode);
      expect(
        checkContrast(String(text), String(surface))?.ratio
      ).toBeGreaterThanOrEqual(4.5);
    }
  );
});
