// @vitest-environment jsdom

/**
 * Each kind of Design value edited with a control made for it: a size with
 * a number and a unit menu, the one the block panel draws, and a line height
 * as a multiple of the text size, with a hint when a number reads as pixels.
 *
 * Driven through the Variables view, as an author meets them.
 *
 * @module variable-value-controls.test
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

import { fluidValue } from "../../styles/fluid-size";

import { fill, openAddForm, press } from "./add-form.fixture";
import { TokensPanel, type TokensPanelProps } from "./tokens-panel";

type HostedProps = Omit<TokensPanelProps, "currentTokens" | "onChange"> &
  Partial<Pick<TokensPanelProps, "currentTokens" | "onChange">>;

/** The panel with a host that keeps what it is handed, as the editor does. */
function Hosted(props: HostedProps): React.JSX.Element {
  const [tokens, setTokens] = React.useState(props.tokens);
  const latest = React.useRef(tokens);
  return (
    <TokensPanel
      {...props}
      tokens={tokens}
      currentTokens={props.currentTokens ?? (() => latest.current)}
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
    { name: "font-size.body", kind: "dimension", values: { light: "16px" } },
    { name: "line-height.body", kind: "number", values: { light: "1.5" } },
    { name: "space.4", kind: "dimension", values: { light: "1rem" } },
  ],
};

async function openEditor(name: RegExp): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name }));
  return screen.findByRole("dialog");
}

/** Type into a field and press Enter, which commits it. */
function enter(field: HTMLElement, value: string): void {
  fireEvent.change(field, { target: { value } });
  fireEvent.keyDown(field, { key: "Enter" });
}

/** The value a write left on a variable, by its name. */
function savedValue(
  onChange: ReturnType<typeof vi.fn>,
  name: string
): string | undefined {
  const set = onChange.mock.calls.at(-1)?.[0] as SiteTokenSet | undefined;
  return set?.tokens.find(token => token.name === name)?.values.light;
}

/** The sentence saying what Fixed keeps, which must be on screen. */
const fixedNote = (editor: HTMLElement): HTMLElement =>
  within(editor).getByText(/^Fixed keeps /);

/** The sentence saying what Fixed keeps, or null while none is shown. */
const queryFixedNote = (editor: HTMLElement): HTMLElement | null =>
  within(editor).queryByText(/^Fixed keeps /);

describe("a size", () => {
  it("is a number with a unit menu of px, rem, em, %, vw and vh", async () => {
    render(<Hosted tokens={SITE} />);
    const editor = await openEditor(/^Space 4/);
    // The number alone in the field; its unit in the menu beside it.
    expect(within(editor).getByLabelText("Light")).toHaveProperty("value", "1");
    fireEvent.click(within(editor).getByLabelText("Unit for Light"));
    const units = screen
      .getAllByRole("option", { hidden: true })
      .map(option => option.textContent);
    expect(units).toEqual(
      expect.arrayContaining(["px", "rem", "em", "%", "vw", "vh"])
    );
  });

  it("saves a bare number as pixels", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    const editor = await openEditor(/^Space 4/);
    // Over a field showing rem, a bare number takes the unit on screen;
    // with px chosen first, it is pixels.
    fireEvent.click(within(editor).getByLabelText("Unit for Light"));
    fireEvent.click(screen.getByRole("option", { name: "px", hidden: true }));
    enter(within(editor).getByLabelText("Light"), "16");
    expect(savedValue(onChange, "space.4")).toBe("16px");
  });

  it.each([
    "calc(1rem + 2px)",
    "clamp(1rem, 2vw, 2rem)",
    "min(1rem, 4vw)",
    "max(1rem, 4vw)",
  ])("takes a typed %s as it is", async typed => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    const editor = await openEditor(/^Space 4/);
    enter(within(editor).getByLabelText("Light"), typed);
    expect(savedValue(onChange, "space.4")).toBe(typed);
  });

  it("is the control the block panel draws for a length", async () => {
    render(<Hosted tokens={SITE} />);
    const editor = await openEditor(/^Space 4/);
    const field = within(editor).getByLabelText("Light");
    // The block panel's numeric field: its number, then its unit menu, in
    // one row.
    expect(field.closest(".nx-style-inspector__numeric")).not.toBeNull();
    expect(
      field
        .closest(".nx-style-inspector__numeric")
        ?.querySelector(".nx-style-inspector__unit")
    ).not.toBeNull();
  });
});

