// @vitest-environment jsdom

/**
 * The site's fonts in Design's previews: loaded into the builder's own
 * document under names only previews use, from the site's media only, for
 * the families a preview draws, and ending with the builder's own font.
 */
import type { FontFaceDef } from "@nextlyhq/blocks-engine";
import { cleanup, render } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it } from "vitest";

import { FontChoicesContext } from "./font-family-field";
import { CHROME_FALLBACK, panelFontPlan, usePanelFont } from "./panel-fonts";

const BEBAS: FontFaceDef = {
  family: "Bebas Neue",
  src: [{ url: "/api/media/bebas-neue.woff2", format: "woff2" }],
  weight: "400",
};
const INTER: FontFaceDef = {
  family: "Inter",
  src: [{ url: "/api/media/inter.woff2", format: "woff2" }],
  weight: "400",
};
/** A face typed with another site's address, which the page never loads. */
const REMOTE: FontFaceDef = {
  family: "Remote Sans",
  src: [{ url: "https://fonts.gstatic.com/s/remote.woff2", format: "woff2" }],
};

afterEach(() => {
  cleanup();
  document.head.innerHTML = "";
});

/** The previews' stylesheet text, or "" while none is written. */
function sheet(): string {
  return (
    document.head.querySelector("style[data-nx-panel-fonts]")?.textContent ?? ""
  );
}

function Sample({ stack }: { stack: string }): React.JSX.Element {
  const family = usePanelFont(stack);
  return (
    <span data-testid="sample" style={{ fontFamily: family }}>
      Aa
    </span>
  );
}

function withFaces(
  faces: readonly FontFaceDef[],
  children: React.ReactNode
): React.JSX.Element {
  return (
    <FontChoicesContext.Provider value={{ faces, fromCode: [] }}>
      {children}
    </FontChoicesContext.Provider>
  );
}

describe("a preview of a site font", () => {
  it("draws a hosted family by a preview-only name, then the builder's own font", () => {
    const doc = document.implementation.createHTMLDocument("x");
    const plan = panelFontPlan(doc, '"Bebas Neue", sans-serif', [BEBAS]);
    expect(plan.hosted).toHaveLength(1);
    const alias = plan.hosted[0]?.alias ?? "";
    expect(alias).toMatch(/^nx-panel-font-\d+$/);
    expect(plan.stack).toBe(`"${alias}", ${CHROME_FALLBACK}`);
  });

  it("writes the family's faces from the site's media, under its alias only", () => {
    const { getByTestId } = render(
      withFaces([BEBAS, INTER], <Sample stack='"Bebas Neue", sans-serif' />)
    );
    const family = getByTestId("sample").style.fontFamily;
    expect(family).toContain("nx-panel-font-");
    expect(sheet()).toContain('src:url("/api/media/bebas-neue.woff2")');
    // Only what a preview draws: Inter is a site face nothing previews yet.
    expect(sheet()).not.toContain("inter.woff2");
    expect(sheet()).not.toMatch(/font-family:"(Bebas Neue|Inter)"/);
  });

  it("writes nothing before a preview draws", () => {
    render(withFaces([BEBAS, INTER], <span>no previews</span>));
    expect(sheet()).toBe("");
  });

  it("never writes a face from another server", () => {
    const { getByTestId } = render(
      withFaces([REMOTE], <Sample stack='"Remote Sans", serif' />)
    );
    expect(sheet()).not.toContain("gstatic");
    // Not a face the site hosts, so drawn as written: never an alias with
    // nothing behind it.
    expect(getByTestId("sample").style.fontFamily).not.toContain(
      "nx-panel-font-"
    );
  });

  it("leaves the builder's own font alone with a site font named Inter", () => {
    const chrome = document.createElement("button");
    chrome.style.fontFamily = "Inter, system-ui";
    document.body.append(chrome);
    const before = getComputedStyle(chrome).fontFamily;
    render(withFaces([INTER], <Sample stack="Inter, sans-serif" />));
    expect(getComputedStyle(chrome).fontFamily).toBe(before);
    // No face is ever written under a family the builder or site uses.
    expect(sheet()).not.toMatch(/font-family:"Inter"/i);
    expect(sheet()).toMatch(/font-family:"nx-panel-font-\d+"/);
    chrome.remove();
  });

  it("never names an alias after a site font", () => {
    const doc = document.implementation.createHTMLDocument("x");
    const sly: FontFaceDef = { ...BEBAS, family: "nx-panel-font-1" };
    const plan = panelFontPlan(doc, '"Bebas Neue"', [BEBAS, sly]);
    expect(plan.hosted[0]?.alias).not.toBe("nx-panel-font-1");
  });

  it("keeps a font listed before a hosted family first, as the page does", () => {
    const doc = document.implementation.createHTMLDocument("x");
    const plan = panelFontPlan(doc, 'Georgia, "Bebas Neue", serif', [BEBAS]);
    const alias = plan.hosted[0]?.alias ?? "";
    expect(plan.stack).toBe(`Georgia, "${alias}", ${CHROME_FALLBACK}`);
  });

  it("draws a system stack as written, and a stack only the page resolves as the row would", () => {
    const doc = document.implementation.createHTMLDocument("x");
    expect(panelFontPlan(doc, "Georgia, serif", [BEBAS]).stack).toBe(
      "Georgia, serif"
    );
    expect(panelFontPlan(doc, "var(--font-x)", [BEBAS]).stack).toBeUndefined();
  });
});

describe("the previews' sheet", () => {
  it("is written again when something takes it out of the document", () => {
    const first = render(
      withFaces([BEBAS], <Sample stack='"Bebas Neue", sans-serif' />)
    );
    expect(sheet()).toContain("bebas-neue.woff2");
    first.unmount();
    document.head.innerHTML = "";
    render(withFaces([BEBAS], <Sample stack='"Bebas Neue", sans-serif' />));
    expect(sheet()).toContain("bebas-neue.woff2");
  });

  it("writes a face both the page and the site's code list only once", () => {
    render(
      <FontChoicesContext.Provider
        value={{ faces: [BEBAS], fromCode: [BEBAS] }}
      >
        <Sample stack='"Bebas Neue"' />
      </FontChoicesContext.Provider>
    );
    expect(sheet().match(/bebas-neue\.woff2/g)).toHaveLength(1);
  });
});
