// @vitest-environment jsdom

/**
 * A size's Fluid in Design: two sizes, "On small screens" and "On large
 * screens", the sentence that says what they make, "Change range", and the
 * site's screen sizes it opens beside the editor, the same fields as the
 * Text tab's box.
 */
import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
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
import { TokensPanel, type TokensPanelProps } from "./tokens-panel";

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

const RANGE = { min: 360, max: 1280 };

const SITE: SiteTokenSet = {
  tokens: [
    { name: "space.gap", kind: "dimension", values: { light: "1rem" } },
    {
      name: "space.hero",
      kind: "dimension",
      values: { light: "clamp(1rem, 0.875rem + 0.5vw, 1.25rem)" },
    },
    { name: "font-size.lead", kind: "dimension", values: { light: "18px" } },
    { name: "line-height.lead", kind: "number", values: { light: "1.4" } },
  ],
};

/** Opens a size's editor and switches it to Fluid. */
async function fluidFor(row: RegExp): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name: row }));
  const editor = await screen.findByRole("dialog");
  fireEvent.click(within(editor).getByRole("radio", { name: "Fluid" }));
  return within(editor).getByRole("group", { name: "Fluid size" });
}

/** Types a width into a field and leaves it. */
function enter(field: HTMLElement, value: string): void {
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
}

describe("a size's Fluid", () => {
  it("writes the two sizes as each is left, and says what they make", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    const fluid = await fluidFor(/^Gap,/);
    enter(within(fluid).getByLabelText("On large screens"), "24");
    expect(fluid.textContent).toContain(
      "16px at 360px, growing to 24px at 1280px"
    );
    const saved = onChange.mock.lastCall?.[0] as SiteTokenSet;
    expect(saved.tokens[0]?.values.light).toBe(
      fluidValue({ small: 16, large: 24 }, RANGE)
    );
    expect(saved.tokens[0]?.fluid).toEqual({ small: 16, large: 24 });
  });

  it("writes nothing for a size that isn't one", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    const fluid = await fluidFor(/^Gap,/);
    const writes = onChange.mock.calls.length;
    enter(within(fluid).getByLabelText("On large screens"), "wide");
    expect(onChange.mock.calls.length).toBe(writes);
    expect(fluid.textContent).toContain("Type two sizes in px.");
  });

  it("is offered on a type size, for its size", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={SITE} onChange={onChange} />);
    const fluid = await fluidFor(/^Lead,/);
    enter(within(fluid).getByLabelText("On large screens"), "22");
    const saved = onChange.mock.lastCall?.[0] as SiteTokenSet;
    const lead = saved.tokens.find(token => token.name === "font-size.lead");
    expect(lead?.fluid).toEqual({ small: 18, large: 22 });
  });

  it("can't be switched or its range changed where the variables are read-only", async () => {
    render(<Hosted tokens={SITE} readOnly />);
    fireEvent.click(screen.getByRole("button", { name: /^Gap,/ }));
    const editor = await screen.findByRole("dialog");
    expect(
      within(editor).getByRole("radio", { name: "Fluid" }).closest("fieldset")
        ?.disabled
    ).toBe(true);
    expect(
      within(editor).queryByRole("button", { name: "Change range" })
    ).toBeNull();
  });
});