describe("a size, answering a refusal and holding a negative", () => {
  it.each([
    // A stored clamp() never shows in the field (it reads "Custom fluid
    // size"), so a whole value is one of the other kinds.
    ["a value the field shows whole", "calc(1rem + 2px)", "calc(1rem + 2px)"],
    ["a number beside its unit", "1rem", "1"],
  ])("clears a refusal when %s is typed back", async (_, stored, typed) => {
    const held: SiteTokenSet = {
      tokens: [
        { name: "space.4", kind: "dimension", values: { light: stored } },
      ],
    };
    render(<Hosted tokens={held} />);
    const editor = await openEditor(/^Space 4/);
    const light = within(editor).getByLabelText("Light");
    enter(light, "red");
    expect(light.getAttribute("aria-invalid")).toBe("true");
    enter(light, typed);
    expect(light.getAttribute("aria-invalid")).toBeNull();
  });

  it("keeps the unit on screen for a negative number", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    const editor = await openEditor(/^Space 4/);
    enter(within(editor).getByLabelText("Light"), "-2");
    expect(savedValue(onChange, "space.4")).toBe("-2rem");
  });

  it("changes the unit of a negative size", async () => {
    const onChange = vi.fn();
    const negative: SiteTokenSet = {
      tokens: [
        { name: "space.4", kind: "dimension", values: { light: "-1rem" } },
      ],
    };
    render(<Hosted tokens={negative} onChange={onChange} />);
    const editor = await openEditor(/^Space 4/);
    fireEvent.click(within(editor).getByLabelText("Unit for Light"));
    fireEvent.click(screen.getByRole("option", { name: "px", hidden: true }));
    expect(savedValue(onChange, "space.4")).toBe("-1px");
  });
});

describe("the CSS a size writes", () => {
  it("shows on hover over the number and its unit menu", async () => {
    render(<Hosted tokens={SITE} />);
    const editor = await openEditor(/^Space 4/);
    const size = within(editor)
      .getByLabelText("Unit for Light")
      .closest("[title]");
    expect(size?.getAttribute("title")).toBe("--site-space-4: 1rem");
  });

  it("names the custom property under the site's own prefix", async () => {
    render(<Hosted tokens={{ ...SITE, prefix: "--brand-" }} />);
    const editor = await openEditor(/^Space 4/);
    const size = within(editor)
      .getByLabelText("Unit for Light")
      .closest("[title]");
    expect(size?.getAttribute("title")).toBe("--brand-space-4: 1rem");
  });
});

describe("a line height", () => {
  it("is a plain number, labelled as times the text size", async () => {
    render(<Hosted tokens={SITE} />);
    const editor = await openEditor(/^Body/);
    const line = within(editor).getByLabelText("Line height, light");
    expect(line).toHaveProperty("value", "1.5");
    expect(line.parentElement?.textContent).toContain("×");
    expect(within(editor).queryByText(/Did you mean/)).toBeNull();
  });

  it("offers pixels for a number that reads as them, and uses them when asked", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    const editor = await openEditor(/^Body/);
    enter(within(editor).getByLabelText("Line height, light"), "20");
    expect(
      within(editor).getByText("20× the text size. Did you mean 20px?")
    ).toBeDefined();
    fireEvent.click(within(editor).getByRole("button", { name: "Use 20px" }));
    expect(savedValue(onChange, "line-height.body")).toBe("20px");
  });

  it("edits a line height with no type size of its own as a line height, never a size", async () => {
    const onChange = vi.fn();
    const alone: SiteTokenSet = {
      tokens: [
        {
          name: "line-height.hero",
          kind: "dimension",
          values: { light: "24px" },
        },
      ],
    };
    render(<Hosted tokens={alone} onChange={onChange} />);
    const editor = await openEditor(/^Hero/);
    const light = within(editor).getByLabelText("Light");
    // The whole value in one field, with no unit menu to add px to a number.
    expect(light).toHaveProperty("value", "24px");
    expect(within(editor).queryByLabelText("Unit for Light")).toBeNull();
    enter(light, "1.5");
    expect(savedValue(onChange, "line-height.hero")).toBe("1.5");
  });

  it("explains rather than offers pixels for a dark line height, which must be the same kind as its light", async () => {
    const paired: SiteTokenSet = {
      tokens: [
        {
          name: "font-size.body",
          kind: "dimension",
          values: { light: "16px", dark: "16px" },
        },
        {
          name: "line-height.body",
          kind: "number",
          values: { light: "1.5", dark: "20" },
        },
      ],
    };
    render(<Hosted tokens={paired} />);
    const editor = await openEditor(/^Body/);
    expect(
      within(editor).getByText(
        "20× the text size. To use pixels, give the light line height pixels first."
      )
    ).toBeDefined();
    expect(
      within(editor).queryByRole("button", { name: "Use 20px" })
    ).toBeNull();
  });
});

