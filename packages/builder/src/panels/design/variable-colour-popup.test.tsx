// @vitest-environment jsdom

/**
 * A colour's popup beside its row: its name; "☀ Light" with its value and
 * picker; "☾ Dark" with its value and picker, or "Same as light" with "Add
 * dark value"; how widely it is used, with where; its code name with Copy,
 * live while it has never been saved; and its contrast with the site's
 * Background and Text, in light and in dark. A dark value is offered on
 * colours and shadows only, and one another kind already holds is shown,
 * kept, and can be removed.
 */
import { emitTokenBlocks, type SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { CssNamesContext } from "../../inspector/css-names-context";
import { TokensPanel, type TokensPanelProps } from "./tokens-panel";
import type {
  VariableReach,
  VariablesAccess,
  VariablesUsage,
} from "./variable-usage";

type HostedProps = Omit<TokensPanelProps, "currentTokens" | "onChange"> &
  Partial<Pick<TokensPanelProps, "onChange">>;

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
      name: "color.background",
      kind: "color",
      values: { light: "#ffffff", dark: "#111827" },
    },
    {
      name: "color.text",
      kind: "color",
      values: { light: "#111827", dark: "#f9fafb" },
    },
    { name: "color.muted", kind: "color", values: { light: "#6b7280" } },
    {
      name: "color.brand",
      kind: "color",
      values: { light: "#1d4ed8", dark: "#93c5fd" },
    },
    {
      name: "shadow.soft",
      kind: "shadow",
      values: { light: "0 1px 2px rgb(0 0 0 / 0.1)" },
    },
    { name: "space.4", kind: "dimension", values: { light: "1rem" } },
    {
      name: "size.imported",
      kind: "dimension",
      values: { light: "40rem", dark: "48rem" },
    },
    { name: "font-size.body", kind: "dimension", values: { light: "16px" } },
    { name: "line-height.body", kind: "number", values: { light: "1.5" } },
    { name: "weight.bold", kind: "fontWeight", values: { light: "700" } },
    { name: "number.ratio", kind: "number", values: { light: "1.5" } },
    { name: "duration.fast", kind: "duration", values: { light: "200ms" } },
    { name: "custom.grid", kind: "custom", values: { light: "1fr 2fr" } },
  ],
};

async function open(name: RegExp): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name }));
  return screen.findByRole("dialog");
}

