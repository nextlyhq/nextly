// @vitest-environment jsdom

/**
 * A variable's compact row: one swatch, split where the dark value differs,
 * its name, its hex and a ⋯ button; the ⋯ menu's Rename, Duplicate, dark
 * value and Remove or Reset, drawn with an icon each, lines between kinds,
 * Remove last in the danger color and a grayed item's reason; renaming in
 * place; and the row's tooltip, its whole name and how widely it is used,
 * which a closing editor's returned focus does not open.
 */
import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { TokensPanel, type TokensPanelProps } from "./tokens-panel";
import { variableGroups, type VariableEntry } from "./tokens-studio";
import { tailWords } from "./variable-row";
import type {
  VariableReach,
  VariablesAccess,
  VariablesUsage,
} from "./variable-usage";

/**
 * An element's accessible name, as a screen reader hears it: from its content
 * where it has no label of its own. Read through the role query, which
 * computes the name the same way for every button it finds.
 */
function nameOf(element: Element | null | undefined): string | undefined {
  let heard: string | undefined;
  screen.queryAllByRole("button", {
    name: (name, each) => {
      if (each === element) heard = name;
      return false;
    },
  });
  return heard;
}

type HostedProps = Omit<TokensPanelProps, "currentTokens" | "onChange"> &
  Partial<Pick<TokensPanelProps, "onChange">>;

/** The panel with a host that keeps what it is handed, as the editor does. */
function Hosted(props: HostedProps): React.JSX.Element {
  const [tokens, setTokens] = React.useState(props.tokens);
  const latest = React.useRef(tokens);
  return (
    <TokensPanel
      {...props}
      tokens={tokens}
      currentTokens={() => latest.current}
      onChange={next => {
        latest.current = next;
        setTokens(next);
        props.onChange?.(next);
      }}
    />
  );
}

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
    {
      name: "color.brand",
      kind: "color",
      values: { light: "#1d2b6b", dark: "#8fa7ff" },
    },
    { name: "color.text", kind: "color", values: { light: "#3b3f46" } },
    {
      name: "color.line",
      kind: "color",
      values: { light: "#e5e7eb", dark: "#e5e7eb" },
    },
    { name: "font-size.body", kind: "dimension", values: { light: "16px" } },
    { name: "line-height.body", kind: "dimension", values: { light: "26px" } },
    { name: "space.4", kind: "dimension", values: { light: "1rem" } },
  ],
};

const row = (name: RegExp): HTMLElement => screen.getByRole("button", { name });
const more = (name: string): HTMLElement =>
  screen.getByRole("button", { name: `More actions for ${name}` });

/** The row's list item: the row, and the ⋯ beside it. */
const itemOf = (name: RegExp): HTMLElement => {
  const item = row(name).closest("li");
  if (item === null) throw new Error("no list item");
  return item;
};

/** Opens a row's ⋯ menu from the keyboard, as Radix menus open in jsdom. */
async function openMenu(name: string): Promise<HTMLElement> {
  fireEvent.keyDown(more(name), { key: "Enter" });
  return screen.findByRole("menu");
}

const items = (menu: HTMLElement): string[] =>
  within(menu)
    .getAllByRole("menuitem")
    .map(item => item.textContent ?? "");