const RANGE = { min: 360, max: 1280 };

/** Sizes of every kind, as the Spacing and Text tabs list them. */
const SIZES: SiteTokenSet = {
  tokens: [
    { name: "space.gap", kind: "dimension", values: { light: "16px" } },
    // The built-in Section padding, a fluid value no editor made.
    {
      name: "space.section-y",
      kind: "dimension",
      values: { light: "clamp(3rem, 2rem + 4vw, 5rem)" },
    },
    {
      name: "radius.soft",
      kind: "dimension",
      values: { light: fluidValue({ small: 8, large: 16 }, RANGE) },
      fluid: { small: 8, large: 16 },
    },
    { name: "radius.md", kind: "dimension", values: { light: "8px" } },
    { name: "font-size.lead", kind: "dimension", values: { light: "18px" } },
    { name: "line-height.lead", kind: "number", values: { light: "1.4" } },
    { name: "content.width", kind: "dimension", values: { light: "72rem" } },
    { name: "size.icon", kind: "dimension", values: { light: "24px" } },
    {
      name: "color.brand",
      kind: "color",
      values: { light: "#1d4ed8", dark: "#93c5fd" },
    },
  ],
};

/** The radio of the size's Fixed / Fluid switch. */
function choice(editor: HTMLElement, name: "Fixed" | "Fluid"): HTMLElement {
  return within(editor).getByRole("radio", { name });
}

/** The set a write left, the last one handed to the host. */
function savedSet(onChange: ReturnType<typeof vi.fn>): SiteTokenSet {
  return onChange.mock.lastCall?.[0] as SiteTokenSet;
}

/** Every piece of text the editor shows or holds in a field. */
function everythingIn(editor: HTMLElement): string {
  const fields = [...editor.querySelectorAll("input")].map(
    field => field.value
  );
  return [editor.textContent ?? "", ...fields].join(" ");
}