describe("a colour's popup", () => {
  it("leads with a large swatch of the colour beside its name, and none for another kind", async () => {
    render(<Hosted tokens={SITE} />);
    const editor = await open(/^Muted/);
    const swatch = editor.querySelector<HTMLElement>("[data-colour-swatch]");
    expect(swatch?.style.getPropertyValue("--nx-swatch")).toBe("#6b7280");
    // Before the name field, for sight: the field names the colour.
    const name = within(editor).getByLabelText("Name");
    expect(
      swatch !== null &&
        swatch.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(swatch?.getAttribute("aria-hidden")).toBe("true");
    cleanup();
    render(<Hosted tokens={SITE} />);
    const space = await open(/^Space 4/);
    expect(space.querySelector("[data-colour-swatch]")).toBeNull();
  });

  it("paints the large swatch with the light value being typed, as the small one, before it is saved", async () => {
    render(<Hosted tokens={SITE} />);
    const editor = await open(/^Muted/);
    const large = (): string | undefined =>
      editor
        .querySelector<HTMLElement>("[data-colour-swatch]")
        ?.style.getPropertyValue("--nx-swatch");
    const small = within(editor).getByRole("button", {
      name: /^Pick the light color/,
    });
    fireEvent.change(within(editor).getByRole("textbox", { name: /Light/ }), {
      target: { value: "#ff0000" },
    });
    // Not written yet: the saved value is still the old one.
    expect(small.style.getPropertyValue("--nx-swatch")).toBe("#ff0000");
    expect(large()).toBe("#ff0000");
    // Emptied, the field draws the saved value again, and so does the large one.
    fireEvent.change(within(editor).getByRole("textbox", { name: /Light/ }), {
      target: { value: "" },
    });
    expect(large()).toBe("#6b7280");
    expect(large()).toBe(small.style.getPropertyValue("--nx-swatch"));
  });

  it("paints the saved light value again once a typed one is let go, and never a dark one", async () => {
    render(<Hosted tokens={SITE} />);
    const editor = await open(/^Muted/);
    const large = (): string | undefined =>
      editor
        .querySelector<HTMLElement>("[data-colour-swatch]")
        ?.style.getPropertyValue("--nx-swatch");
    const light = within(editor).getByRole("textbox", { name: /Light/ });
    // A value the write refuses, let go: nothing is written, and the large
    // swatch is back on the saved value rather than on the text.
    fireEvent.change(light, { target: { value: "#ff0000;color:blue" } });
    expect(large()).not.toBe("#6b7280");
    fireEvent.blur(light);
    expect((light as HTMLInputElement).value).toBe("#ff0000;color:blue");
    expect(large()).toBe("#6b7280");
    // A dark value being typed is not the light one the swatch paints.
    fireEvent.click(
      within(editor).getByRole("button", { name: /dark value/i })
    );
    const dark = await within(editor).findByRole("textbox", { name: /Dark/ });
    fireEvent.change(dark, { target: { value: "#00ff00" } });
    expect(large()).toBe("#6b7280");
  });

  it("drops the value under way once the saved light value changes under it, as the field does", async () => {
    const panel = (tokens: SiteTokenSet): React.JSX.Element => (
      <TokensPanel
        tokens={tokens}
        currentTokens={() => tokens}
        onChange={vi.fn()}
      />
    );
    const { rerender } = render(panel(SITE));
    await open(/^Muted/);
    const swatches = (): readonly (string | undefined)[] => {
      const editor = screen.getByRole("dialog");
      return [
        editor
          .querySelector<HTMLElement>("[data-colour-swatch]")
          ?.style.getPropertyValue("--nx-swatch"),
        within(editor)
          .getByRole("button", { name: /^Pick the light color/ })
          .style.getPropertyValue("--nx-swatch"),
      ];
    };
    fireEvent.change(
      within(screen.getByRole("dialog")).getByRole("textbox", {
        name: /Light/,
      }),
      { target: { value: "#ff0000" } }
    );
    expect(swatches()).toEqual(["#ff0000", "#ff0000"]);
    // The host's own change, such as an undo, while the edit is under way.
    rerender(
      panel({
        tokens: SITE.tokens.map(token =>
          token.name === "color.muted"
            ? { ...token, values: { light: "#123456" } }
            : token
        ),
      })
    );
    expect(swatches()).toEqual(["#123456", "#123456"]);
    // Back to the value the edit began over, as a second undo would: the
    // dropped edit stays dropped, so both paint the saved value again.
    rerender(panel(SITE));
    expect(swatches()).toEqual(["#6b7280", "#6b7280"]);
  });

  it("has its name, ☀ Light with its value and picker, and ☾ Dark with its value and picker", async () => {
    render(<Hosted tokens={SITE} />);
    const editor = await open(/^Brand/);
    expect(
      (within(editor).getByLabelText("Name") as HTMLInputElement).value
    ).toBe("Brand");
    const light = within(editor).getByLabelText("Light") as HTMLInputElement;
    expect(light.value).toBe("#1d4ed8");
    const dark = within(editor).getByLabelText("Dark") as HTMLInputElement;
    expect(dark.value).toBe("#93c5fd");
    // ☀ and ☾ beside the words, for sight; the fields are named in words.
    for (const [field, mode] of [
      [light, "light"],
      [dark, "dark"],
    ] as const) {
      const label = editor.querySelector(`label[for="${field.id}"]`);
      expect(label?.querySelector(`[data-mode-icon="${mode}"]`)).not.toBeNull();
    }
    expect(
      within(editor).getByRole("button", { name: /^Pick the light color/ })
    ).toBeDefined();
    expect(
      within(editor).getByRole("button", { name: /^Pick the dark color/ })
    ).toBeDefined();
  });

  it('says "Same as light" with "Add dark value" where the colour has none', async () => {
    render(<Hosted tokens={SITE} />);
    const editor = await open(/^Muted/);
    expect(within(editor).getByText("Same as light")).toBeDefined();
    expect(
      within(editor).getByRole("button", { name: "Add dark value" })
    ).toBeDefined();
  });

  it('removes a dark value with "Remove dark value"', async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    const editor = await open(/^Brand/);
    fireEvent.click(
      within(editor).getByRole("button", { name: "Remove dark value" })
    );
    const saved = onChange.mock.lastCall?.[0] as SiteTokenSet;
    expect(saved.tokens[3]?.values).toEqual({ light: "#1d4ed8" });
  });

  it("shows its code name with a Copy button, and that a saved one stays on rename", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    // The code name line shows while "Show CSS names" is on.
    render(
      <CssNamesContext.Provider value={{ shown: true, set: () => {} }}>
        <Hosted tokens={SITE} />
      </CssNamesContext.Provider>
    );
    const editor = await open(/^Brand/);
    expect(within(editor).getByText("--site-color-brand")).toBeDefined();
    expect(within(editor).getByText(/^Code name/)).toBeDefined();
    expect(
      within(editor).getByText(
        "Stays the same when you rename, so CSS that uses it keeps working"
      )
    ).toBeDefined();
    fireEvent.click(
      within(editor).getByRole("button", { name: "Copy code name" })
    );
    expect(writeText).toHaveBeenCalledWith("--site-color-brand");
    expect(await within(editor).findByText("Copied")).toBeDefined();
    // Renamed, the code name is the same.
    const name = within(editor).getByLabelText("Name");
    fireEvent.change(name, { target: { value: "Harbour" } });
    expect(within(editor).getByText("--site-color-brand")).toBeDefined();
  });

  it("follows a new colour's name with its code name on every keystroke, until it is saved", async () => {
    // The code name line shows while "Show CSS names" is on.
    render(
      <CssNamesContext.Provider value={{ shown: true, set: () => {} }}>
        <Hosted tokens={SITE} />
      </CssNamesContext.Provider>
    );
    // A copy, which opens its editor at once; a colour added with the Add
    // color form is named before it is made.
    fireEvent.keyDown(
      screen.getByRole("button", { name: "More actions for Brand" }),
      { key: "Enter" }
    );
    fireEvent.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", {
        name: "Duplicate",
      })
    );
    const editor = await screen.findByRole("dialog", {
      name: "Edit Brand copy",
    });
    const name = within(editor).getByLabelText("Name");
    expect(within(editor).getByText("--site-color-brand-copy")).toBeDefined();
    fireEvent.change(name, { target: { value: "S" } });
    expect(within(editor).getByText("--site-color-s")).toBeDefined();
    fireEvent.change(name, { target: { value: "Sea" } });
    expect(within(editor).getByText("--site-color-sea")).toBeDefined();
    fireEvent.change(name, { target: { value: "Sea foam" } });
    expect(within(editor).getByText("--site-color-sea-foam")).toBeDefined();
    // Not yet saved: nothing says it stays.
    expect(within(editor).queryByText(/^Stays the same/)).toBeNull();
  });

  it("says how widely it is used, and lists where on request", async () => {
    const usage = host({ "color.brand": reach(3) }, [
      { id: "p1", title: "Home", collection: "pages", kind: "pages" },
      { id: "p2", title: "About", collection: "pages", kind: "pages" },
      { id: "p3", title: "Pricing", collection: "pages", kind: "pages" },
    ]);
    render(<Hosted tokens={SITE} usage={usage} />);
    await screen.findByRole("button", { name: /^Brand.*Used in 3 places$/ });
    const editor = await open(/^Brand/);
    const used = within(editor).getByRole("group", { name: "Where it's used" });
    expect(used.textContent).toContain("Used in 3 places");
    fireEvent.click(within(used).getByRole("button", { name: "Show where" }));
    for (const title of ["Home", "About", "Pricing"]) {
      expect(await within(used).findByText(title)).toBeDefined();
    }
  });
});

