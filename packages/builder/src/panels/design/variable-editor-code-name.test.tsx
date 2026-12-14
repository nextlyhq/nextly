// @vitest-environment jsdom

/**
 * A variable's "Code name" line in Design: folded away unless the builder's
 * "Show CSS names" preference is on, the same for every kind of variable;
 * and while shown, it reads the site's CSS variable prefix: the default
 * `--site-`, a prefix the site sets, and a new one the moment the site's
 * variables arrive with it.
 */
import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { CssNamesContext } from "../../inspector/css-names-context";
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
});

const BRAND = {
  name: "color.brand",
  kind: "color",
  values: { light: "#1d2b6b" },
} as const;

/** The Design panel, with "Show CSS names" on unless asked otherwise. */
function panel(tokens: SiteTokenSet, cssNames = true) {
  return (
    <CssNamesContext.Provider value={{ shown: cssNames, set: () => {} }}>
      <TokensPanel
        tokens={tokens}
        currentTokens={() => tokens}
        onChange={() => undefined}
      />
    </CssNamesContext.Provider>
  );
}

/** One of each kind of variable the Design panel edits, by its row's name. */
const KINDS: readonly { row: RegExp; tokens: SiteTokenSet["tokens"] }[] = [
  { row: /^Brand/, tokens: [BRAND] },
  {
    row: /^Lead,/,
    tokens: [
      { name: "font-size.lead", kind: "dimension", values: { light: "18px" } },
      { name: "line-height.lead", kind: "number", values: { light: "1.4" } },
    ],
  },
  {
    row: /^Gap,/,
    tokens: [
      { name: "space.gap", kind: "dimension", values: { light: "1rem" } },
    ],
  },
  {
    row: /^Md,/,
    tokens: [
      { name: "radius.md", kind: "dimension", values: { light: "8px" } },
    ],
  },
  {
    row: /^Lift,/,
    tokens: [
      {
        name: "shadow.lift",
        kind: "shadow",
        values: { light: "0 4px 12px rgb(0 0 0 / 0.2)" },
      },
    ],
  },
];

/** The open editor's "Code name" line, as it reads. */
async function codeNameOfBrand(): Promise<string> {
  fireEvent.click(screen.getByRole("button", { name: /^Brand/ }));
  const editor = await screen.findByRole("dialog");
  const line = within(editor).getByText("Code name:").closest("p");
  return line?.textContent ?? "";
}

describe("a variable's code name", () => {
  it("is written under --site- when the site sets no prefix", async () => {
    render(panel({ tokens: [BRAND] }));
    expect(await codeNameOfBrand()).toBe("Code name: --site-color-brand");
  });

  it("is written under the site's prefix", async () => {
    render(panel({ tokens: [BRAND], prefix: "--brand-" }));
    expect(await codeNameOfBrand()).toBe("Code name: --brand-color-brand");
  });

  it("follows a prefix change while the editor is open", async () => {
    const view = render(panel({ tokens: [BRAND] }));
    expect(await codeNameOfBrand()).toBe("Code name: --site-color-brand");
    view.rerender(panel({ tokens: [BRAND], prefix: "--brand-" }));
    const editor = screen.getByRole("dialog");
    expect(
      within(editor).getByText("Code name:").closest("p")?.textContent
    ).toBe("Code name: --brand-color-brand");
  });
});

describe("the code name line follows Show CSS names", () => {
  for (const kind of KINDS) {
    it(`is folded away in ${String(kind.row)}'s editor while it is off`, async () => {
      render(panel({ tokens: kind.tokens }, false));
      fireEvent.click(screen.getByRole("button", { name: kind.row }));
      const editor = await screen.findByRole("dialog");
      expect(within(editor).queryByText("Code name:")).toBeNull();
      expect(
        within(editor).queryByRole("button", { name: "Copy code name" })
      ).toBeNull();
      // Nothing names a line that is not drawn.
      for (const field of within(editor).getAllByRole("textbox")) {
        const described = field.getAttribute("aria-describedby") ?? "";
        for (const id of described.split(" ").filter(Boolean)) {
          expect(editor.ownerDocument.getElementById(id)).not.toBeNull();
        }
      }
    });

    it(`is shown with Copy in ${String(kind.row)}'s editor while it is on`, async () => {
      render(panel({ tokens: kind.tokens }, true));
      fireEvent.click(screen.getByRole("button", { name: kind.row }));
      const editor = await screen.findByRole("dialog");
      expect(within(editor).getByText("Code name:")).toBeTruthy();
      expect(
        within(editor).getByRole("button", { name: "Copy code name" })
      ).toBeTruthy();
    });
  }
});
