// @vitest-environment jsdom

/**
 * Design's Spacing tab: Spacing, Radius, Shadows, Content width and Other
 * values as separate groups; the built-in spacing in plain words with its
 * description in the popup; and a preview on every row: a bar as long as
 * the spacing, a corner with the radius, a card wearing the shadow, and the
 * content width against the screen's.
 */
import { defaultSiteTokens, type SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { TokensPanel } from "./tokens-panel";
import { DESIGN_TAB_GROUPS } from "./tokens-studio";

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

const SITE: SiteTokenSet = {
  tokens: [
    ...defaultSiteTokens(),
    { name: "radius.md", kind: "dimension", values: { light: "8px" } },
    {
      name: "shadow.soft",
      kind: "shadow",
      values: { light: "0 1px 2px rgb(0 0 0 / 0.1)" },
    },
  ],
};

function SpacingTab({
  tokens = SITE,
}: {
  tokens?: SiteTokenSet;
}): React.JSX.Element {
  const [set, setSet] = React.useState(tokens);
  const latest = React.useRef(set);
  return (
    <TokensPanel
      tokens={set}
      currentTokens={() => latest.current}
      onChange={next => {
        latest.current = next;
        setSet(next);
      }}
      groups={DESIGN_TAB_GROUPS.spacing}
    />
  );
}

const headings = (): string[] =>
  screen.getAllByRole("heading", { level: 3 }).map(h => h.textContent ?? "");

/** The names listed in one group, by its heading. */
const namesIn = (heading: string): string[] => {
  const region = screen.getByRole("region", { name: heading });
  return [...region.querySelectorAll(".nx-vars__row .nx-vars__name")].map(
    name => name.textContent ?? ""
  );
};

describe("the Spacing tab's groups", () => {
  it("lists Spacing, Spacing steps, Radius, Shadows and Content width, with Other values hidden while empty", () => {
    render(<SpacingTab />);
    expect(headings()).toEqual([
      "Spacing",
      "Spacing steps",
      "Radius",
      "Shadows",
      "Content width",
    ]);
  });

  it("shows Other values once the site has one", () => {
    render(
      <SpacingTab
        tokens={{
          tokens: [
            ...SITE.tokens,
            { name: "size.icon", kind: "dimension", values: { light: "20px" } },
          ],
        }}
      />
    );
    expect(headings().at(-1)).toBe("Other values");
  });

  it("lists a spacing step under Spacing steps, and an empty Spacing steps says so with its add row", () => {
    render(<SpacingTab />);
    const steps = screen.getByRole("region", { name: "Spacing steps" });
    expect(within(steps).getByText("No spacing steps yet.")).toBeDefined();
    expect(
      within(steps).getByRole("button", {
        name: "Add spacing to Spacing steps",
      })
    ).toBeDefined();
    cleanup();
    render(
      <SpacingTab
        tokens={{
          tokens: [
            ...SITE.tokens,
            {
              name: "space.m",
              label: "M",
              kind: "dimension",
              group: "Spacing steps",
              values: { light: "16px" },
            },
          ],
        }}
      />
    );
    expect(namesIn("Spacing steps")).toEqual(["M"]);
    expect(namesIn("Spacing")).not.toContain("M");
  });

  it("adds a spacing from Spacing steps' add row into Spacing steps", async () => {
    render(<SpacingTab />);
    const steps = screen.getByRole("region", { name: "Spacing steps" });
    fireEvent.click(
      within(steps).getByRole("button", {
        name: "Add spacing to Spacing steps",
      })
    );
    await screen.findByRole("dialog", { name: "Edit New spacing" });
    expect(
      document.querySelector(
        '[data-fold="spacing-steps"] [data-variable-key="space.new-spacing"]'
      )
    ).not.toBeNull();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  });

  it("names its two add rows apart, each by the list it adds to", () => {
    // Both read "Add spacing"; Spacing steps' is named for its list too, so
    // assistive technology tells the two apart.
    render(<SpacingTab />);
    const spacing = screen.getByRole("region", { name: "Spacing" });
    const steps = screen.getByRole("region", { name: "Spacing steps" });
    const names = [spacing, steps].map(region =>
      within(region)
        .getAllByRole("button", { name: /^Add spacing/ })
        .map(button => button.getAttribute("aria-label") ?? button.textContent)
    );
    expect(names).toEqual([["Add spacing"], ["Add spacing to Spacing steps"]]);
    // The words drawn stay the same, inside the name.
    expect(
      within(steps).getByRole("button", { name: /^Add spacing/ }).textContent
    ).toBe("Add spacing");
  });

  it("lists the Section padding family flat, in full plain names, with no folder rows", () => {
    render(<SpacingTab />);
    const region = screen.getByRole("region", { name: "Spacing" });
    const names = namesIn("Spacing");
    for (const name of names.filter(n => n.startsWith("Section padding"))) {
      // The whole name, never cut to a shared start such as "Section…".
      expect(name).toMatch(
        /^Section padding(, (compact|roomy))? \((top and bottom|sides)\)$/
      );
    }
    expect(names.filter(n => n.startsWith("Section padding"))).toHaveLength(6);
    // One flat list: every row a value, no row or heading that folds others.
    expect(region.querySelectorAll("ul")).toHaveLength(1);
    expect(
      region.querySelectorAll(
        ".nx-vars__list .nx-vars__group, .nx-vars__list [data-fold]"
      )
    ).toHaveLength(0);
    const items = [...region.querySelectorAll(".nx-vars__list > li")];
    expect(items).toHaveLength(names.length);
    expect(items.every(li => li.querySelector(".nx-vars__row") !== null)).toBe(
      true
    );
  });

  it("puts every built-in spacing and the button paddings under Spacing, in plain words", () => {
    render(<SpacingTab />);
    expect(namesIn("Spacing")).toEqual(
      expect.arrayContaining([
        "Space between blocks",
        "Section padding (top and bottom)",
        "Section padding (sides)",
        "Space between columns",
        "Card padding",
        "Space between paragraphs",
        "Button padding (top and bottom)",
        "Button padding (sides)",
      ])
    );
    expect(namesIn("Radius")).toEqual(["Md"]);
    expect(namesIn("Shadows")).toEqual(["Soft"]);
    expect(namesIn("Content width")).toEqual(["Content width"]);
  });

  it("lists the Section padding presets' variables next to Section padding", () => {
    render(<SpacingTab />);
    const names = namesIn("Spacing");
    const from = names.indexOf("Section padding (top and bottom)");
    expect(names.slice(from, from + 6)).toEqual([
      "Section padding (top and bottom)",
      "Section padding (sides)",
      "Section padding, compact (top and bottom)",
      "Section padding, compact (sides)",
      "Section padding, roomy (top and bottom)",
      "Section padding, roomy (sides)",
    ]);
  });

  it("adds each kind to its own group, and other values to Other values", async () => {
    render(<SpacingTab />);
    fireEvent.click(screen.getByRole("button", { name: "Add radius" }));
    await screen.findByRole("dialog", { name: "Edit New radius" });
    expect(
      document.querySelector(
        '[data-group="radius"] [data-variable-key="radius.new-radius"]'
      )
    ).not.toBeNull();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  });
});

describe("a built-in spacing's description", () => {
  it("is said in its popup", async () => {
    render(<SpacingTab />);
    fireEvent.click(
      screen.getByRole("button", { name: /^Space between blocks,/ })
    );
    const editor = await screen.findByRole("dialog");
    expect(
      within(editor).getByText(
        "The space a container puts between the blocks it holds."
      )
    ).toBeDefined();
  });
});

describe("each row's preview", () => {
  const rowOf = (name: RegExp): HTMLElement => {
    const row = screen.getByRole("button", { name });
    return row;
  };

  /** A drawn part's inline width in px. */
  const px = (row: HTMLElement, part: string): number =>
    Number.parseFloat(
      row.querySelector<HTMLElement>(`.nx-vars__bar-${part}`)?.style.width ?? ""
    );

  it("draws a spacing's bar solid to its smallest and faded to its largest, and says a fluid one's range", () => {
    render(<SpacingTab />);
    // clamp(1rem, 0.875rem + 0.5vw, 1.25rem): 16px, growing to 20px.
    const stack = rowOf(/^Space between blocks,/);
    expect(px(stack, "solid")).toBe(16);
    expect(px(stack, "faded")).toBe(4);
    expect(stack.textContent).toContain("Fluid · 16–20px");
    // A fixed length: a solid bar as long as it is.
    expect(px(rowOf(/^Button padding \(sides\),/), "solid")).toBe(20);
  });

  it("draws a radius as a corner with that radius", () => {
    render(<SpacingTab />);
    const corner = rowOf(/^Md,/).querySelector<HTMLElement>(".nx-vars__corner");
    expect(corner?.style.borderTopLeftRadius).toBe("8px");
  });

  it("draws a shadow as a small card wearing it", () => {
    render(<SpacingTab />);
    const card = rowOf(/^Soft,/).querySelector<HTMLElement>(
      ".nx-vars__shadow-card"
    );
    expect(card?.style.boxShadow).toContain("rgb(0 0 0 / 0.1)");
  });

  it("draws the content width as a bar against the screen's width", () => {
    render(<SpacingTab />);
    // 1152px on the desktop preview's 1280px screen.
    const bar = rowOf(/^Content width,/).querySelector<HTMLElement>(
      ".nx-vars__width-content"
    );
    expect(bar?.style.width).toBe("90%");
  });

  it("says the content width in px", () => {
    render(<SpacingTab />);
    const width = rowOf(/^Content width,/);
    expect(width.querySelector(".nx-vars__chip")?.textContent).toBe("1152px");
  });
});
