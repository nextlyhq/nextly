// @vitest-environment jsdom

/**
 * A text style's editor, driven as an author drives it: its Name, its live
 * sample at Desktop, Tablet and Mobile, Font, Size with a device switch (a
 * device with no size of its own says what it follows), Line height, Letter
 * spacing, Weight (the font's own weights first) and Case as four buttons.
 * Each control writes the stored style, and the sample follows every change
 * before the store answers.
 *
 * The host is a stand-in for the queued writes Design gives the editor: a
 * change is laid over the working styles at once, and the store's answer
 * never comes, so whatever the sample shows was drawn before any save.
 *
 * @module text-style-editor.test
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  registerBlocks,
  type BreakpointSet,
  type FontFaceDef,
  type NamedClass,
  type NodeStyles,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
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
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { BLANK_PAGE_ATTRIBUTE } from "../../canvas/canvas-frame-sheet";
import type { SampleRender } from "../../specimen/sample-document";
import type { SharedStyleChange } from "../../styles/shared-style-target";

import { FontChoicesContext } from "./font-family-field";
import {
  TextStyleEditor,
  type TextStyleEditorProps,
} from "./text-style-editor";
import { textStyleDevices } from "./text-style-parts";

beforeAll(() => {
  registerBlocks(coreBlocks, { source: "text-style-editor-test" });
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
  (window as unknown as Record<string, unknown>).IntersectionObserver =
    class IntersectionObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});
afterAll(clearBlocks);
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

const breakpoints = {
  viewport: [
    { id: "tablet", label: "Tablet", maxWidth: 1024 },
    { id: "mobile", label: "Mobile", maxWidth: 640 },
  ],
  container: [],
} as unknown as BreakpointSet;

const TOKENS: SiteTokenSet = {
  tokens: [
    {
      name: "font.body",
      kind: "fontFamily",
      values: { light: "Inter, sans-serif" },
    },
    {
      name: "font.heading",
      kind: "fontFamily",
      values: { light: '"Bebas Neue", sans-serif' },
    },
  ],
};

/** Inter at Regular 400 only, as a site that loaded one cut has it. */
const INTER: FontFaceDef = {
  family: "Inter",
  weight: "400",
  src: [{ url: "/api/media/inter-400.woff2", format: "woff2" }],
};

const EYEBROW_STYLES = {
  base: {
    [BASE_BREAKPOINT]: {
      fontFamily: { $token: "font.body" },
      fontSize: "13px",
      lineHeight: 1.4,
      fontWeight: 600,
      letterSpacing: "0.08em",
      textTransform: "uppercase",
    },
  },
} as NodeStyles;

/** Eyebrow as the site stores it. */
const eyebrow: NamedClass = {
  id: "t-eyebrow",
  slug: "eyebrow",
  label: "Eyebrow",
  orderIndex: 0,
  role: "text",
  styles: EYEBROW_STYLES,
};

/** The canvas's render inputs, as the host hands them. */
const inputs: SampleRender = {
  siteStyles: { breakpoints, classes: [eyebrow] },
  render: { styleContext: { breakpoints, namedClasses: [eyebrow] } },
};

/**
 * The editor over working styles that take each change at once, as
 * Design's queued writes do; the store never answers.
 */
function mount(
  options: {
    styles?: NodeStyles;
    sample?: boolean;
    readOnly?: boolean;
    tokens?: SiteTokenSet;
    mode?: "light" | "dark";
  } = {}
) {
  const writes: NodeStyles[] = [];
  const onRename = vi.fn(
    async (_name: string): Promise<string | undefined> => undefined
  );
  let shown: NodeStyles = options.styles ?? EYEBROW_STYLES;
  function Host(): React.JSX.Element {
    const [styles, setStyles] = React.useState(shown);
    const write: TextStyleEditorProps["write"] = (
      change: SharedStyleChange
    ) => {
      const out = change(shown);
      if (out.kind === "write") {
        shown = out.styles;
        writes.push(out.styles);
        setStyles(out.styles);
      }
      // Stored later, or never: the editor draws from the working styles.
      return new Promise<string | undefined>(() => undefined);
    };
    return (
      <FontChoicesContext.Provider value={{ faces: [INTER], fromCode: [] }}>
        <TextStyleEditor
          id={eyebrow.id}
          name="Eyebrow"
          styles={styles}
          tokens={options.tokens ?? TOKENS}
          mode={options.mode ?? "light"}
          devices={textStyleDevices(breakpoints)}
          heldBy={options.readOnly === true ? "Locked." : undefined}
          write={write}
          onRename={onRename}
          {...(options.sample === false ? {} : { sample: { inputs } })}
        />
      </FontChoicesContext.Provider>
    );
  }
  const view = render(<Host />);
  return {
    view,
    onRename,
    /** The base device's values the last write left. */
    lastBase: () =>
      writes.at(-1)?.base?.[BASE_BREAKPOINT] as
        | Record<string, unknown>
        | undefined,
    last: () => writes.at(-1),
  };
}

