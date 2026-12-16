// @vitest-environment jsdom

/**
 * Design → Type → "Text styles", driven as an author drives it: the rows and
 * their previews, "+ Add text style", rename in place, the ⋯ menu's copy,
 * lock and removal, each part of a style, and the section read-only.
 *
 * @module text-styles-section.test
 */
import {
  BASE_BREAKPOINT,
  compileSiteSheet,
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
  fluidValue,
  type BreakpointSet,
  type FontFaceDef,
  type NamedClass,
  type NodeStyles,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import * as React from "react";

import {
  CanvasInputsHost,
  usePublishCanvasInputs,
} from "../../canvas/canvas-inputs";
import type { ClassListEdit } from "../../styles/block-style-actions";
import type { SharedStyleChange } from "../../styles/shared-style-target";
import type {
  PageClassBlocks,
  SharedStylesAccess,
} from "./shared-styles-types";
import { labelNotInName } from "../../shared/label-in-name.fixture";
import { fill, openAddForm, press } from "./add-form.fixture";
import type { GroupFolds } from "./design-group-toggle";
import { FontChoicesContext } from "./font-family-field";
import { textStyleOptions } from "./text-style-choice";
import { TextStylesSection } from "./text-styles-section";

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

const eyebrow: NamedClass = {
  id: "t-eyebrow",
  slug: "eyebrow",
  label: "Eyebrow",
  orderIndex: 1,
  role: "text",
  styles: {
    base: {
      [BASE_BREAKPOINT]: {
        fontSize: "12px",
        lineHeight: 1.4,
        fontWeight: 600,
        letterSpacing: "0.08em",
        textTransform: "uppercase",
      },
    },
  } as NodeStyles,
};
const card: NamedClass = {
  id: "c-card",
  slug: "card",
  label: "Card",
  orderIndex: 0,
  styles: {},
};
const breakpoints = {
  viewport: [
    { id: "tablet", label: "Tablet", maxWidth: 1024 },
    { id: "mobile", label: "Mobile", maxWidth: 640 },
  ],
  container: [],
} as unknown as BreakpointSet;

/** The section over a library, with a host that records every write. */
function mount(
  options: {
    library?: NamedClass[];
    tokens?: SiteTokenSet;
    pageBlocks?: PageClassBlocks;
    readOnly?: boolean;
    access?: Partial<SharedStylesAccess>;
    /** The site's font faces, as Design's host gives them. */
    faces?: readonly FontFaceDef[];
    /** The panel's folds, and whether its search is on. */
    folds?: GroupFolds;
    /** The site's variables not read yet. */
    unread?: boolean;
    searching?: boolean;
    /** A canvas drawn beside the panel, handing over what it draws with. */
    canvas?: boolean;
    /** The open page, and the selection of one of its blocks. */
    pageDocument?: BlockDocument;
    onSelectBlock?: (nodeId: string) => void;
  } = {}
) {
  let library: readonly NamedClass[] = options.library ?? [card, eyebrow];
  const edit = vi.fn(async (compose: ClassListEdit) => {
    const answer = compose(library);
    if ("reason" in answer) return answer.reason;
    library = answer.classes;
    return undefined;
  });
  const writeStyles = vi.fn(
    async (_id: string, _change: SharedStyleChange) =>
      undefined as string | undefined
  );
  const told: string[] = [];
  const onTokens = vi.fn((_tokens: SiteTokenSet) => {
    told.push("change");
  });
  const onSettle = vi.fn(() => {
    told.push("settle");
  });
  const access = {
    usage: vi.fn(),
    uses: vi.fn(),
    lock: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    ...options.access,
  } as unknown as SharedStylesAccess;
  const sectionOf = (shown: readonly NamedClass[]) => (
    <FontChoicesContext.Provider
      value={{ faces: options.faces ?? [], fromCode: [] }}
    >
      <TextStylesSection
        library={shown}
        tokens={
          options.unread === true
            ? undefined
            : (options.tokens ?? { tokens: [] })
        }
        pageBlocks={options.pageBlocks ?? { counts: new Map(), complete: true }}
        mode="light"
        breakpoints={breakpoints}
        readOnly={options.readOnly ?? false}
        onEditClasses={edit}
        host={{ mayChange: !(options.readOnly ?? false), writeStyles }}
        access={access}
        onTokens={onTokens}
        onSettle={onSettle}
        folds={options.folds}
        searching={options.searching}
        pageDocument={options.pageDocument}
        onSelectBlock={options.onSelectBlock}
      />
    </FontChoicesContext.Provider>
  );
  const section = sectionOf(library);
  const view = render(
    options.canvas === true ? (
      <CanvasInputsHost>
        <CanvasStandIn library={library} />
        {section}
      </CanvasInputsHost>
    ) : (
      section
    )
  );
  return {
    edit,
    writeStyles,
    access,
    onTokens,
    told,
    stored: () => library,
    view,
    /** Draw the section again over `next`, as the host does after a write. */
    redraw: (next: readonly NamedClass[]) => {
      library = next;
      view.rerender(sectionOf(next));
    },
  };
}

/** A canvas handing over what it draws the page with, as the canvas does. */
function CanvasStandIn({
  library,
}: {
  library: readonly NamedClass[];
}): React.JSX.Element {
  const root = React.useRef<HTMLDivElement>(null);
  const siteStyles = React.useMemo(
    () => ({ breakpoints, classes: [...library] }),
    [library]
  );
  const renderInputs = React.useMemo(
    () => ({ styleContext: { breakpoints, namedClasses: [...library] } }),
    [library]
  );
  usePublishCanvasInputs(
    root,
    { formatVersion: 1, kind: "page", nodes: [] },
    siteStyles,
    renderInputs
  );
  return <div ref={root} />;
}

/** What a part's change writes over the styles given. */
function written(
  writeStyles: ReturnType<typeof vi.fn>,
  over: NodeStyles = eyebrow.styles
): NodeStyles | undefined {
  const change = writeStyles.mock.lastCall?.[1] as SharedStyleChange;
  const out = change(over);
  return out.kind === "write" ? out.styles : undefined;
}

const row = (name: RegExp) => screen.getByRole("button", { name });

describe("the rows", () => {
  it("list the text styles only, each as its name, its Desktop size and a sample line in the style", () => {
    const withMobile: NamedClass = {
      ...eyebrow,
      styles: {
        base: { ...eyebrow.styles.base, mobile: { fontSize: "10px" } },
      } as NodeStyles,
    };
    mount({ library: [card, withMobile] });
    const eyebrowRow = row(/^Text styles: Eyebrow, 12$/);
    expect(eyebrowRow.querySelector(".nx-vars__name")?.textContent).toBe(
      "Eyebrow"
    );
    // The Desktop size alone: neither the line height nor Mobile's size.
    expect(eyebrowRow.querySelector(".nx-vars__chip")?.textContent).toBe("12");
    // The sample is a line of its own, under the name, in the style.
    const sample = within(eyebrowRow).getByText("The quick survey");
    expect(sample.classList.contains("nx-site-text__preview")).toBe(true);
    expect(sample.style.textTransform).toBe("uppercase");
    expect(sample.style.fontWeight).toBe("600");
    expect(screen.queryByRole("button", { name: /Card/ })).toBeNull();
  });

  it("say there are none yet on a site with none, in one line over the + Add text style that makes the first", async () => {
    mount({ library: [card] });
    const empty = document.querySelector<HTMLElement>(
      '[data-empty="text-styles"]'
    );
    expect(empty?.textContent).toBe("No text styles yet.");
    expect(
      screen.getByRole("button", { name: "Add text style" })
    ).toBeDefined();
    // What a text style is waits behind the section's ⓘ.
    expect(screen.queryByText(/A text style sets/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "About Text styles" }));
    expect(await screen.findByText(/A text style sets/)).toBeDefined();
  });
});

