// @vitest-environment jsdom

/**
 * Design's Spacing tab: Spacing, Radius, Shadows, Widths and Other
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
  waitFor,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { addThrough, fill, openAddForm, press } from "./add-form.fixture";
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

// The row a list draws for one design variable, found by the list's own
// attribute and the variable's key. The key is passed in rather than written
// into the selector, because an attribute ending in "-key" followed by a
// literal quoted value reads to the secret scan as a key being assigned.
function variableRow(list: string, variableKey: string): Element | null {
  return document.querySelector(`${list} [data-variable-key="${variableKey}"]`);
}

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
  groups = DESIGN_TAB_GROUPS.spacing,
  readOnly = false,
  onStored,
}: {
  tokens?: SiteTokenSet;
  groups?: (typeof DESIGN_TAB_GROUPS)["spacing"];
  readOnly?: boolean;
  onStored?: (tokens: SiteTokenSet) => void;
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
        onStored?.(next);
      }}
      groups={groups}
      readOnly={readOnly}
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
  it("lists Spacing, Spacing steps, Radius, Shadows and Widths, with Other values hidden while empty", () => {
    render(<SpacingTab />);
    expect(headings()).toEqual([
      "Spacing",
      "Spacing steps",
      "Radius",
      "Shadows",
      "Widths",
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
    await addThrough(
      within(steps).getByRole("button", {
        name: "Add spacing to Spacing steps",
      }),
      "New spacing",
      "Add spacing",
      { Value: "12" }
    );
    expect(
      variableRow('[data-fold="spacing-steps"]', "space.12-px")
    ).not.toBeNull();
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
        "Default gap",
        "Section padding (top and bottom)",
        "Section padding (sides)",
        "Gap between columns",
        "Card padding",
        "Space between paragraphs",
        "Button padding (top and bottom)",
        "Button padding (sides)",
      ])
    );
    expect(namesIn("Radius")).toEqual(["Md"]);
    expect(namesIn("Shadows")).toEqual(["Soft"]);
    expect(namesIn("Widths")).toEqual(["Content width"]);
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
    await addThrough(
      screen.getByRole("button", { name: "Add radius" }),
      "New radius",
      "Add radius",
      { Value: "12" }
    );
    expect(variableRow('[data-group="radius"]', "radius.12-px")).not.toBeNull();
  });
});

describe("a built-in spacing's description", () => {
  it("is said in its popup", async () => {
    render(<SpacingTab />);
    fireEvent.click(screen.getByRole("button", { name: /^Default gap,/ }));
    const editor = await screen.findByRole("dialog");
    expect(
      within(editor).getByText(
        "The space a container puts between the blocks it holds."
      )
    ).toBeDefined();
  });
});

describe("what a spacing value is for, in its popup", () => {
  /** Open a row's popup. */
  const edit = async (row: RegExp): Promise<HTMLElement> => {
    fireEvent.click(screen.getByRole("button", { name: row }));
    return screen.findByRole("dialog");
  };
  const choiceIn = (editor: HTMLElement): HTMLElement | null =>
    within(editor).queryByRole("radiogroup", { name: "What it's for" });
  /** The choice in force. */
  const chosen = (editor: HTMLElement): string | null | undefined =>
    within(choiceIn(editor)!)
      .getAllByRole("radio")
      .find(radio => radio.getAttribute("aria-checked") === "true")
      ?.textContent;

  it("shows what a value's name says until it is chosen, and Any where it says none", async () => {
    render(<SpacingTab />);
    const editor = await edit(/^Card padding,/);
    expect(
      within(choiceIn(editor)!)
        .getAllByRole("radio")
        .map(radio => radio.textContent)
    ).toEqual(["Any", "Padding", "Margin", "Gap"]);
    expect(chosen(editor)).toBe("Padding");
    cleanup();
    render(<SpacingTab />);
    expect(chosen(await edit(/^Space between paragraphs,/))).toBe("Any");
  });

  it("keeps the choice made, the value's size and name as they were", async () => {
    const onStored = vi.fn();
    render(<SpacingTab onStored={onStored} />);
    const editor = await edit(/^Card padding,/);
    fireEvent.click(within(editor).getByRole("radio", { name: "Gap" }));
    expect(chosen(editor)).toBe("Gap");
    // Said on that value alone: every other one, and the set, as they were.
    expect(onStored.mock.lastCall?.[0]).toEqual({
      ...SITE,
      tokens: SITE.tokens.map(token =>
        token.name === "space.card" ? { ...token, purpose: "gap" } : token
      ),
    });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(chosen(await edit(/^Card padding,/))).toBe("Gap");
  });

  it("stores nothing for pressing the choice already in force", async () => {
    const onStored = vi.fn();
    render(<SpacingTab onStored={onStored} />);
    const editor = await edit(/^Card padding,/);
    fireEvent.click(within(editor).getByRole("radio", { name: "Padding" }));
    expect(onStored).not.toHaveBeenCalled();
  });

  /** The form "+ Add spacing" opens. */
  const addSpacing = (): Promise<HTMLElement> =>
    openAddForm(
      screen.getByRole("button", { name: "Add spacing" }),
      "New spacing"
    );

  it("follows the name typed in the add form, and stores no choice of its own", async () => {
    const onStored = vi.fn<(tokens: SiteTokenSet) => void>();
    render(<SpacingTab onStored={onStored} />);
    const form = await addSpacing();
    expect(chosen(form)).toBe("Any");
    fill(form, "Name", "Hero padding");
    expect(chosen(form)).toBe("Padding");
    fill(form, "Value", "12");
    await press(form, "Add spacing");
    const added = onStored.mock.lastCall?.[0].tokens.find(
      token => token.label === "Hero padding"
    );
    expect(added).toBeDefined();
    expect(added).not.toHaveProperty("purpose");
  });

  it("is stored with the value the add form makes", async () => {
    const onStored = vi.fn<(tokens: SiteTokenSet) => void>();
    render(<SpacingTab onStored={onStored} />);
    const form = await addSpacing();
    fill(form, "Name", "Hero");
    fireEvent.click(within(form).getByRole("radio", { name: "Margin" }));
    expect(onStored).not.toHaveBeenCalled();
    fill(form, "Value", "12");
    await press(form, "Add spacing");
    expect(
      onStored.mock.lastCall?.[0].tokens.find(token => token.label === "Hero")
        ?.purpose
    ).toBe("margin");
  });

  it("leaves what the add form says about its value as it is", async () => {
    render(<SpacingTab />);
    const form = await addSpacing();
    await press(form, "Add spacing");
    expect(within(form).getByText("Type a value first.")).toBeTruthy();
    fireEvent.click(within(form).getByRole("radio", { name: "Gap" }));
    expect(within(form).getByText("Type a value first.")).toBeTruthy();
  });

  it("is not asked by the form for a radius", async () => {
    render(<SpacingTab />);
    const form = await openAddForm(
      screen.getByRole("button", { name: "Add radius" }),
      "New radius"
    );
    expect(choiceIn(form)).toBeNull();
  });

  it("is not asked of a corner, a shadow, or a Button's own padding, which no list offers", async () => {
    for (const row of [/^Md,/, /^Soft,/, /^Button padding \(sides\),/]) {
      render(<SpacingTab />);
      expect(choiceIn(await edit(row)), String(row)).toBeNull();
      cleanup();
    }
  });

  it("is not asked of a color", async () => {
    render(
      <SpacingTab
        tokens={{
          tokens: [
            { name: "color.brand", kind: "color", values: { light: "#369" } },
          ],
        }}
        groups={DESIGN_TAB_GROUPS.colours}
      />
    );
    expect(choiceIn(await edit(/^Brand/))).toBeNull();
  });

  it("can't be changed where the variables are read-only", async () => {
    const onStored = vi.fn();
    render(<SpacingTab readOnly onStored={onStored} />);
    const editor = await edit(/^Card padding,/);
    expect(choiceIn(editor)?.closest("fieldset")?.disabled).toBe(true);
    fireEvent.click(within(editor).getByRole("radio", { name: "Gap" }));
    expect(chosen(editor)).toBe("Padding");
    expect(onStored).not.toHaveBeenCalled();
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
    const stack = rowOf(/^Default gap,/);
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

  it("adds a named width after the others, said to be a width", async () => {
    const onStored = vi.fn<(tokens: SiteTokenSet) => void>();
    render(<SpacingTab onStored={onStored} />);
    const add = (): HTMLElement =>
      within(screen.getByRole("region", { name: "Widths" })).getByRole(
        "button",
        { name: "Add width" }
      );
    const form = await openAddForm(add(), "New width");
    // A width is asked its name and value, not what spacing it is for.
    expect(within(form).queryByText("What it's for")).toBeNull();
    fill(form, "Name", "Wide");
    fill(form, "Value", "1400");
    await press(form, "Add width");
    expect(onStored.mock.lastCall?.[0].tokens.at(-1)).toEqual({
      name: "content.wide",
      label: "Wide",
      kind: "dimension",
      values: { light: "1400px" },
      purpose: "width",
    });
    expect(namesIn("Widths")).toEqual(["Content width", "Wide"]);
  });

  it("names a width by its value where none is typed, and never takes Content width's place", async () => {
    const onStored = vi.fn<(tokens: SiteTokenSet) => void>();
    render(<SpacingTab onStored={onStored} />);
    const add = screen.getByRole("button", { name: "Add width" });
    await addThrough(add, "New width", "Add width", { Value: "900" });
    expect(namesIn("Widths")).toEqual(["Content width", "Width 900 px"]);
    // "Width" would be `content.width`, which is taken.
    await addThrough(
      screen.getByRole("button", { name: "Add width" }),
      "New width",
      "Add width",
      { Name: "Width", Value: "800" }
    );
    const stored = onStored.mock.lastCall?.[0].tokens ?? [];
    expect(stored.at(-1)?.name).toBe("content.width-2");
    expect(
      stored.find(token => token.name === "content.width")?.values.light
    ).toBe("72rem");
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