describe("a colour row", () => {
  it("shows one swatch, its name and a ⋯ button, with no second swatch, count or hint", () => {
    render(<Hosted tokens={SITE} />);
    const colours = screen.getByRole("region", { name: "Colors" });
    const brand = itemOf(/^Brand/);
    expect(brand.querySelectorAll(".nx-vars__swatch")).toHaveLength(1);
    expect(within(brand).getByText("Brand")).toBeDefined();
    expect(more("Brand")).toBeDefined();
    expect(brand.querySelector(".nx-vars__count")).toBeNull();
    expect(colours.textContent).not.toContain("Light / Dark");
    expect(colours.querySelector(".nx-vars__group-hint")).toBeNull();
  });

  it("splits the swatch only where the dark value differs, light at the top left", () => {
    render(<Hosted tokens={SITE} />);
    const swatch = (name: RegExp): HTMLElement => {
      const found = itemOf(name).querySelector<HTMLElement>(".nx-vars__swatch");
      if (found === null) throw new Error("no swatch");
      return found;
    };
    const brand = swatch(/^Brand/);
    expect(brand.hasAttribute("data-split")).toBe(true);
    expect(brand.style.getPropertyValue("--nx-swatch")).toBe("#1d2b6b");
    expect(brand.style.getPropertyValue("--nx-swatch-dark")).toBe("#8fa7ff");
    // No dark value, or one the same as light: one colour, not split.
    expect(swatch(/^Text/).hasAttribute("data-split")).toBe(false);
    expect(swatch(/^Line/).hasAttribute("data-split")).toBe(false);
  });

  it("shows its hex after its name, for the mode shown, in light and with a dark value", () => {
    render(<Hosted tokens={SITE} prefersDark={false} />);
    // A colour with no dark value: its light hex.
    expect(itemOf(/^Text/).querySelector(".nx-vars__hex")?.textContent).toBe(
      "#3B3F46"
    );
    // One with a dark value, shown light: the swatch split, the light hex.
    const brand = itemOf(/^Brand/);
    expect(brand.querySelector(".nx-vars__hex")?.textContent).toBe("#1D2B6B");
    expect(brand.querySelector("[data-split]")).not.toBeNull();
    // The name, then the hex, in the one block that wraps.
    const words = brand.querySelector(".nx-vars__words");
    expect([...(words?.children ?? [])].map(child => child.className)).toEqual([
      "nx-vars__name",
      "nx-vars__hex",
    ]);
    cleanup();
    // Shown dark: its dark hex.
    render(<Hosted tokens={SITE} prefersDark />);
    expect(itemOf(/^Brand/).querySelector(".nx-vars__hex")?.textContent).toBe(
      "#8FA7FF"
    );
  });

  it("still says both values to a screen reader", () => {
    render(<Hosted tokens={SITE} />);
    // Named by the words it shows, then the values in words only a screen
    // reader hears: no label laid over the row's visible name.
    expect(row(/^Brand/).getAttribute("aria-label")).toBeNull();
    expect(nameOf(row(/^Brand/))).toBe("Brand, light #1d2b6b, dark #8fa7ff");
  });
});

