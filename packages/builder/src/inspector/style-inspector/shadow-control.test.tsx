// @vitest-environment jsdom

/**
 * The shadow control: a layer's fields each write the stored CSS, layers are
 * added, moved and removed, a preview shows the result in light and dark,
 * and "Edit as CSS" reads typed CSS back into the fields, or keeps it as CSS
 * where it cannot.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import { fireEvent, render, screen, within } from "@testing-library/react";
import * as React from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { CssNamesContext } from "../css-names-context";
import { ShadowControl } from "./shadow-control";

const TOKENS: SiteTokenSet = {
  tokens: [
    {
      name: "color.text",
      kind: "color",
      values: { light: "#111111", dark: "#eeeeee" },
    },
    {
      name: "color.background",
      kind: "color",
      values: { light: "#ffffff", dark: "#000000" },
    },
  ],
};

const ONE = "0 4px 12px rgba(0, 0, 0, 0.2)";

/** The control over a value it keeps, as a host does, with every write seen. */
function Host({
  initial,
  onWrite = () => {},
  readOnly = false,
}: {
  initial: string;
  onWrite?: (css: string) => void;
  readOnly?: boolean;
}): React.JSX.Element {
  const [value, setValue] = React.useState(initial);
  return (
    <ShadowControl
      label="Shadow"
      value={value}
      tokens={TOKENS}
      readOnly={readOnly}
      writesOf={css => `--site-shadow-card: ${css}`}
      names={["--site-shadow-card"]}
      onCommit={css => {
        onWrite(css);
        setValue(css);
      }}
    />
  );
}

/** Types into a field and leaves it. */
function enter(field: HTMLElement, value: string): void {
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
}

function layer(n: number): HTMLElement {
  return screen.getByRole("group", { name: `Layer ${n}` });
}