describe("a size, Fixed or Fluid", () => {
  it.each([
    [/^Gap/, "space.gap"],
    [/^Md/, "radius.md"],
    [/^Lead/, "font-size.lead"],
    [/^Content width/, "content.width"],
    [/^Icon/, "size.icon"],
  ])("opens %s on Fixed: a number and its unit menu", async (row, _name) => {
    render(<Hosted tokens={SIZES} />);
    const editor = await openEditor(row);
    expect(choice(editor, "Fixed").getAttribute("aria-checked")).toBe("true");
    expect(choice(editor, "Fluid").getAttribute("aria-checked")).toBe("false");
    const unit = within(editor).getByRole("combobox", { name: /^Unit for/ });
    expect(unit.closest(".nx-style-inspector__numeric")).not.toBeNull();
    expect(within(editor).queryByLabelText("On small screens")).toBeNull();
  });

  it("switched to Fluid, grows from its size and asks for the two sizes", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SIZES} onChange={onChange} />);
    const editor = await openEditor(/^Gap/);
    fireEvent.click(choice(editor, "Fluid"));
    // Written at once, from the size it had, so nothing on the page jumps.
    const gap = savedSet(onChange).tokens[0];
    expect(gap?.fluid).toEqual({ small: 16, large: 16 });
    expect(gap?.values.light).toBe(fluidValue({ small: 16, large: 16 }, RANGE));
    expect(choice(editor, "Fluid").getAttribute("aria-checked")).toBe("true");
    const small = within(editor).getByLabelText("On small screens");
    const large = within(editor).getByLabelText("On large screens");
    expect((small as HTMLInputElement).value).toBe("16");
    // Each size's unit beside its number.
    expect(small.parentElement?.textContent).toContain("px");
    enter(large, "24");
    expect(savedSet(onChange).tokens[0]?.fluid).toEqual({
      small: 16,
      large: 24,
    });
    expect(editor.textContent).toContain(
      "16px at 360px, growing to 24px at 1280px"
    );
    expect(
      within(editor).getByRole("button", { name: "Change range" })
    ).toBeDefined();
  });

  it("switched back to Fixed, first says the large-screen size it keeps, and keeps it only on Keep", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SIZES} onChange={onChange} />);
    const editor = await openEditor(/^Soft/);
    fireEvent.click(choice(editor, "Fixed"));
    // Said before anything is written: its large-screen end, not its small.
    const note = fixedNote(editor);
    expect(note.textContent).toContain("Fixed keeps 16px on every screen.");
    expect(onChange).not.toHaveBeenCalled();
    expect(choice(editor, "Fluid").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(editor).getByRole("button", { name: "Keep 16px" }));
    const soft = savedSet(onChange).tokens.find(
      token => token.name === "radius.soft"
    );
    expect(soft?.values.light).toBe("16px");
    expect(soft?.fluid).toBeUndefined();
    expect(queryFixedNote(editor)).toBeNull();
  });

  it("switched to Fixed and then Cancel, stays fluid and writes nothing", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SIZES} onChange={onChange} />);
    const editor = await openEditor(/^Soft/);
    fireEvent.click(choice(editor, "Fixed"));
    fireEvent.click(within(editor).getByRole("button", { name: "Cancel" }));
    expect(onChange).not.toHaveBeenCalled();
    expect(queryFixedNote(editor)).toBeNull();
    expect(choice(editor, "Fluid").getAttribute("aria-checked")).toBe("true");
    expect(
      (within(editor).getByLabelText("On small screens") as HTMLInputElement)
        .value
    ).toBe("8");
  });

  it("switched to Fixed, is told what it keeps as it is said, and Escape cancels", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SIZES} onChange={onChange} />);
    const editor = await openEditor(/^Soft/);
    fireEvent.click(choice(editor, "Fixed"));
    // Announced as it appears, and each button says what it answers.
    const status = fixedNote(editor);
    expect(status.textContent).toBe("Fixed keeps 16px on every screen.");
    expect(status.getAttribute("role")).toBe("status");
    const keep = within(editor).getByRole("button", { name: "Keep 16px" });
    const cancel = within(editor).getByRole("button", { name: "Cancel" });
    expect(keep.getAttribute("aria-describedby")).toBe(status.id);
    expect(cancel.getAttribute("aria-describedby")).toBe(status.id);
    fireEvent.keyDown(keep, { key: "Escape" });
    expect(queryFixedNote(editor)).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    // Only the question went: the editor around it is still open.
    expect(editor.isConnected).toBe(true);
    expect(choice(editor, "Fluid").getAttribute("aria-checked")).toBe("true");
  });

  it("switched to Fixed by the keyboard, cancels on Escape where focus stays, closing nothing else", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SIZES} onChange={onChange} />);
    const editor = await openEditor(/^Soft/);
    const fixed = choice(editor, "Fixed");
    fireEvent.click(fixed);
    // CONTROL: the question is asked.
    expect(fixedNote(editor)).toBeTruthy();
    // Pressing Fixed moves no focus: Escape is pressed on the choice itself.
    fireEvent.keyDown(fixed, { key: "Escape" });
    expect(queryFixedNote(editor)).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    // Only the question went: the editor around it is still open.
    expect(editor.isConnected).toBe(true);
    expect(choice(editor, "Fluid").getAttribute("aria-checked")).toBe("true");
  });

  it("made Fixed, then Fluid again, gets back the two sizes it had", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SIZES} onChange={onChange} />);
    const editor = await openEditor(/^Soft/);
    fireEvent.click(choice(editor, "Fixed"));
    fireEvent.click(within(editor).getByRole("button", { name: "Keep 16px" }));
    fireEvent.click(choice(editor, "Fluid"));
    const soft = savedSet(onChange).tokens.find(
      token => token.name === "radius.soft"
    );
    // Not 16px at both ends, which a Fixed 16px would grow from.
    expect(soft?.fluid).toEqual({ small: 8, large: 16 });
    expect(soft?.values.light).toBe(fluidValue({ small: 8, large: 16 }, RANGE));
  });

  it("in H1's own editor, beside its line height, keeps 48px on Keep and gets 32 to 48px back on Fluid", async () => {
    // A new site's H1, paired with its line height as the Text tab lists it.
    const heading: SiteTokenSet = {
      tokens: [
        {
          name: "font-size.h1",
          kind: "dimension",
          values: { light: fluidValue({ small: 32, large: 48 }, RANGE) },
          fluid: { small: 32, large: 48 },
        },
        { name: "line-height.h1", kind: "number", values: { light: "1.2" } },
      ],
    };
    const onChange = vi.fn();
    render(<Hosted tokens={heading} onChange={onChange} />);
    const editor = await openEditor(/^H1/);
    // CONTROL: the pair's editor, with its line height beside the size.
    expect(within(editor).getByLabelText("Line height, light")).toHaveProperty(
      "value",
      "1.2"
    );

    fireEvent.click(choice(editor, "Fixed"));
    expect(fixedNote(editor).textContent).toContain(
      "Fixed keeps 48px on every screen."
    );
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(within(editor).getByRole("button", { name: "Keep 48px" }));
    expect(savedValue(onChange, "font-size.h1")).toBe("48px");

    fireEvent.click(choice(editor, "Fluid"));
    const h1 = savedSet(onChange).tokens.find(
      token => token.name === "font-size.h1"
    );
    expect(h1?.fluid).toEqual({ small: 32, large: 48 });
    expect(h1?.values.light).toBe(fluidValue({ small: 32, large: 48 }, RANGE));
    // The line height is left as it was.
    expect(savedValue(onChange, "line-height.h1")).toBe("1.2");
  });

  it("made Fixed and then changed, grows from its new size when made Fluid", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SIZES} onChange={onChange} />);
    const editor = await openEditor(/^Soft/);
    fireEvent.click(choice(editor, "Fixed"));
    fireEvent.click(within(editor).getByRole("button", { name: "Keep 16px" }));
    enter(within(editor).getByLabelText("Light"), "12");
    fireEvent.click(choice(editor, "Fluid"));
    const soft = savedSet(onChange).tokens.find(
      token => token.name === "radius.soft"
    );
    expect(soft?.fluid).toEqual({ small: 12, large: 12 });
  });

  it("never draws the Light label on a size, which has no dark value", async () => {
    render(<Hosted tokens={SIZES} />);
    for (const row of [/^Gap/, /^Lead/]) {
      const editor = await openEditor(row);
      const shown = within(editor)
        .queryAllByText(/^Light$/)
        .filter(label => !label.classList.contains("nx-sr-only"));
      expect(shown).toEqual([]);
      expect(within(editor).queryByText(/^Dark$/)).toBeNull();
      fireEvent.keyDown(editor, { key: "Escape" });
    }
  });

  it("keeps Light and Dark on a color", async () => {
    render(<Hosted tokens={SIZES} />);
    const editor = await openEditor(/^Brand/);
    expect(
      within(editor)
        .getAllByText(/^Light$/)
        .some(label => !label.classList.contains("nx-sr-only"))
    ).toBe(true);
    expect(within(editor).getAllByText(/^Dark$/).length).toBeGreaterThan(0);
  });
});