describe("+ Add text style", () => {
  const open = (): Promise<HTMLElement> =>
    openAddForm(
      screen.getByRole("button", { name: "Add text style" }),
      "New text style"
    );

  it("makes a text style with the name and the parts given it, as one change, on Enter", async () => {
    const { stored } = mount();
    const before = stored().length;
    const form = await open();
    fill(form, "Size on Desktop", "40px");
    const name = within(form).getByRole("textbox", { name: "Name" });
    name.focus();
    fireEvent.change(name, { target: { value: "Display" } });
    expect(stored()).toHaveLength(before);
    fireEvent.keyDown(name, { key: "Enter" });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "New text style" })
      ).toBeNull()
    );
    expect(stored()).toHaveLength(before + 1);
    expect(stored().at(-1)).toMatchObject({
      label: "Display",
      slug: "display",
      role: "text",
      styles: {
        base: {
          base: { fontFamily: { $token: "font.body" }, fontSize: "40px" },
        },
      },
    });
  });

  it("makes nothing on Cancel", async () => {
    const { stored } = mount();
    const before = stored().length;
    const form = await open();
    fill(form, "Name", "Display");
    await press(form, "Cancel");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(stored()).toHaveLength(before);
  });

  it("says why a name is refused, and keeps the form open", async () => {
    mount();
    const form = await open();
    fill(form, "Name", "eyebrow");
    await press(form, "Add text style");
    expect(
      await within(form).findByText(/already a text style named/)
    ).toBeDefined();
  });

  /** Presses Add and lets the form answer. */
  const add = async (form: HTMLElement): Promise<void> => {
    await press(form, "Add text style");
    await act(() => new Promise(resolve => setTimeout(resolve, 10)));
  };
  const typed = (form: HTMLElement, name: string): HTMLInputElement =>
    within(form).getByRole("textbox", { name });
  /** The base parts of the style stored last. */
  const made = (library: readonly NamedClass[]) =>
    library.at(-1)?.styles.base?.[BASE_BREAKPOINT];

  it("asks for a name again once the one typed is cleared", async () => {
    const { stored } = mount();
    const before = stored().length;
    const form = await open();
    fill(form, "Name", "Display");
    fill(form, "Name", "");
    expect(typed(form, "Name").value).toBe("");
    await add(form);
    expect(stored()).toHaveLength(before);
    expect(
      screen.queryByRole("dialog", { name: "New text style" })
    ).not.toBeNull();
  });

  it.each([
    ["Size on Desktop", "abc", "Line height", "1.6"],
    ["Line height", "abc", "Letter spacing", "0.1"],
    ["Letter spacing", "abc", "Line height", "1.6"],
  ])(
    "adds nothing while %s shows %s it refused, whatever is changed after",
    async (part, refused, other, value) => {
      const { stored } = mount();
      const before = stored().length;
      const form = await open();
      fill(form, part, refused);
      await within(form).findByRole("alert");
      fill(form, other, value);
      fill(form, "Name", "Display");
      await add(form);
      expect(stored()).toHaveLength(before);
      expect(typed(form, part).value).toBe(refused);
      expect(typed(form, part).getAttribute("aria-invalid")).toBe("true");
      expect(within(form).getByRole("alert")).toBeDefined();
      // Emptied, the part is not set, so nothing is left to correct.
      fill(form, part, "");
      await add(form);
      expect(stored()).toHaveLength(before + 1);
    }
  );

  it("leaves out a part that was set and then emptied", async () => {
    const { stored } = mount();
    const form = await open();
    fill(form, "Name", "Display");
    for (const [part, value] of [
      ["Size on Desktop", "40px"],
      ["Line height", "1.6"],
      ["Letter spacing", "0.1"],
    ] as const) {
      fill(form, part, value);
      fill(form, part, "");
      expect(typed(form, part).value).toBe("");
    }
    await add(form);
    expect(made(stored())).toEqual({ fontFamily: { $token: "font.body" } });
  });

  it("adds nothing while a fluid size has an end that is no size", async () => {
    const { stored } = mount();
    const before = stored().length;
    const form = await open();
    fill(form, "Name", "Display");
    fill(form, "Size on Desktop", "40px");
    fireEvent.click(within(form).getByRole("radio", { name: "Fluid" }));
    fill(form, "On small screens", "abc");
    await add(form);
    expect(stored()).toHaveLength(before);
    expect(
      within(form).getByText("Correct the marked value first.")
    ).toBeDefined();
    fill(form, "On small screens", "30");
    await add(form);
    expect(stored().at(-1)?.fluidSizes).toEqual({
      [BASE_BREAKPOINT]: { small: 30, large: 40 },
    });
  });

  it("offers no Change range, which would change the site before it is added", async () => {
    mount();
    const form = await open();
    fill(form, "Size on Desktop", "40px");
    fireEvent.click(within(form).getByRole("radio", { name: "Fluid" }));
    expect(typed(form, "On small screens").value).toBe("40");
    expect(
      within(form).queryByRole("button", { name: "Change range" })
    ).toBeNull();
  });
});