describe("the ⋯ menu", () => {
  it("offers Rename, Duplicate, Add dark value and Remove for a site-made colour", async () => {
    render(<Hosted tokens={SITE} />);
    expect(items(await openMenu("Text"))).toEqual([
      "Rename",
      "Duplicate",
      "Move up",
      "Move down",
      "Add dark value",
      "Remove",
    ]);
  });

  it("offers Remove dark value where the colour has one", async () => {
    render(<Hosted tokens={SITE} />);
    expect(items(await openMenu("Brand"))).toEqual([
      "Rename",
      "Duplicate",
      "Move up. Already at the top",
      "Move down",
      "Remove dark value",
      "Remove",
    ]);
  });

  it("offers Reset to built-in instead of Remove for a built-in colour", async () => {
    const supplied: SiteTokenSet = {
      tokens: [
        { name: "color.brand", kind: "color", values: { light: "#000000" } },
      ],
    };
    render(<Hosted tokens={SITE} supplied={supplied} />);
    const menu = await openMenu("Brand");
    expect(items(menu)).toEqual([
      "Rename",
      "Duplicate",
      "Move up. Already at the top",
      "Move down",
      "Remove dark value",
      "Reset to built-in",
    ]);
  });

  it("resets a changed built-in colour to what the site's code supplies", async () => {
    const onChange = vi.fn();
    const supplied: SiteTokenSet = {
      tokens: [
        { name: "color.brand", kind: "color", values: { light: "#000000" } },
      ],
    };
    render(<Hosted tokens={SITE} supplied={supplied} onChange={onChange} />);
    fireEvent.click(
      within(await openMenu("Brand")).getByRole("menuitem", {
        name: "Reset to built-in",
      })
    );
    const saved = onChange.mock.lastCall?.[0] as SiteTokenSet;
    expect(saved.tokens[0]?.values).toEqual({ light: "#000000" });
  });

  it("leaves Reset to built-in unavailable while the built-in is unchanged", async () => {
    const supplied: SiteTokenSet = { tokens: [SITE.tokens[1]!] };
    render(<Hosted tokens={SITE} supplied={supplied} />);
    const reset = within(await openMenu("Text")).getByRole("menuitem", {
      name: /^Reset to built-in/,
    });
    expect(reset.getAttribute("aria-disabled")).toBe("true");
    // Grayed with its reason, not left out.
    expect(reset.textContent).toBe(
      "Reset to built-in. Already the built-in value"
    );
  });

  it("adds a dark value the same as light, and opens the colour to change it", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    fireEvent.click(
      within(await openMenu("Text")).getByRole("menuitem", {
        name: "Add dark value",
      })
    );
    const saved = onChange.mock.lastCall?.[0] as SiteTokenSet;
    expect(saved.tokens[1]?.values).toEqual({
      light: "#3b3f46",
      dark: "#3b3f46",
    });
    expect(
      await screen.findByRole("dialog", { name: "Edit Text" })
    ).toBeDefined();
  });

  it("removes a dark value, so dark follows light again", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    fireEvent.click(
      within(await openMenu("Brand")).getByRole("menuitem", {
        name: "Remove dark value",
      })
    );
    const saved = onChange.mock.lastCall?.[0] as SiteTokenSet;
    expect(saved.tokens[0]?.values).toEqual({ light: "#1d2b6b" });
  });

  it("asks before Remove, in the colour's popup beside its row", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    fireEvent.click(
      within(await openMenu("Text")).getByRole("menuitem", { name: "Remove" })
    );
    const editor = await screen.findByRole("dialog", { name: "Edit Text" });
    const confirm = within(editor).getByRole("group", { name: "Remove Text" });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Remove Text" })
    );
    const saved = onChange.mock.lastCall?.[0] as SiteTokenSet;
    expect(saved.tokens.map(token => token.name)).not.toContain("color.text");
  });

  it("opens from the keyboard on the row, with Shift+F10 or the menu key", async () => {
    render(<Hosted tokens={SITE} />);
    fireEvent.keyDown(row(/^Brand/), { key: "F10", shiftKey: true });
    expect(await screen.findByRole("menu")).toBeDefined();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    fireEvent.keyDown(row(/^Text/), { key: "ContextMenu" });
    expect(items(await screen.findByRole("menu"))[0]).toBe("Rename");
  });

  it("is not drawn where the variables are read-only", () => {
    render(<Hosted tokens={SITE} readOnly />);
    expect(
      screen.queryByRole("button", { name: /^More actions for / })
    ).toBeNull();
  });
});

