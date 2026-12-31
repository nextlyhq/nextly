// @vitest-environment jsdom
import {
  BASE_BREAKPOINT,
  clearBlocks,
  registerBlocks,
  type NamedClass,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { cleanup, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { CanvasInputs } from "../canvas/canvas-inputs";

import {
  guideBreakpoints,
  lookTileInputs,
  StyleGuideBody,
} from "./style-guide-body";
import { guideKit } from "./style-guide-kit";

beforeAll(() => {
  registerBlocks(coreBlocks, { source: "style-guide-body-test" });
});
afterAll(clearBlocks);
afterEach(cleanup);

/** A site with four devices, as a site may define. */
const FOUR_DEVICES = {
  viewport: [
    { id: "base", label: "Desktop" },
    { id: "tablet", label: "Tablet", maxWidth: 1024 },
    { id: "mobile", label: "Mobile", maxWidth: 640 },
    { id: "watch", label: "Watch", maxWidth: 320 },
  ],
  container: [],
};

const HEADLINE = {
  id: "headline",
  slug: "headline",
  label: "Headline",
  role: "text",
  orderIndex: 1,
  styles: { base: { [BASE_BREAKPOINT]: { fontSize: "40px" } } } as NodeStyles,
} as NamedClass;

/** A Button's own look, and Outline carrying the ★ every Button wears. */
const OWN = {
  id: "look:core/button",
  slug: "button",
  label: "Button",
  orderIndex: 2,
  blockType: "core/button",
  own: true,
  styles: { base: { [BASE_BREAKPOINT]: { opacity: 0.4 } } } as NodeStyles,
} as unknown as NamedClass;
const OUTLINE = {
  id: "look:core/button:outline",
  slug: "button-outline",
  label: "Outline",
  orderIndex: 3,
  blockType: "core/button",
  starred: true,
  styles: { base: { [BASE_BREAKPOINT]: { opacity: 0.9 } } } as NodeStyles,
} as NamedClass;

function inputsWith(classes: readonly NamedClass[]): CanvasInputs {
  return {
    document: { formatVersion: 1, kind: "page", nodes: [] },
    siteStyles: { breakpoints: FOUR_DEVICES, classes } as never,
    render: {
      styleContext: { breakpoints: FOUR_DEVICES, namedClasses: classes },
    } as never,
    canvasRoot: document.createElement("div"),
  };
}

describe("the style guide's sections", () => {
  it("lays every text style row out in as many device columns as the site has", () => {
    const inputs = inputsWith([HEADLINE]);
    render(
      <StyleGuideBody
        kit={guideKit(undefined, [HEADLINE], "light")}
        inputs={inputs}
        tokenPrefix={undefined}
      />
    );
    const row = screen
      .getByRole("button", { name: /^Headline:/ })
      .closest(".nx-guide__devices");
    const counted = row?.closest<HTMLElement>("[data-devices]");
    expect(counted?.style.getPropertyValue("--nx-guide-devices")).toBe("4");
  });

  it("reads the site's devices from its sheet where the render inputs carry none", () => {
    const inputs = inputsWith([]);
    expect(guideBreakpoints(inputs)).toBe(FOUR_DEVICES);
    expect(guideBreakpoints({ ...inputs, render: undefined })).toBe(
      FOUR_DEVICES
    );
    expect(
      guideBreakpoints({ ...inputs, render: undefined, siteStyles: false })
    ).toBe(undefined);
  });

  it("draws a block type's own look without the ★ look another style carries", () => {
    const inputs = inputsWith([OWN, OUTLINE]);
    const own = lookTileInputs(inputs, {
      id: OWN.id,
      blockType: "core/button",
      own: true,
      styles: OWN.styles,
    });
    const library = own.siteStyles === false ? [] : own.siteStyles.classes;
    expect(library?.find(entry => entry.id === OUTLINE.id)?.starred).toBe(
      undefined
    );
    // Any other look is drawn from the canvas's inputs as they are.
    expect(
      lookTileInputs(inputs, {
        id: OUTLINE.id,
        blockType: "core/button",
        own: false,
        styles: OUTLINE.styles,
      })
    ).toBe(inputs);
  });

  it("draws every style in a frame of its own, so no tile's rules reach another's", () => {
    const inputs = inputsWith([OWN, OUTLINE]);
    render(
      <StyleGuideBody
        kit={guideKit(undefined, [OWN, OUTLINE], "light")}
        inputs={inputs}
        tokenPrefix={undefined}
      />
    );
    for (const name of [/^Button style Button/, /^Button style Outline/]) {
      const row = screen
        .getByRole("button", { name })
        .closest(".nx-guide__stretch");
      expect(row?.querySelectorAll("iframe")).toHaveLength(1);
    }
  });

  it("draws the Captions row's words in its own look, with a note of where captions show", () => {
    const tokens = { tokens: [], siteText: { caption: { fontSize: "13px" } } };
    render(
      <StyleGuideBody
        kit={guideKit(tokens as never, [], "light")}
        inputs={inputsWith([])}
        tokenPrefix={undefined}
      />
    );
    const item = screen.getByRole("button", { name: /^Captions:/ });
    const sample = item
      .closest(".nx-guide__stretch")
      ?.querySelector<HTMLElement>(".nx-guide__sample");
    expect(sample?.textContent).toContain("Captions");
    // Drawn wearing the row's own look, not Body's.
    expect(sample?.innerHTML).toMatch(/font-size:\s*13px/);
    // The note is an element of its own: not part of the drawn sample, nor
    // of the item's name, and it describes the item.
    const note = screen.getByText("Captions show under pictures");
    expect(sample?.contains(note)).toBe(false);
    expect(item.getAttribute("aria-label")).not.toMatch(/pictures/);
    expect(item.getAttribute("aria-describedby")).toBe(note.id);
    // No other row carries it.
    expect(screen.getAllByText("Captions show under pictures")).toHaveLength(1);
  });

  it("keeps a type size's value as written on hover where its row says it in px", () => {
    const tokens = {
      tokens: [
        {
          name: "font-size.reading",
          label: "Reading",
          kind: "dimension",
          values: { light: "1.125rem" },
        },
        {
          name: "line-height.reading",
          label: "Reading line height",
          kind: "number",
          values: { light: "1.5" },
        },
        {
          name: "font-size.fine-print",
          label: "Fine print",
          kind: "dimension",
          values: { light: "0.875rem" },
        },
        {
          name: "font-size.badge",
          label: "Badge",
          kind: "dimension",
          values: { light: "12px" },
        },
      ],
    };
    render(
      <StyleGuideBody
        kit={guideKit(tokens as never, [], "light")}
        inputs={inputsWith([])}
        tokenPrefix={undefined}
      />
    );
    const value = (name: RegExp) =>
      screen
        .getByRole("button", { name })
        .closest(".nx-guide__row")
        ?.querySelector<HTMLElement>(".nx-guide__value");
    // Paired and alone, a size written in rem reads in px with the rem on
    // hover; one already written as the row says it needs no hover.
    expect(value(/^Reading:/)?.textContent).toBe("18 / 1.5");
    expect(value(/^Reading:/)?.title).toBe("1.125rem");
    expect(value(/^Fine print:/)?.textContent).toBe("14px");
    expect(value(/^Fine print:/)?.title).toBe("0.875rem");
    expect(value(/^Badge:/)?.textContent).toBe("12px");
    expect(value(/^Badge:/)?.hasAttribute("title")).toBe(false);
  });

  it("reads a renamed radius and shadow by the variable they were written under", () => {
    const tokens = {
      tokens: [
        {
          id: "radius.sm",
          name: "radius.soft",
          label: "Soft",
          kind: "dimension",
          values: { light: "6px" },
        },
        {
          id: "shadow.lift",
          name: "shadow.raised",
          label: "Raised",
          kind: "shadow",
          values: { light: "0 2px 4px rgba(0,0,0,0.2)" },
        },
      ],
    };
    render(
      <StyleGuideBody
        kit={guideKit(tokens as never, [], "light")}
        inputs={inputsWith([])}
        tokenPrefix={undefined}
      />
    );
    const radius = screen
      .getByRole("button", { name: /^Soft/ })
      .querySelector<HTMLElement>(".nx-guide__shape");
    expect(radius?.style.borderRadius).toMatch(/radius-sm\)$/);
    const shadow = screen
      .getByRole("button", { name: /^Raised/ })
      .querySelector<HTMLElement>(".nx-guide__shape");
    expect(shadow?.style.boxShadow).toMatch(/shadow-lift\)$/);
  });
});