describe("a type size's usage", () => {
  it("lists where its line height is used, under its own name, when only the line height is", async () => {
    const usage = {
      usage: async (
        identities: readonly string[]
      ): Promise<VariablesUsage> => ({
        whole: true,
        variables: new Map(
          identities.map(identity => [
            identity,
            reach(identity === "line-height.body" ? 1 : 0),
          ])
        ),
      }),
      uses: async (identity: string) => ({
        items:
          identity === "line-height.body"
            ? [{ id: "p1", title: "Home", collection: "pages", kind: "pages" }]
            : [],
        total: identity === "line-height.body" ? 1 : 0,
        hidden: 0,
        hasNext: false,
        complete: true,
      }),
    } as unknown as VariablesAccess;
    render(<Hosted tokens={SITE} usage={usage} />);
    await screen.findByRole("button", { name: /^Body.*Used in 1 place$/ });
    const editor = await open(/^Body/);
    const used = within(editor).getByRole("group", { name: "Where it's used" });
    expect(used.textContent).toContain("Used in 1 place");
    fireEvent.click(within(used).getByRole("button", { name: "Show where" }));
    expect(await within(used).findByText("Home")).toBeDefined();
  });
});

describe("a colour's contrast", () => {
  /** A row of the editor's contrast table, by its heading. */
  const rowOf = (editor: HTMLElement, name: string): HTMLElement | null =>
    within(within(editor).getByRole("table", { name: "Contrast" }))
      .queryByRole("rowheader", { name })
      ?.closest("tr") ?? null;

  it("shows its ratio with Background and Text, in light and in dark, in words, as a table", async () => {
    render(<Hosted tokens={SITE} />);
    const editor = await open(/^Muted/);
    const table = within(editor).getByRole("table", { name: "Contrast" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map(cell => cell.textContent)
    ).toEqual(["Light", "Dark"]);
    const on = rowOf(editor, "On background");
    // #6b7280 on #ffffff in light; on #111827 in dark, the colour unchanged.
    expect(on?.textContent).toContain("4.83:1");
    expect(on?.textContent).toContain("Readable as text");
    expect(rowOf(editor, "With text")).not.toBeNull();
  });

  it('says "Same in dark mode" in the dark column where the colour has no dark value and Background has one', async () => {
    render(<Hosted tokens={SITE} />);
    const editor = await open(/^Muted/);
    const dark = rowOf(editor, "On background")?.querySelectorAll("td")[1];
    expect(dark?.textContent).toContain("Same in dark mode");
    cleanup();
    render(<Hosted tokens={SITE} />);
    const brand = await open(/^Brand/);
    const brandDark = rowOf(brand, "On background")?.querySelectorAll("td")[1];
    expect(brandDark?.textContent).not.toContain("Same in dark mode");
  });

  it("measures Background against Text only, and Text against Background only", async () => {
    render(<Hosted tokens={SITE} />);
    const editor = await open(/^Background/);
    expect(rowOf(editor, "On background")).toBeNull();
    expect(rowOf(editor, "With text")).not.toBeNull();
  });

  it("is not shown on a variable that is not a colour", async () => {
    render(<Hosted tokens={SITE} />);
    const editor = await open(/^Space 4/);
    expect(
      within(editor).queryByRole("table", { name: "Contrast" })
    ).toBeNull();
  });
});

describe("dark values only where they make sense", () => {
  it.each([
    [/^Brand/, true],
    [/^Soft/, true],
    [/^Space 4/, false],
    [/^Body, size/, false],
    [/^Bold/, false],
    [/^Number ratio/, false],
    [/^Fast/, false],
    [/^Custom grid/, false],
  ])("%s offers a dark value: %s", async (row, offered) => {
    const tokens: SiteTokenSet = {
      tokens: SITE.tokens.map(token =>
        token.name === "color.brand"
          ? { ...token, values: { light: token.values.light } }
          : token
      ),
    };
    render(<Hosted tokens={tokens} />);
    const editor = await open(row);
    expect(
      within(editor).queryByRole("button", { name: /^Add dark value/ }) !== null
    ).toBe(offered);
    if (!offered) {
      expect(within(editor).queryByText("Same as light")).toBeNull();
    }
  });

  it("shows a size imported with a dark value, keeps it, and offers to remove it", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    const editor = await open(/^Imported/);
    expect(within(editor).getByLabelText("Dark")).toBeDefined();
    fireEvent.click(
      within(editor).getByRole("button", { name: "Remove dark value" })
    );
    const saved = onChange.mock.lastCall?.[0] as SiteTokenSet;
    expect(
      saved.tokens.find(token => token.name === "size.imported")?.values
    ).toEqual({ light: "40rem" });
  });

  it("still writes the dark value another kind holds", () => {
    const made = emitTokenBlocks(
      { tokens: [SITE.tokens.find(token => token.name === "size.imported")!] },
      ":root"
    );
    expect(made.css).toContain("48rem");
  });
});

/** A usage host answering with these reaches, and these places for a list. */
function host(
  reaches: Record<string, VariableReach>,
  places: readonly {
    id: string;
    title: string;
    collection: string;
    kind: "pages";
  }[]
): VariablesAccess {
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
      items: places,
      total: places.length,
      hidden: 0,
      hasNext: false,
      complete: true,
    }),
  } as unknown as VariablesAccess;
}

function reach(documents: number): VariableReach {
  return {
    documents,
    byKind: { pages: documents, components: 0, patterns: 0, layouts: 0 },
    sharedStyles: [],
    blockDefaults: [],
    complete: true,
  };
}