describe("renaming in place", () => {
  it("edits the name in the row from Rename, and Enter keeps it", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    fireEvent.click(
      within(await openMenu("Brand")).getByRole("menuitem", { name: "Rename" })
    );
    const field = (await screen.findByRole("textbox", {
      name: "Name of Brand",
    })) as HTMLInputElement;
    // In the row, not in a popup.
    expect(field.closest("li")).not.toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(field));
    fireEvent.change(field, { target: { value: "Primary" } });
    fireEvent.keyDown(field, { key: "Enter" });
    const saved = onChange.mock.lastCall?.[0] as SiteTokenSet;
    expect(saved.tokens[0]?.label).toBe("Primary");
    // The code name stays, so CSS that uses it keeps working.
    expect(saved.tokens[0]?.name).toBe("color.brand");
    await waitFor(() => expect(document.activeElement).toBe(row(/^Primary/)));
  });

  it("starts on F2 and keeps the name on leaving the field", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    fireEvent.keyDown(row(/^Text/), { key: "F2" });
    const field = await screen.findByRole("textbox", { name: "Name of Text" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.change(field, { target: { value: "Body text" } });
    fireEvent.blur(field);
    const saved = onChange.mock.lastCall?.[0] as SiteTokenSet;
    expect(saved.tokens[1]?.label).toBe("Body text");
    expect(row(/^Body text/)).toBeDefined();
  });

  it("cancels on Escape, keeping the name and handing focus back to the row", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    fireEvent.keyDown(row(/^Brand/), { key: "F2" });
    const field = await screen.findByRole("textbox", { name: "Name of Brand" });
    fireEvent.change(field, { target: { value: "Gone" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onChange).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(row(/^Brand/)));
  });

  it("keeps the field open and says why where the name is taken", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    fireEvent.keyDown(row(/^Brand/), { key: "F2" });
    const field = await screen.findByRole("textbox", { name: "Name of Brand" });
    fireEvent.change(field, { target: { value: "Text" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    const said = field.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(said)?.textContent).not.toBe("");
  });

  it("offers no rename on F2 where the variables are read-only", () => {
    render(<Hosted tokens={SITE} readOnly />);
    fireEvent.keyDown(row(/^Brand/), { key: "F2" });
    expect(screen.queryByRole("textbox", { name: /^Name of / })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Duplicate", () => {
  it('adds "<name> copy" right below the original, with its values, and opens it', async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    fireEvent.click(
      within(await openMenu("Brand")).getByRole("menuitem", {
        name: "Duplicate",
      })
    );
    const saved = onChange.mock.lastCall?.[0] as SiteTokenSet;
    const copy = saved.tokens[1];
    expect(copy?.label).toBe("Brand copy");
    expect(copy?.values).toEqual({ light: "#1d2b6b", dark: "#8fa7ff" });
    expect(copy?.id).toBeUndefined();
    expect(copy?.name).not.toBe("color.brand");
    // Read from the page: the open editor hides the rest from the tree.
    const names = [
      ...document.querySelectorAll('[data-group="colours"] .nx-vars__name'),
    ].map(name => name.textContent);
    expect(names.slice(0, 2)).toEqual(["Brand", "Brand copy"]);
    expect(
      await screen.findByRole("dialog", { name: "Edit Brand copy" })
    ).toBeDefined();
  });

  it("copies a type size with its line height", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    fireEvent.click(
      within(await openMenu("Body")).getByRole("menuitem", {
        name: "Duplicate",
      })
    );
    const saved = onChange.mock.lastCall?.[0] as SiteTokenSet;
    const added = saved.tokens.filter(
      token => !SITE.tokens.some(old => old.name === token.name)
    );
    expect(
      added.map(token => [token.name.split(".")[0], token.values])
    ).toEqual([
      ["font-size", { light: "16px" }],
      ["line-height", { light: "26px" }],
    ]);
    expect(added[0]?.name.slice("font-size.".length)).toBe(
      added[1]?.name.slice("line-height.".length)
    );
  });
});

/** A usage host answering with these reaches. */
function host(reaches: Record<string, VariableReach>): VariablesAccess {
  return {
    usage: async (identities: readonly string[]): Promise<VariablesUsage> => ({
      whole: true,
      variables: new Map(
        identities.flatMap(identity => {
          const found = reaches[identity];
          return found === undefined ? [] : [[identity, found] as const];
        })
      ),
    }),
    uses: async () => ({
      items: [],
      page: 1,
      total: 0,
      hasMore: false,
    }),
  } as unknown as VariablesAccess;
}

function reach(documents: number, complete = true): VariableReach {
  return {
    documents,
    byKind: { pages: documents, components: 0, patterns: 0, layouts: 0 },
    sharedStyles: [],
    blockDefaults: [],
    complete,
  };
}

describe("how the ⋯ menu is drawn", () => {
  it("gives every item an icon, puts lines between kinds, and ends with Remove in the danger color", async () => {
    render(<Hosted tokens={SITE} />);
    const menu = await openMenu("Text");
    const entries = within(menu).getAllByRole("menuitem");
    // Every item, the moves included.
    for (const entry of entries) {
      expect(
        entry.querySelector("svg.nx-vars__menu-icon"),
        entry.textContent ?? ""
      ).not.toBeNull();
    }
    // Rename and Duplicate; the moves; the dark value; Remove.
    const drawn = [...menu.children].map(child =>
      child.getAttribute("role") === "separator" ? "—" : child.textContent
    );
    expect(drawn).toEqual([
      "Rename",
      "Duplicate",
      "—",
      "Move up",
      "Move down",
      "—",
      "Add dark value",
      "—",
      "Remove",
    ]);
    const last = entries.at(-1);
    expect(last?.textContent).toBe("Remove");
    expect(last?.hasAttribute("data-danger")).toBe(true);
    expect(
      entries.slice(0, -1).some(each => each.hasAttribute("data-danger"))
    ).toBe(false);
  });

  it("draws a type size's menu the same way", async () => {
    render(<Hosted tokens={SITE} />);
    const menu = await openMenu("Body");
    const entries = within(menu).getAllByRole("menuitem");
    expect(entries.map(entry => entry.textContent)).toEqual([
      "Rename",
      "Duplicate",
      "Move up. Already at the top",
      "Move down. Already at the bottom",
      "Remove",
    ]);
    for (const entry of entries) {
      expect(entry.querySelector("svg.nx-vars__menu-icon")).not.toBeNull();
    }
    expect(entries.at(-1)?.hasAttribute("data-danger")).toBe(true);
  });
});

describe("the row's ⋯", () => {
  it("sits in the row's line, the place the row-action rule shows it from, and is marked open while its menu is", async () => {
    render(<Hosted tokens={SITE} />);
    const button = more("Brand");
    // field-rows.css fades it while its line is neither pointed at nor
    // holds focus, unless it is marked open.
    expect(button.classList.contains("nx-vars__more")).toBe(true);
    expect(button.parentElement?.classList.contains("nx-vars__line")).toBe(
      true
    );
    expect(button.getAttribute("data-state")).toBe("closed");
    await openMenu("Brand");
    expect(button.getAttribute("data-state")).toBe("open");
  });

  it("is reached from the keyboard on every row, never taken out of the order", () => {
    render(<Hosted tokens={SITE} />);
    for (const name of ["Brand", "Text", "Line"]) {
      const button = more(name);
      expect(button.tabIndex).toBe(0);
      expect(button.hasAttribute("disabled")).toBe(false);
      expect(button.closest("[hidden], [inert]")).toBeNull();
    }
  });
});

describe("the row's tooltip", () => {
  const LONG = "Brand blue for the darkest headings on every landing page";
  const LONG_SITE: SiteTokenSet = {
    tokens: SITE.tokens.map((token, at) =>
      at === 0 ? { ...token, label: LONG } : token
    ),
  };

  /** The tooltip a row opens on keyboard focus, then closed again. */
  async function tipOf(name: RegExp): Promise<string> {
    const target = await screen.findByRole("button", { name });
    await act(async () => {
      target.focus();
    });
    const said = (await screen.findByRole("tooltip")).textContent ?? "";
    await act(async () => {
      target.blur();
    });
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    return said;
  }

  it("says the row's whole name before its usage: used, not used, or still checking", async () => {
    const usage = host({
      "color.brand": reach(14),
      "color.text": reach(0),
      "color.line": reach(0, false),
    });
    render(<Hosted tokens={LONG_SITE} usage={usage} />);
    expect(await tipOf(/^Brand blue.*Used in 14 places$/)).toBe(
      `${LONG}Used in 14 places`
    );
    expect(await tipOf(/^Text.*Not used$/)).toBe("TextNot used");
    expect(await tipOf(/^Line.*Still checking$/)).toBe("LineStill checking");
  });

  it("says Still checking while the count is still being read, and the name alone where nothing is counted", async () => {
    const never: VariablesAccess = {
      usage: () => new Promise<VariablesUsage>(() => undefined),
      uses: async () => ({ items: [], page: 1, total: 0, hasMore: false }),
    } as unknown as VariablesAccess;
    render(<Hosted tokens={LONG_SITE} usage={never} />);
    expect(await tipOf(/^Brand blue/)).toBe(`${LONG}Still checking`);
    cleanup();
    render(<Hosted tokens={LONG_SITE} />);
    expect(await tipOf(/^Brand blue/)).toBe(LONG);
  });

  it("does not open on the focus a colour's editor hands back as Escape closes it", async () => {
    render(<Hosted tokens={SITE} usage={host({ "color.brand": reach(3) })} />);
    const brand = await screen.findByRole("button", {
      name: /^Brand.*Used in 3 places$/,
    });
    fireEvent.click(brand);
    const editor = await screen.findByRole("dialog", { name: "Edit Brand" });
    fireEvent.keyDown(editor, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Edit Brand" })).toBeNull()
    );
    await waitFor(() => expect(document.activeElement).toBe(brand));
    // Long enough for the tooltip's delay to have passed.
    await act(async () => {
      await new Promise(resolve => window.setTimeout(resolve, 400));
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
    // The pointer on the row brings it back.
    fireEvent.pointerMove(brand, { pointerType: "mouse" });
    expect(await screen.findByRole("tooltip")).toBeDefined();
  });
});

describe("the row's tooltip, as before", () => {
  it("says how widely it is used, that it is not used, or that it is still being checked", async () => {
    const usage = host({
      "color.brand": reach(14),
      "color.text": reach(0),
      "color.line": reach(0, false),
    });
    render(<Hosted tokens={SITE} usage={usage} />);
    const tip = async (name: RegExp): Promise<string> => {
      const target = await screen.findByRole("button", { name });
      await act(async () => {
        target.focus();
      });
      const said = (await screen.findByRole("tooltip")).textContent ?? "";
      await act(async () => {
        target.blur();
      });
      await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
      return said;
    };
    expect(await tip(/^Brand.*Used in 14 places$/)).toContain(
      "Used in 14 places"
    );
    expect(await tip(/^Text.*Not used$/)).toContain("Not used");
    expect(await tip(/^Line.*Still checking$/)).toContain("Still checking");
  });
});

describe("a type size's chip", () => {
  /** The Type group's row for `font-size.h1`, with a line height or none. */
  function h1(size: string, line?: string): VariableEntry {
    const tokens: SiteTokenSet = {
      tokens: [
        { name: "font-size.h1", kind: "dimension", values: { light: size } },
        ...(line === undefined
          ? []
          : [
              {
                name: "line-height.h1",
                kind: "dimension" as const,
                values: { light: line },
              },
            ]),
      ],
    };
    const entry = variableGroups(tokens)
      .find(group => group.group === "type")
      ?.entries.find(each => each.row.name === "font-size.h1");
    if (entry === undefined) throw new Error("no type size");
    return entry;
  }
  const words = (size: string, line?: string): string =>
    tailWords(h1(size, line), size);

  it("says a fixed size in px, whether written in rem, em or px", () => {
    expect(words("2.25rem", "1.2")).toBe("36 / 1.2");
    expect(words("1.5em", "1.3")).toBe("24 / 1.3");
    expect(words("18px", "1.5")).toBe("18 / 1.5");
    expect(words("0.875rem")).toBe("14px");
    expect(words("1.5em")).toBe("24px");
    expect(words("18px")).toBe("18px");
  });

  it("says a fluid size by its two ends in px, beside its line height or alone", () => {
    const fluid = "clamp(2rem, 1.5rem + 2vw, 3rem)";
    expect(words(fluid, "1.17")).toBe("32 → 48 px / 1.17");
    expect(words("clamp(20px, 1rem + 1vw, 1.75em)", "1.4")).toBe(
      "20 → 28 px / 1.4"
    );
    expect(words(fluid)).toBe("Fluid · 32–48px");
  });

  it("says where a fluid size actually goes, not its clamp's bounds", () => {
    // Shrinks: 48px on small screens down to 16px, though written min first.
    expect(words("clamp(1rem, 4rem - 2vw, 3rem)", "1.2")).toBe(
      "48 → 16 px / 1.2"
    );
    // Never below 32px at any width, whatever its lower bound says.
    expect(words("clamp(1rem, 2rem + 1vw, 3rem)", "1.2")).toBe(
      "32 → 48 px / 1.2"
    );
  });

  it("keeps a size it cannot read in px as written", () => {
    expect(words("var(--x)", "1.2")).toBe("var(--x) / 1.2");
    expect(words("5vw")).toBe("5vw");
  });

  it("puts the value as written in the chip's tooltip where the chip says it in px", () => {
    const site = (body: string): SiteTokenSet => ({
      tokens: [
        { name: "font-size.body", kind: "dimension", values: { light: body } },
        {
          name: "line-height.body",
          kind: "dimension",
          values: { light: "1.5" },
        },
      ],
    });
    render(<Hosted tokens={site("1.125rem")} />);
    const chip = row(/^Body/).querySelector(".nx-vars__chip");
    expect(chip?.textContent).toBe("18 / 1.5");
    expect(chip?.getAttribute("title")).toBe("1.125rem");
    cleanup();
    // Written in px already, the chip says it as written: no tooltip to add.
    render(<Hosted tokens={site("18px")} />);
    const same = row(/^Body/).querySelector(".nx-vars__chip");
    expect(same?.textContent).toBe("18 / 1.5");
    expect(same?.getAttribute("title")).toBeNull();
  });
});

describe("the Body and Headings fonts' own variables", () => {
  const headings = (siteText?: SiteTokenSet["siteText"]): SiteTokenSet => ({
    tokens: [
      {
        name: "font.heading",
        label: "Headings font",
        kind: "fontFamily",
        values: { light: '"Bebas Neue", sans-serif' },
      },
    ],
    ...(siteText === undefined ? {} : { siteText }),
  });

  it("says Headings take the body's font while no heading row points at the variable, its value on hover", () => {
    render(<Hosted tokens={headings()} />);
    const chip = row(/^Headings font/).querySelector(".nx-vars__chip");
    expect(chip?.textContent).toBe("Same as body");
    expect(chip?.getAttribute("title")).toBe('"Bebas Neue", sans-serif');
  });

  it("says the variable's own font once the heading rows point at it", () => {
    const ref = { fontFamily: { $token: "font.heading" } };
    render(
      <Hosted
        tokens={headings({
          h1: ref,
          h2: ref,
          h3: ref,
          h4: ref,
          h5: ref,
          h6: ref,
        })}
      />
    );
    const chip = row(/^Headings font/).querySelector(".nx-vars__chip");
    expect(chip?.textContent).not.toBe("Same as body");
    expect(chip?.textContent).toContain("Bebas Neue");
  });
});

describe("a width", () => {
  const WIDTHS: SiteTokenSet = {
    tokens: [
      {
        name: "content.reading-width",
        label: "Reading width",
        kind: "dimension",
        values: { light: "720px" },
      },
      { name: "content.width", kind: "dimension", values: { light: "72rem" } },
      // A width by what it says it is for, not by its code name.
      {
        name: "size.article",
        label: "Article",
        kind: "dimension",
        purpose: "width",
        values: { light: "60rem" },
      },
    ],
  };

  it("marks Content width alone as the site default, on the row and to a screen reader", () => {
    render(<Hosted tokens={WIDTHS} />);
    const content = row(/^Content width, site default,/);
    expect(within(content).getByText("Site default")).not.toBeNull();
    const reading = row(/^Reading width,/);
    expect(within(reading).queryByText("Site default")).toBeNull();
    expect(nameOf(reading)).not.toContain("site default");
    // Content width is listed first, though the site stores it last.
    expect(
      content.compareDocumentPosition(reading) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).not.toBe(0);
  });

  it("draws every width as its share of the screen, with its size in px", () => {
    render(<Hosted tokens={WIDTHS} />);
    for (const [name, size] of [
      [/^Content width,/, "1152px"],
      [/^Reading width,/, "720px"],
      [/^Article,/, "960px"],
    ] as const) {
      const width = row(name);
      expect(width.querySelector(".nx-vars__width-content")).not.toBeNull();
      expect(width.querySelector(".nx-vars__chip")?.textContent).toBe(size);
    }
  });
});