describe("a row's keys and menu", () => {
  it("renames in place with F2, and Escape puts the field down", async () => {
    const { stored } = mount();
    fireEvent.keyDown(row(/^Text styles: Eyebrow/), { key: "F2" });
    const field = screen.getByRole("textbox", { name: "Rename Eyebrow" });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(
      screen.queryByRole("textbox", { name: "Rename Eyebrow" })
    ).toBeNull();

    fireEvent.keyDown(row(/^Text styles: Eyebrow/), { key: "F2" });
    const again = screen.getByRole("textbox", { name: "Rename Eyebrow" });
    fireEvent.change(again, { target: { value: "Kicker" } });
    await act(async () => {
      fireEvent.keyDown(again, { key: "Enter" });
    });
    expect(stored().find(entry => entry.id === "t-eyebrow")?.label).toBe(
      "Kicker"
    );
  });

  /** Open a row's ⋯ menu from the row, with Shift+F10. */
  const menuOf = (): HTMLElement => {
    fireEvent.keyDown(row(/^Text styles: Eyebrow/), {
      key: "F10",
      shiftKey: true,
    });
    return screen.getByRole("menu");
  };

  it("duplicates from the ⋯ menu, opened with Shift+F10", async () => {
    const { stored } = mount();
    const menu = menuOf();
    await act(async () => {
      fireEvent.click(
        within(menu).getByRole("menuitem", { name: "Duplicate" })
      );
    });
    expect(stored().at(-1)).toMatchObject({
      label: "Eyebrow copy",
      role: "text",
    });
  });

  it("locks and removes through the shared styles' routes", async () => {
    const { access } = mount();
    const menu = menuOf();
    await act(async () => {
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Lock" }));
    });
    expect(access.lock).toHaveBeenCalledWith("t-eyebrow", true);
    cleanup();
    const second = mount();
    const again = menuOf();
    await act(async () => {
      fireEvent.click(within(again).getByRole("menuitem", { name: "Remove" }));
    });
    expect(second.access.remove).toHaveBeenCalledWith(["t-eyebrow"]);
  });

  it("refuses removing a text style a block on the open page wears, before asking the site", async () => {
    for (const pageBlocks of [
      { counts: new Map([["t-eyebrow", 1]]), complete: true },
      // A page read only in part may hold one: unknown reads as used.
      { counts: new Map<string, number>(), complete: false },
    ]) {
      const { access } = mount({ pageBlocks });
      const menu = menuOf();
      await act(async () => {
        fireEvent.click(within(menu).getByRole("menuitem", { name: "Remove" }));
      });
      expect(access.remove).not.toHaveBeenCalled();
      expect(
        await screen.findByText(
          "Used on this page, so it can’t be removed. Take it off the blocks that use it first."
        )
      ).toBeDefined();
      cleanup();
    }
  });

  it("says where a text style is used when its removal is refused", async () => {
    const words = "Eyebrow is used: Heading 1 uses it, and 2 blocks on Home.";
    mount({ access: { remove: vi.fn(async () => words) } });
    fireEvent.keyDown(row(/^Text styles: Eyebrow/), {
      key: "F10",
      shiftKey: true,
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    });
    expect(screen.getByRole("alert").textContent).toBe(words);
  });

  it("offers a locked one Unlock, and neither Rename nor Remove", () => {
    mount({ library: [{ ...eyebrow, locked: true }] });
    fireEvent.keyDown(row(/^Text styles: Eyebrow, .*locked/), {
      key: "F10",
      shiftKey: true,
    });
    const menu = screen.getByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map(item => item.textContent)
    ).toEqual([
      "Duplicate",
      "Unlock",
      // Moving is display only, so a locked style still moves; the only one
      // has nowhere to go.
      "Move up. Already at the top",
      "Move down. Already at the bottom",
    ]);
  });
});

/** Show one device's size in the open editor, by its switch. */
const pickDevice = (label: string) =>
  fireEvent.click(
    within(screen.getByRole("radiogroup", { name: "Size" })).getByRole(
      "radio",
      { name: label }
    )
  );

