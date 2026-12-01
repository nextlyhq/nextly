// @vitest-environment jsdom

/**
 * The Text tab's "Screen sizes for fluid text": the two widths every fluid
 * size grows between, in words a reader knows ("About a phone"), a bar from
 * phone to laptop, the line that says spacing grows between them too, and
 * an example made from the site's own sizes.
 *
 * Driven through the variables view, as an author meets it in the Text tab.
 *
 * @module fluid-range-box.test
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

/** A type size and its line height, as the panel pairs them. */
function typeSize(
  name: string,
  light: string,
  extra: Record<string, unknown> = {}
): SiteTokenSet["tokens"] {
  return [
    {
      name: `font-size.${name}`,
      kind: "dimension",
      values: { light },
      ...extra,
    },
    { name: `line-height.${name}`, kind: "number", values: { light: "1.2" } },
  ];
}

const FLUID_H1: SiteTokenSet = {
  tokens: [
    ...typeSize("h1", fluidValue({ small: 32, large: 48 }, RANGE), {
      fluid: { small: 32, large: 48 },
    }),
    ...typeSize("h2", "1.75rem"),
  ],
};

const FIXED_H1: SiteTokenSet = {
  tokens: [
    ...typeSize("h1", "2.25rem"),
    ...typeSize("h2", "1.75rem"),
    // A fluid size written by hand, not with the editor: read at the range's
    // two ends, 20px and 28px.
    ...typeSize("lead", fluidValue({ small: 20, large: 28 }, RANGE)),
  ],
};

const NONE_FLUID: SiteTokenSet = {
  tokens: [...typeSize("h1", "2.25rem"), ...typeSize("h2", "1.75rem")],
};

function box(): HTMLElement {
  return screen.getByRole("region", { name: "Screen sizes for fluid text" });
}

describe("Screen sizes for fluid text", () => {
  it("names the two widths in px, each with the screen it is about", () => {
    render(<Hosted tokens={FLUID_H1} groups={["type", "fonts"]} />);
    const here = box();
    const starts = within(here).getByLabelText("Starts growing at");
    const stops = within(here).getByLabelText("Stops growing at");
    expect((starts as HTMLInputElement).value).toBe("360");
    expect((stops as HTMLInputElement).value).toBe("1280");
    expect(here.textContent).toContain("About a phone");
    expect(here.textContent).toContain("About a laptop");
    // Each width's unit, beside its number.
    expect(starts.parentElement?.textContent).toContain("px");
    expect(stops.parentElement?.textContent).toContain("px");
  });

  it("draws a bar from a phone to a laptop that marks both widths", () => {
    render(<Hosted tokens={FLUID_H1} groups={["type", "fonts"]} />);
    const bar = box().querySelector(".nx-fluid-box__bar");
    expect(bar).not.toBeNull();
    expect(bar?.getAttribute("aria-hidden")).toBe("true");
    expect(bar?.querySelector(".nx-fluid-box__phone")).not.toBeNull();
    expect(bar?.querySelector(".nx-fluid-box__laptop")).not.toBeNull();
    const marks = [...(bar?.querySelectorAll(".nx-fluid-box__mark") ?? [])];
    expect(marks.map(mark => mark.textContent)).toEqual(["360px", "1280px"]);
  });

  it("says fluid spacing grows between the same widths", () => {
    render(<Hosted tokens={FLUID_H1} groups={["type", "fonts"]} />);
    expect(box().textContent).toContain(
      "Fluid spacing uses the same screen sizes."
    );
  });

  it("gives Heading 1 as its example while H1 is fluid", () => {
    render(<Hosted tokens={FLUID_H1} groups={["type", "fonts"]} />);
    expect(box().textContent).toContain(
      "For example, Heading 1 is 32px on a 360px screen and grows to 48px on a 1280px screen"
    );
  });

  it("gives the first fluid type size while H1 is fixed", () => {
    render(<Hosted tokens={FIXED_H1} groups={["type", "fonts"]} />);
    expect(box().textContent).toContain(
      "For example, Lead is 20px on a 360px screen and grows to 28px on a 1280px screen"
    );
    expect(box().textContent).not.toContain("Heading 1");
  });

  it("gives no example while no type size is fluid", () => {
    render(<Hosted tokens={NONE_FLUID} groups={["type", "fonts"]} />);
    expect(box().textContent).not.toContain("For example");
  });

  it("follows the widths in its example once they change", () => {
    const onChange = vi.fn();
    render(
      <Hosted
        tokens={FLUID_H1}
        groups={["type", "fonts"]}
        onChange={onChange}
      />
    );
    const stops = within(box()).getByLabelText("Stops growing at");
    fireEvent.change(stops, { target: { value: "1440" } });
    fireEvent.blur(stops);
    const saved = onChange.mock.lastCall?.[0] as SiteTokenSet;
    expect(saved.fluidRange).toEqual({ min: 360, max: 1440 });
    // H1 was made with the editor, so it is made again across the new range.
    expect(saved.tokens[0]?.values.light).toBe(
      fluidValue({ small: 32, large: 48 }, { min: 360, max: 1440 })
    );
    expect(box().textContent).toContain("grows to 48px on a 1440px screen");
  });

  it("is not in the other tabs", () => {
    render(<Hosted tokens={FLUID_H1} groups={["spacing", "radius"]} />);
    expect(
      screen.queryByRole("region", { name: "Screen sizes for fluid text" })
    ).toBeNull();
  });
});