describe("a fluid value no editor made", () => {
  it("reads Custom fluid size with its smallest and largest, never its code", async () => {
    render(<Hosted tokens={SIZES} />);
    const editor = await openEditor(/^Section padding \(top and bottom\)/);
    expect(editor.textContent).toContain("Custom fluid size");
    expect(editor.textContent).toContain("48px to 80px");
    expect(everythingIn(editor)).not.toContain("clamp(");
    // Neither Fixed nor Fluid: it is neither until the author picks one.
    expect(choice(editor, "Fixed").getAttribute("aria-checked")).toBe("false");
    expect(choice(editor, "Fluid").getAttribute("aria-checked")).toBe("false");
  });

  it("switched to Fluid, becomes its nearest two sizes", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SIZES} onChange={onChange} />);
    const editor = await openEditor(/^Section padding \(top and bottom\)/);
    fireEvent.click(choice(editor, "Fluid"));
    const padding = savedSet(onChange).tokens.find(
      token => token.name === "space.section-y"
    );
    // 2rem + 4vw is 46.4px at 360px, held to 48px; 83.2px at 1280px, held
    // to 80px.
    expect(padding?.fluid).toEqual({ small: 48, large: 80 });
    expect(padding?.values.light).toBe(
      fluidValue({ small: 48, large: 80 }, RANGE)
    );
    expect(everythingIn(editor)).not.toContain("clamp(");
  });
});