describe("a text style's parts", () => {
  const openParts = () => fireEvent.click(row(/^Text styles: Eyebrow/));

  it("sets its case", () => {
    const { writeStyles } = mount();
    openParts();
    fireEvent.click(screen.getByRole("radio", { name: "Capitalize" }));
    expect(writeStyles.mock.lastCall?.[0]).toBe("t-eyebrow");
    expect(written(writeStyles)?.base?.[BASE_BREAKPOINT]).toMatchObject({
      textTransform: "capitalize",
    });
    expect(screen.getByRole("radio", { name: "As typed" })).toBeDefined();
    expect(screen.getByRole("radio", { name: "Uppercase" })).toBeDefined();
    expect(screen.getByRole("radio", { name: "Lowercase" })).toBeDefined();
  });

  it("takes letter spacing in em unless another unit is typed", () => {
    const { writeStyles } = mount();
    openParts();
    const field = screen.getByRole("textbox", { name: "Letter spacing" });
    expect((field as HTMLInputElement).value).toBe("0.08");
    fireEvent.change(field, { target: { value: "0.1" } });
    fireEvent.blur(field);
    expect(written(writeStyles)?.base?.[BASE_BREAKPOINT]).toMatchObject({
      letterSpacing: "0.1em",
    });
  });

  it("sets a size for each device, Desktop, Tablet and Mobile", () => {
    const { writeStyles } = mount();
    openParts();
    expect(
      screen.getByRole("textbox", { name: "Size on Desktop" })
    ).toBeDefined();
    pickDevice("Tablet");
    expect(
      screen.getByRole("textbox", { name: "Size on Tablet" })
    ).toBeDefined();
    pickDevice("Mobile");
    const mobile = screen.getByRole("textbox", { name: "Size on Mobile" });
    fireEvent.change(mobile, { target: { value: "10px" } });
    fireEvent.blur(mobile);
    expect(written(writeStyles)?.base?.mobile).toMatchObject({
      fontSize: "10px",
    });
  });
});

describe("a text style's sample", () => {
  it("draws the style at Desktop, Tablet and Mobile with what the canvas draws with", () => {
    mount({ canvas: true });
    fireEvent.click(row(/^Text styles: Eyebrow/));
    const sample = screen.getByRole("region", {
      name: "Sample of Eyebrow on each device",
    });
    expect(
      Array.from(sample.querySelectorAll("iframe"), frame => frame.title)
    ).toEqual(["Eyebrow on Desktop", "Eyebrow on Tablet", "Eyebrow on Mobile"]);
  });

  it("is left out where no canvas is drawn", () => {
    mount();
    fireEvent.click(row(/^Text styles: Eyebrow/));
    expect(
      screen.queryByRole("region", { name: "Sample of Eyebrow on each device" })
    ).toBeNull();
  });
});

describe("a device's own size", () => {
  const withMobile: NamedClass = {
    ...eyebrow,
    styles: {
      base: {
        ...eyebrow.styles.base,
        mobile: { fontSize: "10px" },
      },
    } as NodeStyles,
  };

  it("is reset, so the device follows Desktop's size again", () => {
    const { writeStyles } = mount({ library: [withMobile] });
    fireEvent.click(row(/^Text styles: Eyebrow/));
    pickDevice("Mobile");
    fireEvent.click(
      screen.getByRole("button", { name: "Reset the size on Mobile" })
    );
    const after = written(writeStyles, withMobile.styles);
    expect(after?.base?.mobile?.fontSize).toBeUndefined();
    expect(after?.base?.[BASE_BREAKPOINT]).toMatchObject({ fontSize: "12px" });
  });

  it("is never written by looking: the Size switch's Tablet, then Mobile, each left by its field, writes nothing", () => {
    // Each size field writes as it loses focus, so leaving one for the
    // next device is where a size the author never set could be written.
    // The Size switch is the panel's only device: it is never handed the
    // canvas's previewed screen, so previewing Tablet or Phone can't reach
    // it.
    const { writeStyles, onTokens } = mount();
    fireEvent.click(row(/^Text styles: Eyebrow/));
    for (const device of ["Desktop", "Tablet", "Mobile"] as const) {
      if (device !== "Desktop") pickDevice(device);
      const field = screen.getByRole("textbox", { name: `Size on ${device}` });
      fireEvent.focus(field);
      fireEvent.blur(field);
    }
    pickDevice("Desktop");
    expect(writeStyles).not.toHaveBeenCalled();
    expect(onTokens).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "Reset the size on Tablet" })
    ).toBeNull();
  });

  it("offers no Reset where a device holds no size of its own, nor on Desktop", () => {
    mount({ library: [withMobile] });
    fireEvent.click(row(/^Text styles: Eyebrow/));
    expect(
      screen.queryByRole("button", { name: "Reset the size on Desktop" })
    ).toBeNull();
    pickDevice("Tablet");
    expect(
      screen.queryByRole("button", { name: "Reset the size on Tablet" })
    ).toBeNull();
  });
});

