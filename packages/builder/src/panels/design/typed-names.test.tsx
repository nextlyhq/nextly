// @vitest-environment jsdom

/**
 * Names an author typed show exactly as typed: a colour group's heading in
 * the Design panel reads "Brand", never "BRAND", and "my Colours" keeps its
 * own capitals. The panel's own small section labels keep their capitals.
 *
 * Case is drawn by the stylesheet, not the text, so these tests put the
 * editor's real stylesheet in the document and read each heading's computed
 * `text-transform`. jsdom applies matching rules in source order and ignores
 * specificity; the rule for typed names is both later and more specific than
 * the heading's own, so the browser and jsdom agree on it.
 *
 * @module typed-names.test
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import { cleanup, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { chromeStylesheetSource } from "../../styles/chrome-stylesheet";

import { TokensPanel } from "./tokens-panel";

afterEach(cleanup);

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => undefined;
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
  const sheet = document.createElement("style");
  sheet.textContent = chromeStylesheetSource(url =>
    readFileSync(fileURLToPath(url), "utf8")
  );
  document.head.append(sheet);
});

const SITE: SiteTokenSet = {
  tokens: [
    {
      name: "color.brand",
      kind: "color",
      group: "Brand",
      values: { light: "#1d2b6b" },
    },
    {
      name: "color.ink",
      kind: "color",
      group: "my Colours",
      values: { light: "#3b3f46" },
    },
    { name: "space.4", kind: "dimension", values: { light: "1rem" } },
  ],
};

/** A heading of the panel, by the words it holds. */
const heading = (words: string): HTMLElement =>
  screen.getByRole("heading", { level: 3, name: new RegExp(`^${words}`) });

const caseOf = (element: HTMLElement): string =>
  window.getComputedStyle(element).textTransform;

describe("the Design panel's group headings", () => {
  it("draw a colour group's name exactly as the author typed it", () => {
    render(
      <TokensPanel
        tokens={SITE}
        currentTokens={() => SITE}
        readOnly={false}
        groups={["colours"]}
        onChange={() => undefined}
      />
    );
    const brand = heading("Brand");
    expect(brand.textContent).toBe("Brand");
    expect(caseOf(brand)).toBe("none");
    const mine = heading("my Colours");
    expect(mine.textContent).toBe("my Colours");
    expect(caseOf(mine)).toBe("none");
  });

  it("keep the capitals of the panel's own section labels", () => {
    render(
      <TokensPanel
        tokens={SITE}
        currentTokens={() => SITE}
        readOnly={false}
        groups={["spacing"]}
        onChange={() => undefined}
      />
    );
    const own = screen.getAllByRole("heading", { level: 3 });
    expect(own.length).toBeGreaterThan(0);
    for (const label of own) expect(caseOf(label)).toBe("uppercase");
  });

  it("keep the capitals of the Colors tab's own heading while no colour has a group", () => {
    // With no colours, the tab heads its empty list with its own label, which
    // is the panel's, not a name an author typed.
    const none: SiteTokenSet = { tokens: [] };
    render(
      <TokensPanel
        tokens={none}
        currentTokens={() => none}
        readOnly={false}
        groups={["colours"]}
        onChange={() => undefined}
      />
    );
    const own = screen.getAllByRole("heading", { level: 3 });
    expect(own.length).toBeGreaterThan(0);
    for (const label of own) expect(caseOf(label)).toBe("uppercase");
  });
});