describe("a fluid value no editor made, growing past the screen sizes", () => {
  // 2vw is 7.2px at 360px, held to 16px, and 25.6px at 1280px; it reaches
  // its largest, 48px, only at 2400px.
  const wide: SiteTokenSet = {
    tokens: [
      {
        name: "space.wide",
        kind: "dimension",
        values: { light: "clamp(1rem, 2vw, 3rem)" },
      },
    ],
  };

  it("says its own smallest and largest sizes", async () => {
    render(<Hosted tokens={wide} />);
    const editor = await openEditor(/^Wide/);
    expect(editor.textContent).toContain("16px to 48px");
  });

  it("switched to Fluid, becomes what it is at the two screen sizes", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={wide} onChange={onChange} />);
    const editor = await openEditor(/^Wide/);
    fireEvent.click(choice(editor, "Fluid"));
    expect(savedSet(onChange).tokens[0]?.fluid).toEqual({
      small: 16,
      large: 26,
    });
  });
});

describe("switching a custom fluid value to Fixed", () => {
  // 4rem - 2vw is 56.8px at 360px, held to its largest, 48px, and 38.4px at
  // 1280px; its lowest bound, 16px, is what it shrinks to far wider.
  const shrinking: SiteTokenSet = {
    tokens: [
      {
        name: "space.shrink",
        kind: "dimension",
        values: { light: "clamp(1rem, 4rem - 2vw, 3rem)" },
      },
    ],
  };

  it("keeps what it is on a large screen, not its highest or lowest bound", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={shrinking} onChange={onChange} />);
    const editor = await openEditor(/^Shrink/);
    fireEvent.click(choice(editor, "Fixed"));
    expect(fixedNote(editor).textContent).toContain(
      "Fixed keeps 38px on every screen."
    );
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(within(editor).getByRole("button", { name: "Keep 38px" }));
    expect(savedValue(onChange, "space.shrink")).toBe("38px");
  });

  it("made Fixed, then Fluid again, gets back the value as it was written", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={shrinking} onChange={onChange} />);
    const editor = await openEditor(/^Shrink/);
    fireEvent.click(choice(editor, "Fixed"));
    fireEvent.click(within(editor).getByRole("button", { name: "Keep 38px" }));
    fireEvent.click(choice(editor, "Fluid"));
    expect(savedValue(onChange, "space.shrink")).toBe(
      "clamp(1rem, 4rem - 2vw, 3rem)"
    );
  });
});

describe("switching a fixed size to Fluid", () => {
  it("starts from the exact size, unrounded", async () => {
    const onChange = vi.fn();
    const exact: SiteTokenSet = {
      tokens: [
        { name: "space.fine", kind: "dimension", values: { light: "14.4px" } },
      ],
    };
    render(<Hosted tokens={exact} onChange={onChange} />);
    const editor = await openEditor(/^Fine/);
    fireEvent.click(choice(editor, "Fluid"));
    expect(savedSet(onChange).tokens[0]?.fluid).toEqual({
      small: 14.4,
      large: 14.4,
    });
  });

  it.each(["0px", "-8px", "50%"])(
    "from %s, which no fluid size grows from, starts at 16px and writes a size the site keeps",
    async light => {
      const onChange = vi.fn();
      const odd: SiteTokenSet = {
        tokens: [{ name: "space.odd", kind: "dimension", values: { light } }],
      };
      render(<Hosted tokens={odd} onChange={onChange} />);
      const editor = await openEditor(/^Odd/);
      fireEvent.click(choice(editor, "Fluid"));
      const saved = savedSet(onChange);
      expect(saved.tokens[0]?.fluid).toEqual({ small: 16, large: 16 });
      expect(emitTokenBlocks(saved, ":root").issues).toEqual([]);
    }
  );
});