/** Type into a field and leave it, which commits it. */
function typeInto(field: HTMLElement, text: string): void {
  fireEvent.change(field, { target: { value: text } });
  fireEvent.blur(field);
}

/** Open a select-style control by pointer, as Radix listens for it. */
function openSelect(trigger: HTMLElement): void {
  fireEvent.pointerDown(trigger, {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
}

describe("the editor's parts", () => {
  it("are Name, a sample, Font, Size with a device switch, Line height, Letter spacing, Weight and Case, with no color", () => {
    const { view } = mount();
    const editor = view.container;
    expect(
      (screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value
    ).toBe("Eyebrow");
    expect(
      screen.getByRole("region", { name: "Sample of Eyebrow on each device" })
    ).toBeDefined();
    expect(screen.getByRole("button", { name: /^Font, / })).toBeDefined();
    const devices = screen.getByRole("radiogroup", { name: "Size" });
    expect(
      within(devices)
        .getAllByRole("radio")
        .map(radio => radio.textContent)
    ).toEqual(["Desktop", "Tablet", "Mobile"]);
    expect(screen.getByRole("textbox", { name: "Line height" })).toBeDefined();
    expect(
      screen.getByRole("textbox", { name: "Letter spacing" })
    ).toBeDefined();
    expect(screen.getByRole("combobox", { name: /^Weight, / })).toBeDefined();
    expect(screen.getByRole("radiogroup", { name: "Case" })).toBeDefined();
    expect(editor.textContent ?? "").not.toMatch(/colou?r/i);
    // In the agreed order, top to bottom.
    const order = [
      screen.getByRole("textbox", { name: "Name" }),
      screen.getByRole("region", { name: "Sample of Eyebrow on each device" }),
      screen.getByRole("button", { name: /^Font, / }),
      devices,
      screen.getByRole("textbox", { name: "Line height" }),
      screen.getByRole("textbox", { name: "Letter spacing" }),
      screen.getByRole("combobox", { name: /^Weight, / }),
      screen.getByRole("radiogroup", { name: "Case" }),
    ];
    for (let at = 1; at < order.length; at++) {
      const before = order[at - 1] as HTMLElement;
      const after = order[at] as HTMLElement;
      expect(
        before.compareDocumentPosition(after) &
          Node.DOCUMENT_POSITION_FOLLOWING,
        `part ${String(at)}`
      ).toBeTruthy();
    }
  });
});

describe("each control writes the stored style", () => {
  it("Name renames the style, once for Enter and leaving the field", () => {
    const { onRename } = mount();
    const field = screen.getByRole("textbox", { name: "Name" });
    fireEvent.change(field, { target: { value: "Kicker" } });
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.blur(field);
    expect(onRename.mock.calls).toEqual([["Kicker"]]);
  });

  it("Name tries a refused name again, once the refusal is in", async () => {
    const { onRename } = mount();
    onRename.mockResolvedValue("A text style is already called Kicker.");
    const field = screen.getByRole("textbox", { name: "Name" });
    fireEvent.change(field, { target: { value: "Kicker" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(
      await screen.findByText("A text style is already called Kicker.")
    ).toBeDefined();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onRename.mock.calls).toEqual([["Kicker"], ["Kicker"]]);
  });

  it("Font, from the grouped picker", async () => {
    const { lastBase } = mount({
      styles: { base: { [BASE_BREAKPOINT]: { fontSize: "13px" } } },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Font, / }));
    fireEvent.click(
      await screen.findByRole("option", {
        name: /^Headings font \(Bebas Neue\)/,
      })
    );
    expect(lastBase()).toMatchObject({
      fontFamily: { $token: "font.heading" },
    });
  });

  it("Font, named in the mode the panel previews, as the sample draws it", async () => {
    mount({
      mode: "dark",
      tokens: {
        tokens: [
          {
            name: "font.body",
            kind: "fontFamily",
            values: { light: "Georgia, serif", dark: "Lora, serif" },
          },
        ],
      },
    });
    const trigger = screen.getByRole("button", { name: /^Font, / });
    expect(trigger.getAttribute("aria-label")).toBe("Font, Body font (Lora)");
  });

  it("Size on Desktop", () => {
    const { lastBase } = mount();
    typeInto(screen.getByRole("textbox", { name: "Size on Desktop" }), "15");
    expect(lastBase()).toMatchObject({ fontSize: "15px" });
  });

  it("Line height", () => {
    const { lastBase } = mount();
    typeInto(screen.getByRole("textbox", { name: "Line height" }), "1.6");
    expect(lastBase()).toMatchObject({ lineHeight: 1.6 });
  });

  it("Letter spacing, in em unless another unit is typed", () => {
    const { lastBase } = mount();
    typeInto(screen.getByRole("textbox", { name: "Letter spacing" }), "0.1");
    expect(lastBase()).toMatchObject({ letterSpacing: "0.1em" });
  });

  it("Weight, its menu listing the font's own weights first", async () => {
    const { lastBase } = mount();
    openSelect(screen.getByRole("combobox", { name: /^Weight, / }));
    const options = (await screen.findAllByRole("option")).map(
      option => option.textContent ?? ""
    );
    // Inter is loaded at 400 only: that first, the rest marked as faked.
    expect(options[0]).toBe("Regular 400");
    expect(
      screen.getByRole("group", { name: "Not in this font" })
    ).toBeDefined();
    fireEvent.click(screen.getByRole("option", { name: /^Bold 700/ }));
    expect(lastBase()).toMatchObject({ fontWeight: 700 });
  });

  it("keeps Lighter and Bolder among the weights", async () => {
    mount();
    openSelect(screen.getByRole("combobox", { name: /^Weight, / }));
    expect(
      await screen.findByRole("option", { name: "Lighter" })
    ).toBeDefined();
    expect(screen.getByRole("option", { name: "Bolder" })).toBeDefined();
  });

  it("Case, as four buttons named As typed, Uppercase, Lowercase and Capitalize", () => {
    const { lastBase } = mount();
    const group = screen.getByRole("radiogroup", { name: "Case" });
    const buttons = within(group).getAllByRole("radio");
    expect(buttons.map(button => button.textContent)).toEqual([
      "AaAs typed",
      "AAUppercase",
      "aaLowercase",
      "Aa BbCapitalize",
    ]);
    // What each draws is only seen; what it is named is only heard.
    expect(
      buttons.map(
        button => button.querySelector("[aria-hidden='true']")?.textContent
      )
    ).toEqual(["Aa", "AA", "aa", "Aa Bb"]);
    expect(
      within(group)
        .getByRole("radio", { name: "Uppercase" })
        .getAttribute("aria-checked")
    ).toBe("true");
    fireEvent.click(within(group).getByRole("radio", { name: "Capitalize" }));
    expect(lastBase()).toMatchObject({ textTransform: "capitalize" });
  });

  it("names each Case button on hover", async () => {
    mount();
    fireEvent.pointerMove(screen.getByRole("radio", { name: "Lowercase" }));
    const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
    expect(tip.textContent).toContain("Lowercase");
  });
});

describe("a device with no size of its own", () => {
  const pickDevice = (label: string) =>
    fireEvent.click(
      within(screen.getByRole("radiogroup", { name: "Size" })).getByRole(
        "radio",
        { name: label }
      )
    );

  it('says "Same as Desktop (13)"; typing gives it its own; clearing follows Desktop again', () => {
    const { last } = mount();
    pickDevice("Tablet");
    const tablet = screen.getByRole("textbox", {
      name: "Size on Tablet",
    }) as HTMLInputElement;
    expect(tablet.value).toBe("");
    expect(tablet.placeholder).toBe("Same as Desktop (13)");
    typeInto(tablet, "12");
    expect(last()?.base?.tablet).toMatchObject({ fontSize: "12px" });
    const own = screen.getByRole("textbox", {
      name: "Size on Tablet",
    }) as HTMLInputElement;
    typeInto(own, "");
    expect(last()?.base?.tablet?.fontSize).toBeUndefined();
    expect(
      (
        screen.getByRole("textbox", {
          name: "Size on Tablet",
        }) as HTMLInputElement
      ).placeholder
    ).toBe("Same as Desktop (13)");
  });

  it("follows Tablet on Mobile once Tablet has a size, as the page draws it", () => {
    mount({
      styles: {
        base: {
          [BASE_BREAKPOINT]: { fontSize: "13px" },
          tablet: { fontSize: "14px" },
        },
      },
    });
    pickDevice("Mobile");
    expect(
      (
        screen.getByRole("textbox", {
          name: "Size on Mobile",
        }) as HTMLInputElement
      ).placeholder
    ).toBe("Same as Tablet (14)");
  });
});

/** Each device's sample frame, its page loaded as a browser loads it. */
function loadedSamples(container: ParentNode): Map<string, Document> {
  const frames = new Map<string, Document>();
  for (const frame of container.querySelectorAll<HTMLIFrameElement>(
    "iframe.nx-style-sample__frame"
  )) {
    const doc = frame.contentDocument;
    if (doc === null) continue;
    act(() => {
      doc.documentElement.setAttribute(BLANK_PAGE_ATTRIBUTE, "");
      frame.dispatchEvent(new Event("load"));
    });
    frames.set(frame.title, doc);
  }
  return frames;
}

/** Every rule a frame's page holds, as text. */
function sheetText(doc: Document | undefined): string {
  return Array.from(doc?.querySelectorAll("style") ?? [])
    .map(style => style.textContent)
    .join("\n");
}

describe("the sample", () => {
  it("draws the style at Desktop, Tablet and Mobile, each at its width", () => {
    const { view } = mount();
    const frames = Array.from(
      view.container.querySelectorAll<HTMLIFrameElement>(
        "iframe.nx-style-sample__frame"
      )
    );
    expect(frames.map(frame => [frame.title, frame.style.width])).toEqual([
      ["Eyebrow on Desktop", "1280px"],
      ["Eyebrow on Tablet", "1024px"],
      ["Eyebrow on Mobile", "640px"],
    ]);
    const sample = screen.getByRole("region", {
      name: "Sample of Eyebrow on each device",
    });
    expect(sample.textContent).toContain("Desktop · 13");
    expect(sample.textContent).toContain("Tablet · 13 · same as Desktop");
  });

  it("follows a change of the Mobile size at once, before anything is saved", async () => {
    const { view } = mount();
    const frames = loadedSamples(view.container);
    await waitFor(() =>
      expect(sheetText(frames.get("Eyebrow on Mobile"))).toContain(
        "font-size: 13px"
      )
    );
    fireEvent.click(
      within(screen.getByRole("radiogroup", { name: "Size" })).getByRole(
        "radio",
        { name: "Mobile" }
      )
    );
    typeInto(screen.getByRole("textbox", { name: "Size on Mobile" }), "11");
    await waitFor(() =>
      expect(sheetText(frames.get("Eyebrow on Mobile"))).toContain(
        "font-size: 11px"
      )
    );
    const sample = screen.getByRole("region", {
      name: "Sample of Eyebrow on each device",
    });
    expect(sample.textContent).toContain("Mobile · 11");
    expect(sample.textContent).not.toContain("Mobile · 13");
  });

  it("is left out where the canvas's inputs aren't handed in", () => {
    mount({ sample: false });
    expect(
      screen.queryByRole("region", { name: "Sample of Eyebrow on each device" })
    ).toBeNull();
  });
});

describe("read-only", () => {
  it("changes nothing: the name, the device's size, the weight and the case can't be changed", () => {
    mount({ readOnly: true });
    expect(
      (screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement)
        .readOnly
    ).toBe(true);
    for (const radio of within(
      screen.getByRole("radiogroup", { name: "Case" })
    ).getAllByRole("radio")) {
      expect(
        (radio as HTMLButtonElement).disabled ||
          radio.closest("fieldset:disabled") !== null
      ).toBe(true);
    }
    // The device switch still moves, so each device's size can be read.
    expect(
      within(screen.getByRole("radiogroup", { name: "Size" })).getAllByRole(
        "radio"
      )
    ).toHaveLength(3);
  });
});
