// @vitest-environment jsdom

/**
 * The variable pieces on their own, as a field mounts them: the menu a field
 * with no menu of its own draws and its list, the green chip, and Unlink.
 *
 * What the panel does with them, which fields get them and what is stored,
 * is in `style-variables-panel.test.tsx`.
 *
 * @module variable-choice.test
 */
import {
  STYLE_CATALOG,
  defaultSiteTokens,
  type SiteTokenSet,
  type StyleLeaf,
} from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { SiteVariable } from "../../styles/style-colour";
import {
  nameEnds,
  OpenDesignTabContext,
  unlinkedValue,
  VariableChip,
  VariableChoice,
} from "./variable-choice";

afterEach(cleanup);

beforeAll(() => {
  // Radix measures and scrolls; jsdom provides neither.
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

interface CatalogEntry {
  readonly property: string;
  readonly shape: StyleLeaf;
}

const leafOf = (property: string): StyleLeaf => {
  const found = (STYLE_CATALOG as unknown as readonly CatalogEntry[]).find(
    candidate => candidate.property === property
  );
  if (found === undefined) throw new Error(`no catalog entry for ${property}`);
  return found.shape;
};

const FONT_SIZE = leafOf("fontSize");
const OPACITY = leafOf("opacity");
/** A gap, which offers the spacing values. */
const GAP = leafOf("gap");

const TOKENS: SiteTokenSet = {
  tokens: [
    { name: "font-size.display", kind: "dimension", values: { light: "48px" } },
    { name: "font-size.body", kind: "dimension", values: { light: "16px" } },
    { name: "space.sm", kind: "dimension", values: { light: "8px" } },
  ],
};

/** The saved-values button: "◇ 4", named "Saved spacing: 4". */
const trigger = (): HTMLElement =>
  screen.getByRole("button", { name: /^Saved .+: \d+$/ });

describe("the variables menu of a field with no menu of its own", () => {
  it("opens the variables by name, each with its value", () => {
    render(
      <VariableChoice
        leaf={FONT_SIZE}
        tokens={TOKENS}
        current={undefined}
        label="Font size"
        onPick={vi.fn()}
      />
    );
    fireEvent.click(trigger());
    const list = screen.getByRole("listbox", { name: "Variables" });
    expect(
      within(list).getByRole("option", { name: "Display 48px" })
    ).toBeDefined();
    expect(
      within(list).getByRole("option", { name: "Body 16px" })
    ).toBeDefined();
  });

  it("hands back the identity picked, and closes", () => {
    const onPick = vi.fn();
    render(
      <VariableChoice
        leaf={FONT_SIZE}
        tokens={TOKENS}
        current={undefined}
        label="Font size"
        onPick={onPick}
      />
    );
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("option", { name: "Display 48px" }));
    expect(onPick).toHaveBeenCalledWith("font-size.display");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("closes on Escape without picking", () => {
    const onPick = vi.fn();
    render(
      <VariableChoice
        leaf={FONT_SIZE}
        tokens={TOKENS}
        current={undefined}
        label="Font size"
        onPick={onPick}
      />
    );
    fireEvent.click(trigger());
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("marks the variable the field holds", () => {
    render(
      <VariableChoice
        leaf={FONT_SIZE}
        tokens={TOKENS}
        current="font-size.body"
        label="Font size"
        onPick={vi.fn()}
      />
    );
    fireEvent.click(trigger());
    expect(
      screen
        .getByRole("option", { name: "Body 16px" })
        .hasAttribute("data-current")
    ).toBe(true);
  });

  it("draws a type size at its size and a length as a bar scaled to it", () => {
    render(
      <VariableChoice
        leaf={FONT_SIZE}
        tokens={TOKENS}
        current={undefined}
        label="Font size"
        onPick={vi.fn()}
      />
    );
    fireEvent.click(trigger());
    const display = screen.getByRole("option", { name: "Display 48px" });
    // 48px capped to what a row holds; the body size at its own 16px.
    expect(
      (display.querySelector(".nx-variable-choice__name") as HTMLElement).style
        .fontSize
    ).toBe("28px");
    const body = screen.getByRole("option", { name: "Body 16px" });
    expect(
      (body.querySelector(".nx-variable-choice__name") as HTMLElement).style
        .fontSize
    ).toBe("16px");
  });

  it("draws a length as a bar scaled to it, capped", () => {
    render(
      <VariableChoice
        leaf={GAP}
        tokens={TOKENS}
        current={undefined}
        label="Gap"
        onPick={vi.fn()}
      />
    );
    fireEvent.click(trigger());
    const bar = screen
      .getByRole("option", { name: "Sm 8px" })
      .querySelector(".nx-variable-choice__bar") as HTMLElement;
    expect(bar.style.inlineSize).toBe("8px");
    cleanup();
    // A content width, on the field it is offered on.
    render(
      <VariableChoice
        leaf={leafOf("width")}
        tokens={TOKENS}
        current={undefined}
        label="Width"
        onPick={vi.fn()}
      />
    );
    fireEvent.click(trigger());
    const wide = screen
      // In px and as its share of the screen, as the Design panel has it.
      .getByRole("option", { name: "Content width 1152px" })
      .querySelector(".nx-variable-choice__bar") as HTMLElement;
    expect(wide.style.inlineSize).toBe("58px");
  });

  it("opens on the first row drawn, and the arrows follow the drawn order", () => {
    // A gap's own values first, then those for any use, so the order drawn
    // is not the order the site lists them in.
    render(
      <VariableChoice
        leaf={GAP}
        tokens={TOKENS}
        current={undefined}
        label="Gap"
        onPick={vi.fn()}
      />
    );
    fireEvent.click(trigger());
    const drawn = screen
      .getAllByRole("option")
      .map(option => option.textContent ?? "");
    expect(drawn[0]).toMatch(/^Default gap/);
    expect(drawn[1]).toMatch(/^Gap between columns/);
    expect(drawn.slice(2)).toContain("Sm 8px");
    const selected = (): string | null =>
      screen
        .getAllByRole("option")
        .find(option => option.getAttribute("aria-selected") === "true")
        ?.textContent ?? null;
    expect(selected()).toBe(drawn[0]);
    const list = screen.getByRole("listbox", { name: "Variables" });
    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(selected()).toBe(drawn[1]);
    fireEvent.keyDown(list, { key: "End" });
    expect(selected()).toBe(drawn.at(-1));
    fireEvent.keyDown(list, { key: "ArrowUp" });
    expect(selected()).toBe(drawn.at(-2));
  });

  it("opens on the variable the field holds, wherever it is drawn", () => {
    render(
      <VariableChoice
        leaf={GAP}
        tokens={TOKENS}
        current="space.sm"
        label="Gap"
        onPick={vi.fn()}
      />
    );
    fireEvent.click(trigger());
    expect(
      screen
        .getByRole("option", { name: "Sm 8px" })
        .getAttribute("aria-selected")
    ).toBe("true");
  });

  it("is a ◇ with how many saved values fit, named for what they are", () => {
    render(
      <VariableChoice
        leaf={FONT_SIZE}
        tokens={TOKENS}
        current={undefined}
        label="Font size"
        onPick={vi.fn()}
      />
    );
    const menu = trigger();
    // Its text is the count; the ◇ is drawn by its style.
    const count = /^(\d+)$/.exec(menu.textContent ?? "")?.[1];
    expect(count).toBeDefined();
    expect(menu.getAttribute("aria-label")).toBe(
      `Saved type sizes: ${String(count)}`
    );
    // An icon is never the ◇: it is the button's own words.
    expect(menu.querySelector(".lucide-diamond")).toBeNull();
    // Always drawn as it is: nothing marks it to be hidden until hover.
    expect(menu.className).toBe("nx-variable-menu nx-saved-values");
    // The count is the list's.
    fireEvent.click(menu);
    expect(
      within(screen.getByRole("listbox", { name: "Variables" })).getAllByRole(
        "option"
      )
    ).toHaveLength(Number(count));
  });

  it("holds its visible text within its name, so one spoken by what is seen is found", () => {
    render(
      <VariableChoice
        leaf={FONT_SIZE}
        tokens={TOKENS}
        current={undefined}
        label="Font size"
        onPick={vi.fn()}
      />
    );
    const menu = trigger();
    const visible = (menu.textContent ?? "").trim();
    expect(visible).not.toBe("");
    // A bracketed part of a name is passed over when what is seen is
    // matched to what is said (axe drops it too), so the count stands
    // as a word of the name outside any brackets.
    const words = (menu.getAttribute("aria-label") ?? "")
      .replace(/\([^()]*\)/g, "")
      .split(/[^\p{L}\p{N}]+/u);
    expect(words).toContain(visible);
  });

  it("is described by the field it fills, so like buttons are told apart", () => {
    // Four padding sides' buttons share their name, "Saved spacing: n".
    render(
      <VariableChoice
        leaf={GAP}
        tokens={TOKENS}
        current={undefined}
        label="Row gap"
        onPick={vi.fn()}
      />
    );
    const id = trigger().getAttribute("aria-describedby");
    expect(id === null ? null : document.getElementById(id)?.textContent).toBe(
      "Row gap"
    );
  });

  it("is not drawn where no saved value fits the field", () => {
    const { container } = render(
      <VariableChoice
        leaf={leafOf("letterSpacing")}
        tokens={TOKENS}
        current={undefined}
        label="Letter spacing"
        onPick={vi.fn()}
      />
    );
    expect(container.innerHTML).toBe("");
  });

  it("ends the list with the way to Design's tab the values are kept on", () => {
    const open = vi.fn();
    render(
      <OpenDesignTabContext.Provider value={open}>
        <VariableChoice
          leaf={GAP}
          tokens={TOKENS}
          current={undefined}
          label="Gap"
          onPick={vi.fn()}
        />
      </OpenDesignTabContext.Provider>
    );
    fireEvent.click(trigger());
    fireEvent.click(
      screen.getByRole("button", { name: "Manage in Design › Spacing" })
    );
    expect(open).toHaveBeenCalledWith("spacing");
    // The list closes as Design opens.
    expect(screen.queryByRole("listbox", { name: "Variables" })).toBeNull();
  });

  it("searches once the list is long", () => {
    const many: SiteTokenSet = {
      tokens: Array.from({ length: 9 }, (_, at) => ({
        name: `space.step-${String(at)}`,
        kind: "dimension" as const,
        values: { light: `${String(at * 4)}px` },
      })),
    };
    render(
      <VariableChoice
        leaf={GAP}
        tokens={many}
        current={undefined}
        label="Gap"
        onPick={vi.fn()}
      />
    );
    fireEvent.click(trigger());
    const search = screen.getByRole("combobox", { name: "Search variables" });
    fireEvent.change(search, { target: { value: "step 3" } });
    expect(
      screen.getAllByRole("option").map(option => option.textContent)
    ).toEqual(["Step 3 12px"]);
  });

  it("draws nothing where the site has no variable the field takes", () => {
    // Opacity takes a number variable, and the site has none.
    const { container } = render(
      <VariableChoice
        leaf={OPACITY}
        tokens={TOKENS}
        current={undefined}
        label="Opacity"
        onPick={vi.fn()}
      />
    );
    expect(container.innerHTML).toBe("");
  });

  it("draws nothing where the host supplied no variables", () => {
    const { container } = render(
      <VariableChoice
        leaf={FONT_SIZE}
        tokens={undefined}
        current={undefined}
        label="Font size"
        onPick={vi.fn()}
      />
    );
    expect(container.innerHTML).toBe("");
  });
});

describe("a gap's values, by what each is for", () => {
  const SHOW_ALL = "Show all spacing values…";

  /** The site's values with each spacing value saying one use. */
  const saying = (purpose: "padding" | "any"): SiteTokenSet => ({
    tokens: [...defaultSiteTokens(), ...TOKENS.tokens].map(token =>
      token.name.startsWith("space.") ? { ...token, purpose } : token
    ),
  });

  /** Open the gap's list, holding `current`. */
  const open = (
    current?: string,
    tokens: SiteTokenSet = TOKENS,
    onPick = vi.fn()
  ) => {
    render(
      <VariableChoice
        leaf={GAP}
        tokens={tokens}
        current={current}
        label="Gap"
        onPick={onPick}
      />
    );
    fireEvent.click(trigger());
    return onPick;
  };

  const listed = (): string[] =>
    screen.getAllByRole("option").map(option => option.textContent ?? "");
  const lists = (name: string): boolean =>
    listed().some(text => text.startsWith(name));

  it("lists the gaps and the values for any, then the way to the rest", () => {
    open();
    expect(lists("Default gap")).toBe(true);
    expect(lists("Space between paragraphs")).toBe(true);
    expect(lists("Card padding")).toBe(false);
    expect(lists("Section padding")).toBe(false);
    expect(listed().at(-1)).toBe(SHOW_ALL);
    // No headings: the last row says what is left out.
    expect(screen.queryByText("Suggested")).toBeNull();
    expect(screen.queryByText("More")).toBeNull();
  });

  it("counts on its button what the list first shows", () => {
    open();
    expect(trigger().textContent).toBe(String(listed().length - 1));
  });

  it("adds the rest to the open list, moving onto the first of them", () => {
    const onPick = open();
    const before = listed().slice(0, -1);
    fireEvent.click(screen.getByRole("option", { name: SHOW_ALL }));
    expect(onPick).not.toHaveBeenCalled();
    const after = listed();
    expect(after).not.toContain(SHOW_ALL);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(lists("Card padding")).toBe(true);
    const options = screen.getAllByRole("option");
    expect(options[before.length]?.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("option", { name: /^Card padding/ }));
    expect(onPick).toHaveBeenCalledWith("space.card");
  });

  it("is reached and opened by the keyboard, and says what it does", () => {
    open();
    const keys = screen.getByRole("listbox", { name: "Variables" });
    fireEvent.keyDown(keys, { key: "End" });
    const row = screen.getByRole("option", { name: SHOW_ALL });
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(
      document.getElementById(row.getAttribute("aria-describedby") ?? "")
        ?.textContent
    ).toBe("Adds the other spacing values to this list.");
    fireEvent.keyDown(keys, { key: "Enter" });
    expect(lists("Card padding")).toBe(true);
  });

  it("starts short each time it opens", () => {
    open();
    fireEvent.click(screen.getByRole("option", { name: SHOW_ALL }));
    expect(lists("Card padding")).toBe(true);
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.click(trigger());
    expect(lists("Card padding")).toBe(false);
    expect(listed().at(-1)).toBe(SHOW_ALL);
  });

  it("keeps the value the gap holds in its list, marked, whatever it is for", () => {
    open("space.card");
    expect(
      screen
        .getByRole("option", { name: /^Card padding/ })
        .hasAttribute("data-current")
    ).toBe(true);
    // Only the one held.
    expect(lists("Section padding")).toBe(false);
    expect(listed().at(-1)).toBe(SHOW_ALL);
  });

  it("finds a value left out by searching for it", () => {
    open();
    fireEvent.change(
      screen.getByRole("combobox", { name: "Search variables" }),
      { target: { value: "card" } }
    );
    expect(listed()).toHaveLength(1);
    expect(lists("Card padding")).toBe(true);
  });

  it("has no way to the rest where nothing is left out", () => {
    open(undefined, saying("any"));
    expect(listed()).not.toContain(SHOW_ALL);
    expect(lists("Card padding")).toBe(true);
    expect(trigger().textContent).toBe(String(listed().length));
  });

  it("lists every value at once where none is for a gap", () => {
    open(undefined, saying("padding"));
    expect(listed()).not.toContain(SHOW_ALL);
    expect(lists("Default gap")).toBe(true);
    expect(trigger().textContent).toBe(String(listed().length));
  });
});

/** The tooltip a control's keyboard focus opens, as the builder's tooltips do. */
async function tooltipOf(control: HTMLElement): Promise<string> {
  fireEvent.keyDown(document.body, { key: "Tab" });
  act(() => control.focus());
  const tips = await screen.findAllByRole("tooltip");
  return tips[0]?.textContent ?? "";
}

/** A spacing step named "XL", on a site with the engine's default prefix. */
const XL: SiteTokenSet = {
  tokens: [
    {
      name: "space.xl",
      label: "XL",
      kind: "dimension",
      values: { light: "64px" },
    },
    { name: "space.sm", kind: "dimension", values: { light: "8px" } },
  ],
};

describe("the chip a held variable shows", () => {
  it("names the variable in green, with its value, and no ◇ or ✕", () => {
    render(
      <VariableChip
        leaf={FONT_SIZE}
        tokens={TOKENS}
        identity="font-size.display"
        label="Font size"
        onPick={vi.fn()}
        onUnlink={vi.fn()}
      />
    );
    const chip = screen.getByRole("group", { name: "Font size" });
    // A type size reads as its name and pair.
    expect(chip.textContent).toBe("Display · 48");
    // Green is the chip's class, which the stylesheet paints: see
    // variable-choice-styles.test.
    expect(chip.classList.contains("nx-variable-chip")).toBe(true);
    expect(chip.querySelector(".lucide-diamond, .lucide-x")).toBeNull();
    expect(
      within(chip).queryByRole("button", { name: "Clear Font size" })
    ).toBeNull();
  });

  it("says what the variable is in its tooltip: kind, name, value and CSS name", async () => {
    render(
      <VariableChip
        leaf={GAP}
        tokens={XL}
        identity="space.xl"
        label="Gap"
        onPick={vi.fn()}
        onUnlink={vi.fn()}
      />
    );
    const name = screen.getByRole("button", {
      name: "Variables for Gap: XL",
    });
    expect(await tooltipOf(name)).toBe(
      "Spacing variable XL · 64px · --site-space-xl"
    );
    // A tooltip, never a title.
    expect(screen.getByRole("group").getAttribute("title")).toBeNull();
    expect(name.getAttribute("title")).toBeNull();
  });

  it("names the CSS property with the site's own prefix", async () => {
    render(
      <VariableChip
        leaf={GAP}
        tokens={{ ...XL, prefix: "--acme-" }}
        identity="space.xl"
        label="Gap"
        onPick={vi.fn()}
        onUnlink={vi.fn()}
      />
    );
    expect(
      await tooltipOf(
        screen.getByRole("button", { name: "Variables for Gap: XL" })
      )
    ).toBe("Spacing variable XL · 64px · --acme-space-xl");
  });

  it("unlinks to the variable's value, once", () => {
    const onUnlink = vi.fn();
    render(
      <VariableChip
        leaf={GAP}
        tokens={XL}
        identity="space.xl"
        label="Gap"
        onPick={vi.fn()}
        onUnlink={onUnlink}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Unlink Gap" }));
    expect(onUnlink.mock.calls).toEqual([["64px"]]);
  });

  it("unlinks a scaled reference to the value it draws", () => {
    const onUnlink = vi.fn();
    render(
      <VariableChip
        leaf={GAP}
        tokens={XL}
        identity="space.xl"
        times={0.75}
        label="Gap"
        onPick={vi.fn()}
        onUnlink={onUnlink}
      />
    );
    expect(screen.getByRole("group").textContent).toContain("XL × 0.75");
    fireEvent.click(screen.getByRole("button", { name: "Unlink Gap" }));
    expect(onUnlink.mock.calls).toEqual([["48px"]]);
  });

  it("chooses another variable from its name", () => {
    const onPick = vi.fn();
    render(
      <VariableChip
        leaf={GAP}
        tokens={XL}
        identity="space.xl"
        label="Gap"
        onPick={onPick}
        onUnlink={vi.fn()}
      />
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Variables for Gap: XL" })
    );
    expect(
      screen
        .getByRole("option", { name: "XL 64px" })
        .hasAttribute("data-current")
    ).toBe(true);
    fireEvent.click(screen.getByRole("option", { name: "Sm 8px" }));
    expect(onPick).toHaveBeenCalledWith("space.sm");
  });

  it("shows the stored identity for a variable the site no longer has, with nothing to unlink to", () => {
    render(
      <VariableChip
        leaf={FONT_SIZE}
        tokens={TOKENS}
        identity="font-size.gone"
        label="Font size"
        onPick={vi.fn()}
        onUnlink={vi.fn()}
      />
    );
    const chip = screen.getByRole("group");
    expect(chip.textContent).toBe("font-size.gone");
    expect(within(chip).queryByRole("button", { name: /^Unlink/ })).toBeNull();
  });
});

describe("the value Unlink keeps", () => {
  const variable = (
    value: string,
    kind: SiteVariable["kind"] = "dimension"
  ): SiteVariable => ({
    identity: "v",
    name: "v",
    label: "V",
    kind,
    value,
    pair: { light: undefined, dark: undefined },
    swatch: undefined,
  });

  it.each([
    ["64px", undefined, "64px"],
    ["16px", 0.75, "12px"],
    ["1.5rem", 2, "3rem"],
    ["0.1rem", 3, "0.3rem"],
    ["clamp(1rem, 4vw, 3rem)", 0.5, "calc(clamp(1rem, 4vw, 3rem) * 0.5)"],
  ] as const)("keeps %s × %s as %s", (value, times, kept) => {
    expect(unlinkedValue(variable(value), times)).toBe(kept);
  });

  it("keeps a number variable as a number", () => {
    expect(unlinkedValue(variable("700", "number"))).toBe(700);
  });

  it("keeps a numeric weight as a number, and a weight keyword as written", () => {
    // A weight is stored as a number, its words as keywords: "700" written
    // as a string is a keyword no weight has, and the write would be refused.
    expect(unlinkedValue(variable("700", "fontWeight"))).toBe(700);
    expect(unlinkedValue(variable("bold", "fontWeight"))).toBe("bold");
  });
});

describe("a fluid variable in the list and on the chip", () => {
  const FLUID: SiteTokenSet = {
    tokens: [
      {
        name: "space.gutter-fluid",
        kind: "dimension",
        // Said to be for gaps: by its name it is a padding, which a gap's
        // list leaves out until asked.
        purpose: "gap",
        values: { light: "clamp(1rem, 4vw, 3rem)" },
      },
    ],
  };

  it("lists it by its two ends with a fluid bar, in full on hover", () => {
    render(
      <VariableChoice
        leaf={GAP}
        tokens={FLUID}
        current={undefined}
        label="Gap"
        onPick={vi.fn()}
      />
    );
    fireEvent.click(trigger());
    const row = screen.getByRole("option", {
      name: "Gutter fluid 16 → 48 px",
    });
    expect(row.title).toBe(
      "Gutter fluid 16 px on small screens, growing to 48 px on large ones"
    );
    expect(
      row.querySelector(".nx-variable-choice__bar[data-fluid]")
    ).not.toBeNull();
  });

  it("keeps the whole name and value on the list row, however the value is cut", () => {
    render(
      <VariableChoice
        leaf={FONT_SIZE}
        tokens={TOKENS}
        current={undefined}
        label="Font size"
        onPick={vi.fn()}
      />
    );
    fireEvent.click(trigger());
    // On the row, which never collapses, and in its name.
    expect(screen.getByRole("option", { name: "Display 48px" }).title).toBe(
      "Display 48px"
    );
  });

  it("says the fluid value in full in the chip's tooltip, by its ends on the chip", async () => {
    render(
      <VariableChip
        leaf={GAP}
        tokens={FLUID}
        identity="space.gutter-fluid"
        label="Gap"
        onPick={vi.fn()}
        onUnlink={vi.fn()}
      />
    );
    const chip = screen.getByRole("group", { name: "Gap" });
    expect(chip.textContent).toBe("Gutter fluid 16 → 48 px");
    expect(
      await tooltipOf(
        screen.getByRole("button", {
          name: "Variables for Gap: Gutter fluid",
        })
      )
    ).toBe(
      "Spacing variable Gutter fluid · 16 px on small screens, growing to 48 px on large ones · --site-space-gutter-fluid"
    );
  });
});

/** Three corner sizes whose names share a start, as a site's own may. */
const QA_RADII: SiteTokenSet = {
  tokens: ["sm", "md", "lg"].map((size, at) => ({
    name: `radius.qa-${size}`,
    label: `QA Radius ${size}`,
    kind: "dimension" as const,
    values: { light: `${String(4 * (at + 1))}px` },
  })),
};

describe("a long saved value's name on its chip", () => {
  it("is cut before its last word, which stays: what tells siblings apart", () => {
    render(
      <VariableChip
        leaf={GAP}
        tokens={QA_RADII}
        identity="radius.qa-md"
        label="Corner radius"
        onPick={vi.fn()}
        onUnlink={vi.fn()}
      />
    );
    const chip = screen.getByRole("group", { name: "Corner radius" });
    // The part that gives way, then the part that tells "md" from its
    // siblings, which the stylesheet never cuts.
    expect(
      chip.querySelector(".nx-variable-chip__name-head")?.textContent
    ).toBe("QA Radius ");
    expect(
      chip.querySelector(".nx-variable-chip__name-tail")?.textContent
    ).toBe("md");
    // Its whole name is still its text, so its name and tooltip say it.
    expect(chip.textContent).toContain("QA Radius md");
  });

  it("splits at the last word only, and not a name read with a value", () => {
    expect(nameEnds("QA Radius sm")).toEqual({
      head: "QA Radius ",
      tail: "sm",
    });
    expect(nameEnds("Card")).toBeUndefined();
    expect(nameEnds("H2 · 28 / 1.2")).toBeUndefined();
    expect(nameEnds("Space md × 2")).toBeUndefined();
  });
});