describe("a size that still holds a dark value", () => {
  it("keeps its Light and Dark labels, so the two stay told apart", async () => {
    const held: SiteTokenSet = {
      tokens: [
        {
          name: "space.gap",
          kind: "dimension",
          values: { light: "16px", dark: "12px" },
        },
      ],
    };
    render(<Hosted tokens={held} />);
    const editor = await openEditor(/^Gap/);
    const drawn = (text: RegExp): HTMLElement[] =>
      within(editor)
        .queryAllByText(text)
        .filter(label => !label.classList.contains("nx-sr-only"));
    expect(drawn(/^Light$/).length).toBe(1);
    expect(drawn(/^Dark$/).length).toBe(1);
  });
});

describe("a radius", () => {
  it("stored fluid, opens on Fluid with its two sizes", async () => {
    render(<Hosted tokens={SIZES} />);
    const editor = await openEditor(/^Soft/);
    expect(choice(editor, "Fluid").getAttribute("aria-checked")).toBe("true");
    expect(
      (within(editor).getByLabelText("On small screens") as HTMLInputElement)
        .value
    ).toBe("8");
    expect(
      (within(editor).getByLabelText("On large screens") as HTMLInputElement)
        .value
    ).toBe("16");
  });

  it("stored fluid, is still written into the site's stylesheet", () => {
    const { css } = emitTokenBlocks(SIZES, ":root");
    expect(css).toContain(
      `--site-radius-soft:${fluidValue({ small: 8, large: 16 }, RANGE)}`
    );
  });

  it("made fluid in its editor, is written into the site's stylesheet", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SIZES} onChange={onChange} />);
    const editor = await openEditor(/^Md/);
    fireEvent.click(choice(editor, "Fluid"));
    enter(within(editor).getByLabelText("On large screens"), "12");
    const { css } = emitTokenBlocks(savedSet(onChange), ":root");
    expect(css).toContain(
      `--site-radius-md:${fluidValue({ small: 8, large: 12 }, RANGE)}`
    );
  });
});

describe("a new size", () => {
  /**
   * Presses a group's add row and returns the form it opens. By its group,
   * since Spacing steps has an "Add spacing" of its own.
   */
  const form = (
    group: string,
    label: string,
    title: string
  ): Promise<HTMLElement> => {
    const list = document.querySelector<HTMLElement>(`[data-group="${group}"]`);
    if (list === null) throw new Error(`no group ${group}`);
    return openAddForm(
      within(list).getByRole("button", { name: label }),
      title
    );
  };

  it.each([
    // In px whatever the kind, a type size too, whose built-in ones are in
    // rem: "20" typed into an empty rem field would be text 320px tall.
    ["radius", "Add radius", "New radius", "Value", "px"],
    ["spacing", "Add spacing", "New spacing", "Value", "px"],
    ["type", "Add type size", "New type size", "Size", "px"],
  ])(
    "in %s is empty, and a bare number is in px",
    async (group, label, title, field, unit) => {
      const onChange = vi.fn();
      render(<Hosted tokens={SIZES} onChange={onChange} />);
      const editor = await form(group, label, title);
      expect(
        within(editor).getByRole<HTMLInputElement>("textbox", { name: field })
          .value
      ).toBe("");
      fill(editor, field, "12");
      await press(editor, label);
      const added = savedSet(onChange).tokens.filter(
        token => !SIZES.tokens.some(each => each.name === token.name)
      );
      expect(added[0]?.values.light).toBe(`12${unit}`);
    }
  );

  it("a radius can be Fluid from the start", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SIZES} onChange={onChange} />);
    const editor = await form("radius", "Add radius", "New radius");
    expect(choice(editor, "Fixed").getAttribute("aria-checked")).toBe("true");
    fill(editor, "Value", "8");
    fireEvent.click(choice(editor, "Fluid"));
    fill(editor, "On small screens", "8");
    fill(editor, "On large screens", "12");
    await press(editor, "Add radius");
    expect(savedSet(onChange).tokens.at(-1)?.values.light).toBe(
      fluidValue({ small: 8, large: 12 }, RANGE)
    );
  });
});