describe("a part's own value", () => {
  it("is reset, so the style writes none, for letter spacing, line height and weight", () => {
    for (const [label, property] of [
      ["Letter spacing", "letterSpacing"],
      ["Line height", "lineHeight"],
      ["Weight", "fontWeight"],
    ] as const) {
      const { writeStyles } = mount();
      fireEvent.click(row(/^Text styles: Eyebrow/));
      fireEvent.click(screen.getByRole("button", { name: `Reset ${label}` }));
      const after = written(writeStyles)?.base?.[BASE_BREAKPOINT] as
        | Record<string, unknown>
        | undefined;
      expect(after, label).not.toHaveProperty(property);
      expect(after).toHaveProperty("fontSize", "12px");
      cleanup();
    }
  });

  it("says Weight is not set on a style that sets none, so Regular 400 can be picked", async () => {
    const unweighted: NamedClass = {
      ...eyebrow,
      styles: {
        base: { [BASE_BREAKPOINT]: { fontSize: "12px" } },
      } as NodeStyles,
    };
    const { writeStyles } = mount({ library: [card, unweighted] });
    fireEvent.click(row(/^Text styles: Eyebrow/));
    const trigger = screen.getByRole("combobox", { name: /^Weight, / });
    // Not Regular 400: that would read as already chosen, so choosing it
    // could never write the weight a heading needs to stop being bold.
    expect(trigger.getAttribute("aria-label")).toBe("Weight, Not set");
    fireEvent.pointerDown(trigger, {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
    });
    fireEvent.click(await screen.findByRole("option", { name: "Regular 400" }));
    expect(
      written(writeStyles, unweighted.styles)?.base?.[BASE_BREAKPOINT]
    ).toMatchObject({
      fontWeight: 400,
    });
  });

  it("keeps a variable's multiplier when the part is unlinked", () => {
    const halved: NamedClass = {
      ...eyebrow,
      styles: {
        base: {
          [BASE_BREAKPOINT]: {
            fontSize: { $token: "font-size.display", times: 0.5 },
          },
        },
      } as unknown as NodeStyles,
    };
    const { writeStyles } = mount({
      library: [card, halved],
      tokens: {
        tokens: [
          {
            name: "font-size.display",
            kind: "dimension",
            values: { light: "32px" },
          },
        ],
      },
    });
    fireEvent.click(row(/^Text styles: Eyebrow/));
    const unlink = screen
      .getAllByRole("button")
      .filter(button =>
        /^Unlink /.test(button.getAttribute("aria-label") ?? "")
      );
    expect(unlink.map(button => button.getAttribute("aria-label"))).toEqual([
      "Unlink Size on Desktop",
    ]);
    fireEvent.click(unlink[0] as HTMLElement);
    // What the page drew (half of 32px), not the variable's own value.
    expect(
      written(writeStyles, halved.styles)?.base?.[BASE_BREAKPOINT]
    ).toMatchObject({
      fontSize: "16px",
    });
  });

  it("chooses no font on a style that sets none, so Body font can be picked", async () => {
    const { writeStyles } = mount({
      tokens: {
        tokens: [
          {
            name: "font.body",
            kind: "fontFamily",
            values: { light: "Inter, sans-serif" },
          },
        ],
      },
    });
    fireEvent.click(row(/^Text styles: Eyebrow/));
    const trigger = screen.getByRole("button", { name: /^Font, / });
    // Nothing chosen: the list marks no font, Body font among them.
    expect(trigger.getAttribute("aria-label")).toBe("Font, Default");
    fireEvent.click(trigger);
    fireEvent.click(
      await screen.findByRole("option", { name: /^Body font \(Inter\)/ })
    );
    expect(written(writeStyles)?.base?.[BASE_BREAKPOINT]).toMatchObject({
      fontFamily: { $token: "font.body" },
    });
  });

  it("checks no case on a style that sets none, so As typed can be picked", () => {
    const uncased: NamedClass = {
      ...eyebrow,
      styles: {
        base: { [BASE_BREAKPOINT]: { fontSize: "12px" } },
      } as NodeStyles,
    };
    const { writeStyles } = mount({ library: [card, uncased] });
    fireEvent.click(row(/^Text styles: Eyebrow/));
    const typed = screen.getByRole("radio", { name: "As typed" });
    expect(typed.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(typed);
    expect(
      written(writeStyles, uncased.styles)?.base?.[BASE_BREAKPOINT]
    ).toMatchObject({
      textTransform: "none",
    });
  });

  it("shows a variable a line height or weight holds, and unlinks it", () => {
    const linked: NamedClass = {
      ...eyebrow,
      styles: {
        base: {
          [BASE_BREAKPOINT]: {
            fontSize: "12px",
            lineHeight: { $token: "leading.tight" },
            fontWeight: { $token: "weight.bold" },
          },
        },
      } as unknown as NodeStyles,
    };
    const { writeStyles } = mount({
      library: [card, linked],
      tokens: {
        tokens: [
          { name: "leading.tight", kind: "number", values: { light: "1.2" } },
          { name: "weight.bold", kind: "fontWeight", values: { light: "700" } },
        ],
      },
    });
    fireEvent.click(row(/^Text styles: Eyebrow/));
    fireEvent.click(screen.getByRole("button", { name: "Unlink Line height" }));
    expect(
      written(writeStyles, linked.styles)?.base?.[BASE_BREAKPOINT]
    ).toMatchObject({
      lineHeight: 1.2,
    });
    expect(screen.getByRole("button", { name: "Unlink Weight" })).toBeDefined();
  });

  it("offers no Reset for a part the style leaves unset", () => {
    mount({
      library: [
        {
          ...eyebrow,
          styles: { base: { [BASE_BREAKPOINT]: { fontSize: "12px" } } },
        },
      ],
    });
    fireEvent.click(row(/^Text styles: Eyebrow/));
    expect(
      screen.queryByRole("button", { name: "Reset Letter spacing" })
    ).toBeNull();
  });
});

describe("read-only", () => {
  it("offers no add, no menu and no changes to a role that may not change design", () => {
    const { writeStyles } = mount({ readOnly: true });
    expect(screen.queryByRole("button", { name: "Add text style" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^More actions for/ })
    ).toBeNull();
    fireEvent.keyDown(row(/^Text styles: Eyebrow/), { key: "F2" });
    expect(
      screen.queryByRole("textbox", { name: "Rename Eyebrow" })
    ).toBeNull();
    fireEvent.click(row(/^Text styles: Eyebrow/));
    expect(
      screen.getByText("You can't change this site's design.")
    ).toBeDefined();
    const caps = screen.getByRole("radio", { name: "Capitalize" });
    expect(caps.closest("fieldset")?.disabled).toBe(true);
    fireEvent.click(caps);
    expect(writeStyles).not.toHaveBeenCalled();
  });
});

describe("a text style row's name", () => {
  it("is its own text, with no label laid over the words and sample it draws", () => {
    mount();
    const eyebrow = row(/^Text styles: Eyebrow, 12$/);
    // A label over the row would have to hold the drawn sample too, which
    // the row shows wherever it sits in the tab.
    expect(eyebrow.getAttribute("aria-label")).toBeNull();
    expect(labelNotInName(eyebrow)).toBeNull();
  });
});

describe("the section's fold", () => {
  it("folds to its header, which says how many styles it holds", () => {
    const onFold = vi.fn();
    mount({ folds: { folded: new Set(["text-styles"]), onFold } });
    const toggle = screen.getByRole("button", { name: "Text styles, 1" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const section = toggle.closest("section")!;
    // Marked as a group, so the panel's first visit finds it.
    expect(section.getAttribute("data-group")).toBe("text-styles");
    expect(section.querySelector(".nx-vars__group-summary")?.textContent).toBe(
      "1 style"
    );
    expect(
      screen.queryByRole("button", { name: /^Text styles: Eyebrow/ })
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Add text style" })).toBeNull();
    fireEvent.click(toggle);
    expect(onFold).toHaveBeenCalledWith("text-styles", false);
  });

  it("opens while the panel's search is on, and can't be folded then", () => {
    mount({
      folds: { folded: new Set(["text-styles"]), onFold: vi.fn() },
      searching: true,
    });
    const toggle = screen.getByRole("button", { name: "Text styles, 1" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    expect(row(/^Text styles: Eyebrow/)).toBeTruthy();
  });
});

describe("a size made fluid", () => {
  const range = { min: 360, max: 1280 };
  const openParts = () => fireEvent.click(row(/^Text styles: Eyebrow/));
  /** Desktop's Fixed / Fluid switch, the first device listed. */
  const sizeChoice = (name: "Fixed" | "Fluid"): HTMLElement =>
    screen.getAllByRole("radio", { name })[0]!;
  /** Eyebrow, made fluid from `sizes` across the site's range. */
  const madeFluid = (sizes: { small: number; large: number }): NamedClass => ({
    ...eyebrow,
    styles: {
      base: {
        [BASE_BREAKPOINT]: {
          fontSize: fluidValue(sizes, range),
          lineHeight: 1.4,
        },
      },
    } as NodeStyles,
    fluidSizes: { [BASE_BREAKPOINT]: sizes },
  });

  it("shows a fluid size as Fluid with its two sizes, never its code", () => {
    mount({ library: [madeFluid({ small: 16, large: 32 })] });
    openParts();
    expect(sizeChoice("Fluid").getAttribute("aria-checked")).toBe("true");
    expect(
      screen.getByText("16px at 360px, growing to 32px at 1280px")
    ).toBeDefined();
    const popup = screen.getByRole("dialog");
    const fields = [...popup.querySelectorAll("input")].map(
      field => field.value
    );
    expect([popup.textContent ?? "", ...fields].join(" ")).not.toMatch(
      /clamp\(/
    );
  });

  it("stores the size and the two sizes it was made from, in one edit each", async () => {
    const { edit, writeStyles, stored } = mount({
      library: [card, madeFluid({ small: 12, large: 24 })],
    });
    openParts();
    const small = screen.getByLabelText("On small screens");
    fireEvent.change(small, { target: { value: "16" } });
    await act(async () => {
      fireEvent.blur(small);
    });
    const large = screen.getByLabelText("On large screens");
    fireEvent.change(large, { target: { value: "32" } });
    await act(async () => {
      fireEvent.blur(large);
    });
    expect(edit).toHaveBeenCalled();
    expect(writeStyles).not.toHaveBeenCalled();
    const style = stored().find(entry => entry.id === "t-eyebrow");
    expect(style?.styles.base?.[BASE_BREAKPOINT]).toMatchObject({
      fontSize: fluidValue({ small: 16, large: 32 }, range),
      lineHeight: 1.4,
    });
    expect(style?.fluidSizes).toEqual({
      [BASE_BREAKPOINT]: { small: 16, large: 32 },
    });
    // The rest of the library is as it was.
    expect(stored().find(entry => entry.id === "c-card")).toBe(card);
  });

  it("made Fixed, then Fluid again after looking at another device, gets back its two sizes", async () => {
    const fluid = madeFluid({ small: 16, large: 32 });
    const { stored, writeStyles, redraw } = mount({ library: [fluid] });
    openParts();
    fireEvent.click(sizeChoice("Fixed"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Keep 32px" }));
    });
    // CONTROL: Fixed was written, at the large-screen end, and is drawn so.
    expect(written(writeStyles)?.base?.[BASE_BREAKPOINT]).toMatchObject({
      fontSize: "32px",
    });
    redraw([
      {
        ...fluid,
        styles: {
          base: { [BASE_BREAKPOINT]: { fontSize: "32px", lineHeight: 1.4 } },
        } as NodeStyles,
      },
    ]);
    expect(sizeChoice("Fixed").getAttribute("aria-checked")).toBe("true");
    // Tablet looked at, then Desktop again, with the editor open throughout.
    fireEvent.click(screen.getByRole("radio", { name: "Tablet" }));
    fireEvent.click(screen.getByRole("radio", { name: "Desktop" }));
    expect(sizeChoice("Fixed").getAttribute("aria-checked")).toBe("true");
    await act(async () => {
      fireEvent.click(sizeChoice("Fluid"));
    });
    // Not 32px at both ends, which a Fixed 32px would grow from.
    expect(
      stored().find(entry => entry.id === "t-eyebrow")?.fluidSizes
    ).toEqual({ [BASE_BREAKPOINT]: { small: 16, large: 32 } });
  });

  it("offers neither Fixed nor Fluid while the site's variables are being read", () => {
    const { edit } = mount({ unread: true });
    openParts();
    // No range to grow between yet: nothing a press could write.
    expect(sizeChoice("Fluid").closest("fieldset")?.disabled).toBe(true);
    fireEvent.click(sizeChoice("Fluid"));
    expect(edit).not.toHaveBeenCalled();
  });

  it("opens on the sizes a fluid size was made from", () => {
    mount({ library: [madeFluid({ small: 15.5, large: 31.5 })] });
    openParts();
    expect(
      (screen.getByLabelText("On small screens") as HTMLInputElement).value
    ).toBe("15.5");
    expect(
      (screen.getByLabelText("On large screens") as HTMLInputElement).value
    ).toBe("31.5");
  });

  it("starts Fluid from the size as it reads where it was typed since", async () => {
    const fluid: NamedClass = {
      ...eyebrow,
      fluidSizes: { [BASE_BREAKPOINT]: { small: 15.5, large: 31.5 } },
    };
    const { stored } = mount({ library: [fluid] });
    openParts();
    // 12px, typed by hand: the stored sizes no longer made it, so it is Fixed.
    expect(sizeChoice("Fixed").getAttribute("aria-checked")).toBe("true");
    await act(async () => {
      fireEvent.click(sizeChoice("Fluid"));
    });
    expect(
      stored().find(entry => entry.id === "t-eyebrow")?.fluidSizes
    ).toEqual({ [BASE_BREAKPOINT]: { small: 12, large: 12 } });
  });

  it("copies a text style's sizes only while they make its size across the site's range", async () => {
    const sizes = { small: 16, large: 32 };
    const own = { min: 400, max: 800 };
    const made = (size: string): NamedClass => ({
      ...eyebrow,
      styles: { base: { [BASE_BREAKPOINT]: { fontSize: size } } },
      fluidSizes: { [BASE_BREAKPOINT]: sizes },
    });
    const duplicate = async (size: string) => {
      const { stored } = mount({
        library: [made(size)],
        tokens: { tokens: [], fluidRange: own },
      });
      fireEvent.keyDown(row(/^Text styles: Eyebrow/), {
        key: "F10",
        shiftKey: true,
      });
      await act(async () => {
        fireEvent.click(
          within(screen.getByRole("menu")).getByRole("menuitem", {
            name: "Duplicate",
          })
        );
      });
      cleanup();
      return stored().at(-1);
    };
    // Made across the site's own range: the copy follows it too.
    expect((await duplicate(fluidValue(sizes, own)))?.fluidSizes).toEqual({
      [BASE_BREAKPOINT]: sizes,
    });
    // Typed by hand since: the copy keeps the typed size, without the sizes.
    const typed = await duplicate("clamp(1rem, 2vw, 3rem)");
    expect(typed).not.toHaveProperty("fluidSizes");
    expect(typed?.styles.base?.[BASE_BREAKPOINT]?.fontSize).toBe(
      "clamp(1rem, 2vw, 3rem)"
    );
  });
});

describe("a text style's row in the site's font", () => {
  it("draws its sample in the site's face, by a name only previews use", () => {
    const display: NamedClass = {
      ...eyebrow,
      styles: {
        base: {
          [BASE_BREAKPOINT]: {
            fontSize: "40px",
            fontFamily: '"Bebas Neue", sans-serif',
          },
        },
      } as NodeStyles,
    };
    mount({
      library: [card, display],
      faces: [
        {
          family: "Bebas Neue",
          src: [{ url: "/api/media/bebas-neue.woff2", format: "woff2" }],
        },
      ],
    });
    const sample = row(/^Text styles: Eyebrow/).querySelector<HTMLElement>(
      ".nx-site-text__preview"
    );
    expect(sample?.style.fontFamily).toMatch(/^"nx-panel-font-\d+", /);
  });
});

describe("putting text styles in order", () => {
  const style = (
    id: string,
    label: string,
    orderIndex: number
  ): NamedClass => ({
    id,
    slug: id,
    label,
    orderIndex,
    role: "text",
    styles: {
      base: { [BASE_BREAKPOINT]: { fontSize: `${12 + orderIndex}px` } },
    } as NodeStyles,
  });
  const lead = style("t-lead", "Lead", 3);
  const quote = style("t-quote", "Quote", 2);
  const LIBRARY = [card, eyebrow, lead, quote];
  const TOKENS: SiteTokenSet = {
    tokens: [
      { name: "color.brand", kind: "color", values: { light: "#123456" } },
    ],
    order: ["color.brand"],
  };

  /** The text styles a set lists, by name: what every picker reads. */
  const listedBy = (tokens: SiteTokenSet | undefined): string[] =>
    textStyleOptions(LIBRARY, tokens, "light").map(option => option.name);
  /** The set the move wrote. */
  const written = (onTokens: ReturnType<typeof vi.fn>): SiteTokenSet =>
    onTokens.mock.lastCall?.[0] as SiteTokenSet;
  /** The rows Design draws, by name, in order. */
  const drawn = (): string[] =>
    [...document.querySelectorAll("[data-text-style] .nx-vars__name")].map(
      name => name.textContent ?? ""
    );

  const menuOf = (name: string): HTMLElement => {
    fireEvent.keyDown(row(new RegExp(`^Text styles: ${name}`)), {
      key: "F10",
      shiftKey: true,
    });
    return screen.getByRole("menu");
  };

  it("lists an older site's text styles as before, by their orderIndex", () => {
    mount({ library: LIBRARY, tokens: TOKENS });
    expect(drawn()).toEqual(["Eyebrow", "Quote", "Lead"]);
    expect(listedBy(TOKENS)).toEqual(drawn());
  });

  it("moves a text style down from its ⋯ menu, in one write of the order, the class list untouched", () => {
    const { onTokens, edit, stored } = mount({
      library: LIBRARY,
      tokens: TOKENS,
    });
    fireEvent.click(
      within(menuOf("Eyebrow")).getByRole("menuitem", { name: "Move down" })
    );
    // One write, which the host keeps as one Undo step.
    expect(onTokens).toHaveBeenCalledTimes(1);
    expect(listedBy(written(onTokens))).toEqual(["Quote", "Eyebrow", "Lead"]);
    // The colours' order is kept, and no class was written.
    expect(written(onTokens).order).toContain("color.brand");
    expect(edit).not.toHaveBeenCalled();
    expect(stored()).toEqual(LIBRARY);
  });

  it("lists the same order in Design and in every text style picker after a move", () => {
    const { onTokens } = mount({ library: LIBRARY, tokens: TOKENS });
    fireEvent.keyDown(row(/^Text styles: Lead/), {
      key: "ArrowUp",
      altKey: true,
    });
    const after = written(onTokens);
    cleanup();
    mount({ library: LIBRARY, tokens: after });
    expect(drawn()).toEqual(["Eyebrow", "Lead", "Quote"]);
    expect(listedBy(after)).toEqual(drawn());
  });

  it("ends the author's work after each move, so each is its own step to undo", () => {
    // As every other Design value, each move of a block in Layers and each
    // move of a menu link: the host joins changes made before the author's
    // pause into one step, unless told the work has ended.
    const { told } = mount({ library: LIBRARY, tokens: TOKENS });
    fireEvent.keyDown(row(/^Text styles: Eyebrow/), {
      key: "ArrowDown",
      altKey: true,
    });
    fireEvent.keyDown(row(/^Text styles: Eyebrow/), {
      key: "ArrowDown",
      altKey: true,
    });
    expect(told).toEqual(["change", "settle", "change", "settle"]);
  });

  it("grays Move up on the first text style, saying why", () => {
    mount({ library: LIBRARY, tokens: TOKENS });
    const up = within(menuOf("Eyebrow")).getByRole("menuitem", {
      name: /^Move up/,
    });
    expect(up.getAttribute("aria-disabled")).toBe("true");
    expect(up.textContent).toContain("Already at the top");
  });

  it("moves where it is dropped: before the row dropped on", () => {
    const { onTokens } = mount({ library: LIBRARY, tokens: TOKENS });
    const line = (name: string): HTMLElement => {
      const found = row(new RegExp(`^Text styles: ${name}`)).closest(
        ".nx-vars__line"
      );
      if (!(found instanceof HTMLElement)) throw new Error(`no ${name}`);
      return found;
    };
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => void data.set(type, value),
      getData: (type: string) => data.get(type) ?? "",
      effectAllowed: "move",
      dropEffect: "move",
    };
    fireEvent.dragStart(line("Lead"), { dataTransfer });
    fireEvent.dragOver(line("Eyebrow"), { dataTransfer });
    fireEvent.drop(line("Eyebrow"), { dataTransfer });
    expect(listedBy(written(onTokens))).toEqual(["Lead", "Eyebrow", "Quote"]);
  });

  it("goes to the end when dropped on the list's heading", () => {
    const { onTokens } = mount({ library: LIBRARY, tokens: TOKENS });
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => void data.set(type, value),
      getData: (type: string) => data.get(type) ?? "",
      effectAllowed: "move",
      dropEffect: "move",
    };
    const line = row(/^Text styles: Eyebrow/).closest(".nx-vars__line");
    const heading = document.querySelector(
      ".nx-text-styles .nx-vars__group-head"
    );
    if (!(line instanceof HTMLElement) || !(heading instanceof HTMLElement)) {
      throw new Error("no row or heading");
    }
    fireEvent.dragStart(line, { dataTransfer });
    fireEvent.dragOver(heading, { dataTransfer });
    fireEvent.drop(heading, { dataTransfer });
    expect(listedBy(written(onTokens))).toEqual(["Quote", "Lead", "Eyebrow"]);
  });

  it("changes not one byte of the site's sheet", () => {
    const { onTokens } = mount({ library: LIBRARY, tokens: TOKENS });
    fireEvent.keyDown(row(/^Text styles: Eyebrow/), {
      key: "ArrowDown",
      altKey: true,
    });
    const after = written(onTokens);
    expect(listedBy(after)).not.toEqual(listedBy(TOKENS));
    const sheet = (tokens: SiteTokenSet) =>
      compileSiteSheet({ tokens, classes: LIBRARY, breakpoints }, {}).css;
    expect(sheet(after)).toBe(sheet(TOKENS));
    expect(sheet(TOKENS)).toContain("eyebrow");
  });

  it("offers no move where the design is read-only", () => {
    const { onTokens } = mount({
      library: LIBRARY,
      tokens: TOKENS,
      readOnly: true,
    });
    fireEvent.keyDown(row(/^Text styles: Eyebrow/), {
      key: "ArrowDown",
      altKey: true,
    });
    expect(onTokens).not.toHaveBeenCalled();
    expect(
      row(/^Text styles: Eyebrow/)
        .closest(".nx-vars__line")
        ?.getAttribute("draggable")
    ).toBeNull();
  });
});

describe("the blocks that use a text style", () => {
  const openParts = () => fireEvent.click(row(/^Text styles: Eyebrow/));

  const page = {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      {
        id: "h1",
        type: "core/heading",
        version: 1,
        name: "Hero title",
        props: { text: "Hello", level: "h2" },
        classes: ["t-eyebrow"],
      },
      {
        id: "p1",
        type: "core/heading",
        version: 1,
        name: "Plain title",
        props: { text: "Plain", level: "h2" },
      },
    ],
  } as unknown as BlockDocument;

  it("are listed by name on request, and pressing one selects it", () => {
    const onSelectBlock = vi.fn();
    mount({ pageDocument: page, onSelectBlock });
    openParts();
    const show = screen.getByRole("button", {
      name: "Show blocks that use it",
    });
    expect(show.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(show);
    expect(show.getAttribute("aria-expanded")).toBe("true");
    const list = screen.getByRole("list", { name: "Blocks that use Eyebrow" });
    const blocks = within(list).getAllByRole("button");
    expect(blocks.map(each => each.textContent)).toEqual(["Hero title"]);
    fireEvent.click(blocks[0] as HTMLElement);
    expect(onSelectBlock).toHaveBeenCalledWith("h1");
  });

  it("says so where no block on the page uses it", () => {
    mount({
      pageDocument: { ...page, nodes: [page.nodes[1]] } as BlockDocument,
      onSelectBlock: vi.fn(),
    });
    openParts();
    fireEvent.click(
      screen.getByRole("button", { name: "Show blocks that use it" })
    );
    expect(screen.getByText("No block on this page uses it.")).toBeDefined();
  });

  it("is not offered where there is no open page", () => {
    mount();
    openParts();
    expect(
      screen.queryByRole("button", { name: "Show blocks that use it" })
    ).toBeNull();
  });
});