describe("the site's fluid range", () => {
  const made: SiteTokenSet = {
    tokens: [
      {
        name: "font-size.lead",
        kind: "dimension",
        values: { light: fluidValue({ small: 16, large: 20 }, RANGE) },
        fluid: { small: 16, large: 20 },
      },
      { name: "line-height.lead", kind: "number", values: { light: "1.4" } },
      { name: "space.gap", kind: "dimension", values: { light: "1rem" } },
    ],
  };

  /** The Text tab's screen sizes. */
  function textTabRange(): HTMLElement {
    return within(
      screen.getByRole("region", { name: "Fluid text range" })
    ).getByRole("group", { name: "Fluid text range" });
  }

  it("is set in the Text tab, and remakes the sizes made fluid", () => {
    const onChange = vi.fn();
    render(
      <Hosted tokens={made} groups={["type", "fonts"]} onChange={onChange} />
    );
    const range = textTabRange();
    expect(
      (within(range).getByLabelText("Starts growing at") as HTMLInputElement)
        .value
    ).toBe("360");
    enter(within(range).getByLabelText("Stops growing at"), "1440");
    const saved = onChange.mock.lastCall?.[0] as SiteTokenSet;
    expect(saved.fluidRange).toEqual({ min: 360, max: 1440 });
    expect(saved.tokens[0]?.values.light).toBe(
      fluidValue({ small: 16, large: 20 }, { min: 360, max: 1440 })
    );
  });

  it("offers no Change range where the site's code locks the range, and still takes the sizes", async () => {
    render(
      <Hosted
        tokens={made}
        fluidRangeFromCode={{
          code: { min: 360, max: 1280 },
          changed: false,
          locked: true,
        }}
      />
    );
    const fluid = await fluidFor(/^Gap,/);
    expect(
      within(fluid).queryByRole("button", { name: "Change range" })
    ).toBeNull();
    expect(within(fluid).getByLabelText("On large screens")).toBeTruthy();
  });

  it("opens beside a spacing's editor from Change range, with the same fields", async () => {
    const onChange = vi.fn();
    render(<Hosted tokens={made} onChange={onChange} />);
    const fluid = await fluidFor(/^Gap,/);
    fireEvent.click(
      within(fluid).getByRole("button", { name: "Change range" })
    );
    const popup = await screen.findByRole("dialog", {
      name: "Fluid text range",
    });
    // Its own popup, not a part of the editor.
    expect(fluid.contains(popup)).toBe(false);
    expect(popup.textContent).toContain("About a phone");
    expect(popup.textContent).toContain("About a laptop");
    enter(within(popup).getByLabelText("Starts growing at"), "320");
    const saved = onChange.mock.lastCall?.[0] as SiteTokenSet;
    expect(saved.fluidRange).toEqual({ min: 320, max: 1280 });
    // The type size made fluid is made again across the new range.
    expect(saved.tokens[0]?.values.light).toBe(
      fluidValue({ small: 16, large: 20 }, { min: 320, max: 1280 })
    );
  });

  it("refuses a range that doesn't start before it stops, saying why", () => {
    const onChange = vi.fn();
    render(
      <Hosted tokens={made} groups={["type", "fonts"]} onChange={onChange} />
    );
    const range = textTabRange();
    const starts = within(range).getByLabelText("Starts growing at");
    enter(starts, "1600");
    expect(onChange).not.toHaveBeenCalled();
    expect(starts.getAttribute("aria-invalid")).toBe("true");
    expect(within(range).getByRole("status").textContent).toBe(
      "Starts growing at must be the smaller width, both in px."
    );
  });

  it("saves the range both fields show, once a refused one is put right by the other", () => {
    // A refused width stays typed in its field. Setting the other past it
    // makes the pair a range, and that pair is what is saved: never the
    // stored width beside the typed one.
    const onChange = vi.fn();
    render(
      <Hosted tokens={made} groups={["type", "fonts"]} onChange={onChange} />
    );
    const range = textTabRange();
    const starts = within(range).getByLabelText("Starts growing at");
    enter(starts, "1600");
    enter(within(range).getByLabelText("Stops growing at"), "1920");
    const saved = onChange.mock.lastCall?.[0] as SiteTokenSet;
    expect(saved.fluidRange).toEqual({ min: 1600, max: 1920 });
    expect(starts.getAttribute("aria-invalid")).toBeNull();
  });

  it("keeps a refused field marked while the other is changed and the pair is still no range", () => {
    const onChange = vi.fn();
    render(
      <Hosted tokens={made} groups={["type", "fonts"]} onChange={onChange} />
    );
    const range = textTabRange();
    enter(within(range).getByLabelText("Starts growing at"), "1600");
    enter(within(range).getByLabelText("Stops growing at"), "1500");
    expect(onChange).not.toHaveBeenCalled();
    expect(
      within(range)
        .getAllByRole("textbox")
        .some(field => field.getAttribute("aria-invalid") === "true")
    ).toBe(true);
  });
});