beforeAll(() => {
  // The colour picker scrolls its list and captures the pointer; jsdom does
  // neither.
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => {};
  // Radix measures its slider; jsdom has no ResizeObserver.
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

describe("a layer's fields", () => {
  it.each([
    ["Across", "2", "2px 4px 12px rgba(0, 0, 0, 0.2)"],
    ["Down", "-3", "0 -3px 12px rgba(0, 0, 0, 0.2)"],
    ["Blur", "20", "0 4px 20px rgba(0, 0, 0, 0.2)"],
    ["Spread", "1", "0 4px 12px 1px rgba(0, 0, 0, 0.2)"],
  ])("%s writes the stored shadow", (label, typed, written) => {
    const onWrite = vi.fn();
    render(<Host initial={ONE} onWrite={onWrite} />);
    enter(within(layer(1)).getByLabelText(label), typed);
    expect(onWrite).toHaveBeenLastCalledWith(written);
  });

  it("Colour writes the colour typed", () => {
    const onWrite = vi.fn();
    render(<Host initial={ONE} onWrite={onWrite} />);
    const colour = within(layer(1)).getByLabelText("Color");
    fireEvent.change(colour, { target: { value: "#ff0000" } });
    fireEvent.keyDown(colour, { key: "Enter" });
    expect(onWrite).toHaveBeenLastCalledWith("0 4px 12px #ff0000");
  });

  it("Inside draws the layer inside the box", () => {
    const onWrite = vi.fn();
    render(<Host initial={ONE} onWrite={onWrite} />);
    fireEvent.click(
      within(layer(1)).getByRole("switch", { name: "Inside the block" })
    );
    expect(onWrite).toHaveBeenLastCalledWith(`inset ${ONE}`);
  });

  it("shows an unset blur and spread as 0, which is what CSS draws", () => {
    render(<Host initial="2px 2px" />);
    for (const label of ["Blur", "Spread"]) {
      expect(
        (within(layer(1)).getByLabelText(label) as HTMLInputElement).placeholder
      ).toBe("0");
    }
  });

  it("refuses a negative blur where it is typed, saying why", () => {
    const onWrite = vi.fn();
    render(<Host initial={ONE} onWrite={onWrite} />);
    enter(within(layer(1)).getByLabelText("Blur"), "-4");
    expect(onWrite).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("negative blur");
  });
});

describe("layers", () => {
  it("adds a layer, moves it and removes one", () => {
    const onWrite = vi.fn();
    render(<Host initial={ONE} onWrite={onWrite} />);
    fireEvent.click(screen.getByRole("button", { name: "+ Add layer" }));
    expect(onWrite).toHaveBeenLastCalledWith(
      `${ONE}, 0 4px 12px rgba(0, 0, 0, 0.12)`
    );
    fireEvent.click(screen.getByRole("button", { name: "Move layer 2 up" }));
    expect(onWrite).toHaveBeenLastCalledWith(
      `0 4px 12px rgba(0, 0, 0, 0.12), ${ONE}`
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove layer 1" }));
    expect(onWrite).toHaveBeenLastCalledWith(ONE);
  });

  it("writes no shadow once the last layer is removed", () => {
    const onWrite = vi.fn();
    render(<Host initial={ONE} onWrite={onWrite} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove layer 1" }));
    expect(onWrite).toHaveBeenLastCalledWith("none");
  });

  it("offers no change where the shadow is read-only", () => {
    render(<Host initial={ONE} readOnly />);
    expect(screen.queryByRole("button", { name: "+ Add layer" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit as CSS" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Remove layer/ })).toBeNull();
  });
});

describe("the preview", () => {
  function cards(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>(".nx-shadow__card")];
  }

  it("shows the shadow in light alone where nothing in it changes for dark", () => {
    render(<Host initial={ONE} />);
    expect(cards().map(card => card.dataset.mode)).toEqual(["light"]);
    expect(cards()[0]?.style.boxShadow).toContain("12px");
  });

  it("edges each card with a neutral line inside it, which the shadow drawn on it does not replace", () => {
    render(<Host initial="0 2px 4px var(--site-color-text)" />);
    // jsdom applies no stylesheet, so the card's rule is read: the shadow is
    // the card's own inline box-shadow, so the edge is an outline drawn just
    // inside the card, in the panel's border colour for light and dark, and
    // a white card on a white site still shows where it ends.
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../styles/shadow.css"),
      "utf8"
    );
    const rule = /(?:^|\n)\.nx-shadow__card\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/outline:\s*1px solid var\(--nx-border\);/);
    expect(rule).toMatch(/outline-offset:\s*-1px;/);
    for (const card of cards()) {
      expect(card.style.outline).toBe("");
      expect(card.style.boxShadow).not.toBe("");
    }
  });

  it("shows it in dark too, in the dark value of a colour variable it uses", () => {
    render(<Host initial="0 2px 4px var(--site-color-text)" />);
    expect(cards().map(card => card.dataset.mode)).toEqual(["light", "dark"]);
    expect(cards()[0]?.style.boxShadow).toBe("0 2px 4px #111111");
    expect(cards()[1]?.style.boxShadow).toBe("0 2px 4px #eeeeee");
  });
});

describe("Edit as CSS", () => {
  it("reads typed CSS back into the fields", () => {
    const onWrite = vi.fn();
    render(<Host initial={ONE} onWrite={onWrite} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit as CSS" }));
    const typed = "inset 0 1px 0 rgba(255,255,255,.2), 0 2px 4px #0003";
    enter(screen.getByRole("textbox", { name: "Shadow as CSS" }), typed);
    expect(onWrite).toHaveBeenLastCalledWith(typed);
    expect(
      within(layer(1))
        .getByRole("switch", { name: "Inside the block" })
        .getAttribute("aria-checked")
    ).toBe("true");
    expect(layer(2)).toBeDefined();
  });

  it("keeps CSS it can't show as fields as typed, and says so", () => {
    const onWrite = vi.fn();
    render(<Host initial={ONE} onWrite={onWrite} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit as CSS" }));
    const typed = "calc(1px + 1px) 2px 4px #000";
    enter(screen.getByRole("textbox", { name: "Shadow as CSS" }), typed);
    expect(onWrite).toHaveBeenLastCalledWith(typed);
    expect(
      (
        screen.getByRole("textbox", {
          name: "Shadow as CSS",
        }) as HTMLTextAreaElement
      ).value
    ).toBe(typed);
    expect(
      screen.getByText("Shown as CSS because it can't be shown as fields")
    ).toBeDefined();
    expect(screen.queryByRole("group", { name: "Layer 1" })).toBeNull();
  });

  it("opens a stored shadow it can't show as fields as CSS", () => {
    render(<Host initial="var(--elsewhere)" />);
    expect(
      screen.getByText("Shown as CSS because it can't be shown as fields")
    ).toBeDefined();
  });

  it("still checks CSS it keeps, and writes nothing it refuses", () => {
    const onWrite = vi.fn();
    render(<Host initial={ONE} onWrite={onWrite} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit as CSS" }));
    const field = screen.getByRole("textbox", { name: "Shadow as CSS" });
    enter(field, "0 4px 12pxred");
    expect(onWrite).not.toHaveBeenCalled();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toContain(
      '"12pxred", which is not a size or a colour'
    );
  });
});

describe("what it writes", () => {
  it("shows the CSS a field writes on hover", async () => {
    render(<Host initial={ONE} />);
    fireEvent.pointerMove(within(layer(1)).getByLabelText("Blur"));
    const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
    expect(tip.textContent).toContain(`--site-shadow-card: ${ONE}`);
  });

  it("prints the CSS name inline while Show CSS names is on", () => {
    render(
      <CssNamesContext.Provider value={{ shown: true, set: () => {} }}>
        <Host initial={ONE} />
      </CssNamesContext.Provider>
    );
    expect(document.querySelector(".nx-css-names")?.textContent).toBe(
      "--site-shadow-card"
    );
  });
});

describe("the sliders", () => {
  /** A slider's thumb in the first layer, by its name. */
  const thumb = (name: string): HTMLElement =>
    within(layer(1)).getByRole("slider", { name });

  it.each([
    ["Across slider", "1px 4px 12px rgba(0, 0, 0, 0.2)"],
    ["Down slider", "0 5px 12px rgba(0, 0, 0, 0.2)"],
    ["Blur slider", "0 4px 13px rgba(0, 0, 0, 0.2)"],
    ["Spread slider", "0 4px 12px 1px rgba(0, 0, 0, 0.2)"],
  ])("%s moves its size's number and keeps its unit", (name, written) => {
    const onWrite = vi.fn();
    render(<Host initial={ONE} onWrite={onWrite} />);
    fireEvent.keyDown(thumb(name), { key: "ArrowRight" });
    expect(onWrite).toHaveBeenLastCalledWith(written);
  });

  it("moves a size in rem by a sixteenth, in rem", () => {
    const onWrite = vi.fn();
    render(<Host initial="0 0.25rem 1rem #000000" onWrite={onWrite} />);
    fireEvent.keyDown(thumb("Down slider"), { key: "ArrowRight" });
    expect(onWrite).toHaveBeenLastCalledWith("0 0.3125rem 1rem #000000");
  });

  it("draws a colour variable at an opacity, still through its variable", () => {
    const onWrite = vi.fn();
    render(
      <Host initial="0 4px 12px var(--site-color-text)" onWrite={onWrite} />
    );
    const opacity = thumb("Opacity of layer 1's color");
    expect(opacity.getAttribute("aria-valuetext")).toBe("100 percent");
    fireEvent.keyDown(opacity, { key: "PageDown" });
    expect(onWrite).toHaveBeenLastCalledWith(
      "0 4px 12px color-mix(in srgb, var(--site-color-text) 90%, transparent)"
    );
  });

  it("reads a stored opacity back onto its slider", () => {
    render(
      <Host initial="0 4px 12px color-mix(in srgb, var(--site-color-text) 10%, transparent)" />
    );
    expect(
      thumb("Opacity of layer 1's color").getAttribute("aria-valuetext")
    ).toBe("10 percent");
  });

  it("writes the colour whole again at 100%", () => {
    const onWrite = vi.fn();
    render(
      <Host
        initial="0 4px 12px color-mix(in srgb, #000000 95%, transparent)"
        onWrite={onWrite}
      />
    );
    fireEvent.keyDown(thumb("Opacity of layer 1's color"), { key: "End" });
    expect(onWrite).toHaveBeenLastCalledWith("0 4px 12px #000000");
  });

  it("holds the opacity while the layer sets no colour", () => {
    render(<Host initial="0 4px 12px" />);
    expect(
      thumb("Opacity of layer 1's color").getAttribute("data-disabled")
    ).not.toBe(null);
  });

  it("keeps the layer's opacity when its colour is picked anew", () => {
    const onWrite = vi.fn();
    render(
      <Host
        initial="0 4px 12px color-mix(in srgb, #000000 10%, transparent)"
        onWrite={onWrite}
      />
    );
    const colour = within(layer(1)).getByLabelText("Color");
    fireEvent.change(colour, { target: { value: "#ff0000" } });
    fireEvent.keyDown(colour, { key: "Enter" });
    expect(onWrite).toHaveBeenLastCalledWith(
      "0 4px 12px color-mix(in srgb, #ff0000 10%, transparent)"
    );
  });
});

describe("a layer's Color, None and Not set", () => {
  /** Opens the first layer's colour picker. */
  const openPicker = (): HTMLElement => {
    fireEvent.click(
      within(layer(1)).getByRole("button", { name: /^Color for layer 1/ })
    );
    return screen.getByRole("listbox", { name: "Site colors" });
  };

  it("None stores no colour to draw, transparent", () => {
    const onWrite = vi.fn();
    render(<Host initial={ONE} onWrite={onWrite} />);
    fireEvent.click(
      within(openPicker()).getByRole("option", { name: "None (transparent)" })
    );
    expect(onWrite).toHaveBeenLastCalledWith("0 4px 12px transparent");
  });

  it("Not set stores no colour at all, so the layer takes the one it inherits", () => {
    const onWrite = vi.fn();
    render(<Host initial={ONE} onWrite={onWrite} />);
    fireEvent.click(
      within(openPicker()).getByRole("option", { name: /^Not set/ })
    );
    expect(onWrite).toHaveBeenLastCalledWith("0 4px 12px");
  });

  it("reads a stored colour at an opacity back from Edit as CSS", () => {
    const onWrite = vi.fn();
    render(<Host initial={ONE} onWrite={onWrite} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit as CSS" }));
    const typed =
      "0 2px 6px color-mix(in srgb, var(--site-color-text) 10%, transparent)";
    enter(screen.getByRole("textbox", { name: "Shadow as CSS" }), typed);
    expect(onWrite).toHaveBeenLastCalledWith(typed);
    expect(
      within(layer(1))
        .getByRole("slider", { name: "Opacity of layer 1's color" })
        .getAttribute("aria-valuetext")
    ).toBe("10 percent");
  });
});

describe("the sliders, at their edges", () => {
  const thumb = (name: string): HTMLElement =>
    within(layer(1)).getByRole("slider", { name });

  it("a key's step writes once and leaves no preview open or thumb held", () => {
    const onPreview = vi.fn();
    const onCommit = vi.fn();
    render(
      <ShadowControl
        label="Shadow"
        value={ONE}
        tokens={TOKENS}
        readOnly={false}
        onCommit={onCommit}
        onPreview={onPreview}
      />
    );
    onPreview.mockClear();
    fireEvent.keyDown(thumb("Blur slider"), { key: "ArrowRight" });
    // Whatever a key's step says to the preview, it ends with none open.
    const previews = onPreview.mock.calls.map(([css]) => css);
    expect(previews.filter(css => css !== null)).toEqual([]);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenLastCalledWith("0 4px 13px rgba(0, 0, 0, 0.2)");
    // The thumb shows the stored size, not a held drag: a second step moves
    // on from it.
    fireEvent.keyDown(thumb("Blur slider"), { key: "ArrowRight" });
    expect(onCommit).toHaveBeenLastCalledWith("0 4px 13px rgba(0, 0, 0, 0.2)");
  });

  it("shows a size typed beyond its usual reach, and steps from it by one", () => {
    const onWrite = vi.fn();
    render(<Host initial="0 4px 200px #000000" onWrite={onWrite} />);
    const blur = thumb("Blur slider");
    expect(blur.getAttribute("aria-valuetext")).toBe("200px");
    fireEvent.keyDown(blur, { key: "ArrowLeft" });
    expect(onWrite).toHaveBeenLastCalledWith("0 4px 199px #000000");
  });

  it("moves a size in REM, spelled in capitals, by a sixteenth", () => {
    const onWrite = vi.fn();
    render(<Host initial="0 0.25REM 1rem #000000" onWrite={onWrite} />);
    fireEvent.keyDown(thumb("Down slider"), { key: "ArrowRight" });
    expect(onWrite).toHaveBeenLastCalledWith("0 0.3125REM 1rem #000000");
  });

  it("steps a size typed beyond its reach back out after stepping it in", () => {
    const onWrite = vi.fn();
    render(<Host initial="0 4px 200px #000000" onWrite={onWrite} />);
    fireEvent.keyDown(thumb("Blur slider"), { key: "ArrowLeft" });
    expect(onWrite).toHaveBeenLastCalledWith("0 4px 199px #000000");
    fireEvent.keyDown(thumb("Blur slider"), { key: "ArrowRight" });
    expect(onWrite).toHaveBeenLastCalledWith("0 4px 200px #000000");
  });

  it("moves a negative size", () => {
    const onWrite = vi.fn();
    render(<Host initial="-2px 4px 12px #000000" onWrite={onWrite} />);
    fireEvent.keyDown(thumb("Across slider"), { key: "ArrowRight" });
    expect(onWrite).toHaveBeenLastCalledWith("-1px 4px 12px #000000");
  });

  it("holds a size in a unit with no reach, which keeps its number field", () => {
    render(<Host initial="0 4px 2vh #000000" />);
    expect(thumb("Blur slider").getAttribute("data-disabled")).not.toBe(null);
    expect(thumb("Down slider").getAttribute("data-disabled")).toBe(null);
  });

  it("drops the opacity where the colour picked is None", () => {
    const onWrite = vi.fn();
    render(
      <Host
        initial="0 4px 12px color-mix(in srgb, #000000 10%, transparent)"
        onWrite={onWrite}
      />
    );
    fireEvent.click(
      within(layer(1)).getByRole("button", { name: /^Color for layer 1/ })
    );
    fireEvent.click(
      within(screen.getByRole("listbox", { name: "Site colors" })).getByRole(
        "option",
        { name: "None (transparent)" }
      )
    );
    expect(onWrite).toHaveBeenLastCalledWith("0 4px 12px transparent");
  });
});
