// @vitest-environment jsdom
/**
 * What the device buttons are responsible for: offering the site's devices,
 * emitting the breakpoint the author chose, showing which one is being styled
 * with the exact width it is previewed at, and being operable from a keyboard.
 *
 * Which width a device is previewed at, and which breakpoint an unknown choice
 * resolves to, are `canvas-width.ts`'s answers and have their own suite.
 *
 * @module breakpoint-switcher.test
 */
import { TooltipProvider } from "@nextlyhq/ui";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BUILT_IN_BREAKPOINTS } from "@nextlyhq/blocks-engine";

import type { BreakpointSet } from "../styles/breakpoints";
import { BreakpointSwitcher } from "./breakpoint-switcher";

afterEach(cleanup);

const site = (): BreakpointSet => ({
  viewport: [
    { id: "tablet", label: "Tablet", maxWidth: 991 },
    { id: "mobile", label: "Mobile", maxWidth: 575 },
  ],
  container: [],
});

const options = (): HTMLElement[] => screen.getAllByRole("radio");
const checked = (): HTMLElement[] =>
  options().filter(option => option.getAttribute("aria-checked") === "true");

function mount(
  props: Partial<React.ComponentProps<typeof BreakpointSwitcher>> = {}
) {
  const onSelect = vi.fn();
  const view = render(
    <TooltipProvider delayDuration={0}>
      <BreakpointSwitcher
        breakpoints={site()}
        selected="base"
        onSelect={onSelect}
        status="ready"
        {...props}
      />
    </TooltipProvider>
  );
  return { onSelect, ...view };
}

/** The tooltip a device's control opens when it takes keyboard focus. */
async function tooltipOf(control: HTMLElement): Promise<string> {
  act(() => control.focus());
  const tip = await screen.findByRole("tooltip");
  return tip.textContent ?? "";
}

/** The width shown beside the buttons, as text. */
const activeWidth = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("[data-nx-active-width]");

describe("choosing a device", () => {
  it("emits the breakpoint's id", () => {
    const { onSelect } = mount();
    fireEvent.click(screen.getByRole("radio", { name: /^Tablet/ }));
    expect(onSelect).toHaveBeenCalledWith("tablet");
  });

  it("emits the base breakpoint for Desktop", () => {
    const { onSelect } = mount({ selected: "mobile" });
    fireEvent.click(screen.getByRole("radio", { name: /^Desktop/ }));
    expect(onSelect).toHaveBeenCalledWith("base");
  });

  it("names the base breakpoint Desktop, with its width and the widths it styles", () => {
    mount();
    expect(
      screen.getByRole("radio", {
        name: "Desktop · 992px and wider · previewed at 1280px",
      })
    ).toBeDefined();
  });

  it("describes each device in its accessible name and tooltip: its name, the widths it styles and the width it is previewed at", async () => {
    // A breakpoint at 991 reads 991 in both: the width an author styles at is
    // the width the control says, not a rounded one. The preview is a sample
    // inside that range, named after it.
    mount();
    const tablet = screen.getByRole("radio", {
      name: "Tablet · up to 991px · previewed at 820px",
    });
    expect(await tooltipOf(tablet)).toBe(
      "Tablet · up to 991px · previewed at 820px"
    );
    // A real tooltip, not the browser's slow one on top of it.
    expect(tablet.hasAttribute("title")).toBe(false);
  });
});

describe("focus", () => {
  it("draws the house ring on every device button, not the browser's outline", () => {
    // Off the button by a gap, so it shows on the chosen device's fill too.
    mount({ selected: "mobile" });
    for (const option of options()) {
      expect(option.className).toContain("focus-visible:ring-2");
      expect(option.className).toContain("focus-visible:ring-offset-1");
      expect(option.className).toContain("focus-visible:outline-none");
    }
  });
});

describe("which device is shown as being styled", () => {
  it("selects the device the author chose", () => {
    mount({ selected: "tablet" });
    expect(checked()).toEqual([screen.getByRole("radio", { name: /^Tablet/ })]);
  });

  it("shows the chosen device's exact preview width beside the buttons, unrounded", () => {
    mount({ selected: "tablet" });
    expect(activeWidth()?.textContent).toBe("820px");
  });

  it("shows Desktop's width as the width it is previewed at", () => {
    mount({ selected: "base" });
    expect(activeWidth()?.textContent).toBe("1280px");
  });

  it("shows the base as chosen for a breakpoint the site no longer defines", () => {
    // Where the host sends the edit, so the control and the edit agree.
    mount({ selected: "watch" });
    expect(checked()[0]?.getAttribute("aria-label")).toMatch(/^Desktop · /);
    expect(activeWidth()?.textContent).toBe("1280px");
  });

  it("keeps the active width shown at every top-bar width", () => {
    // The width being styled never gives way on a narrow bar: no container
    // query hides it.
    mount({ selected: "tablet" });
    const width = activeWidth();
    // The control: the width is drawn at all.
    expect(width).not.toBeNull();
    expect(width?.className).not.toMatch(/hidden/);
  });

  it("draws every device as an icon, with its words in the name and tooltip", () => {
    mount({ selected: "tablet" });
    for (const option of options()) {
      expect(option.textContent).toBe("");
      expect(option.querySelector("svg")).not.toBeNull();
    }
  });
});

describe("the gate on the saved read", () => {
  it("is inert until the saved breakpoints have been read", () => {
    const { onSelect } = mount({ status: "loading" });
    for (const option of options()) {
      expect((option as HTMLButtonElement).disabled).toBe(true);
    }
    fireEvent.keyDown(screen.getByRole("radiogroup"), { key: "ArrowRight" });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("shows nothing as chosen while it cannot be trusted", () => {
    mount({ status: "unavailable", selected: "tablet" });
    expect(checked()).toEqual([]);
  });
});

describe("keyboard operation", () => {
  it("moves the choice with the arrow keys", () => {
    const { onSelect } = mount({ selected: "base" });
    fireEvent.keyDown(screen.getByRole("radiogroup"), { key: "ArrowRight" });
    expect(onSelect).toHaveBeenCalledWith("tablet");
  });

  it("wraps at the end rather than stopping", () => {
    const { onSelect } = mount({ selected: "mobile" });
    fireEvent.keyDown(screen.getByRole("radiogroup"), { key: "ArrowRight" });
    expect(onSelect).toHaveBeenCalledWith("base");
  });

  it("keeps exactly one option in the tab order", () => {
    mount({ selected: "tablet" });
    const stops = options().filter(option => option.tabIndex === 0);
    expect(stops).toEqual([screen.getByRole("radio", { name: /^Tablet/ })]);
  });

  it("moves focus to the option the arrow key chose", () => {
    mount({ selected: "base" });
    options()[0]?.focus();
    fireEvent.keyDown(screen.getByRole("radiogroup"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(options()[1]);
  });

  it("leaves focus alone when the control is not ready", () => {
    mount({ status: "loading" });
    const before = document.activeElement;
    fireEvent.keyDown(screen.getByRole("radiogroup"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(before);
  });
});

describe("a site with no viewport breakpoints", () => {
  it("renders nothing rather than a control offering Desktop alone", () => {
    const { container } = mount({
      breakpoints: { viewport: [], container: [] },
    });
    expect(container.firstChild).toBeNull();
  });

  it("drops a breakpoint the compiler emits no bound for", () => {
    // Offered anyway, choosing it would style a breakpoint no query reaches.
    const rejected = {
      viewport: [
        { id: "tablet", label: "Tablet", maxWidth: 991 },
        { id: "broken", label: "Broken", maxWidth: 0 },
      ],
      container: [],
    } as unknown as BreakpointSet;
    mount({ breakpoints: rejected });
    expect(screen.getByRole("radio", { name: /^Tablet/ })).toBeDefined();
    expect(screen.queryByRole("radio", { name: /Broken/ })).toBeNull();
  });

  it("does not offer a stored row using the reserved base id", () => {
    const withReserved = {
      viewport: [{ id: "base", label: "Base", maxWidth: undefined }],
      container: [],
    } as unknown as BreakpointSet;
    const { container } = mount({ breakpoints: withReserved });
    expect(container.firstChild).toBeNull();
  });
});

describe("a stored set the compiler has to reconcile", () => {
  it("offers one option per id when a set carries the id twice", () => {
    mount({
      breakpoints: {
        viewport: [
          { id: "tablet", label: "Tablet", maxWidth: 991 },
          { id: "tablet", label: "Tablet Copy", maxWidth: 700 },
        ],
        container: [],
      },
    });
    expect(options()).toHaveLength(2);
  });

  it("offers one option when two breakpoints share a bound", () => {
    mount({
      breakpoints: {
        viewport: [
          { id: "alpha", label: "Alpha", maxWidth: 991 },
          { id: "beta", label: "Beta", maxWidth: 991 },
        ],
        container: [],
      },
    });
    expect(options()).toHaveLength(2);
    expect(
      screen.getByRole("radio", {
        name: "Beta · up to 991px · previewed at 820px",
      })
    ).toBeDefined();
  });

  it("labels the surviving breakpoint from the definition the compiler kept", () => {
    mount({
      breakpoints: {
        viewport: [
          { id: "tablet", label: "Draft", maxWidth: 700 },
          { id: "tablet", label: "Tablet", maxWidth: 991 },
        ],
        container: [],
      },
    });
    expect(
      screen.getByRole("radio", {
        name: "Tablet · up to 991px · previewed at 820px",
      })
    ).toBeDefined();
    expect(screen.queryByRole("radio", { name: /Draft/ })).toBeNull();
  });
});

/**
 * A site's breakpoints, `count` of them with the base counted as one: the
 * tiers from the widest down, so the first `count - 1` are taken.
 */
function devicesFor(count: number): BreakpointSet {
  const tiers = [
    { id: "laptop", label: "Laptop", maxWidth: 1199 },
    { id: "tablet", label: "Tablet", maxWidth: 991 },
    { id: "phone-l", label: "Phone L", maxWidth: 767 },
    { id: "phone", label: "Phone", maxWidth: 575 },
    { id: "phone-s", label: "Phone S", maxWidth: 375 },
    { id: "watch", label: "Watch", maxWidth: 280 },
  ];
  // Stored narrowest first, so the order on screen is the switcher's own.
  return { viewport: tiers.slice(0, count - 1).reverse(), container: [] };
}

const moreDevices = (): HTMLElement | null =>
  screen.queryByRole("button", { name: /^More devices/ });

function openMore(): HTMLElement[] {
  const trigger = moreDevices();
  if (trigger === null) throw new Error("no More devices button");
  fireEvent.pointerDown(trigger, { pointerType: "mouse" });
  return screen.getAllByRole("menuitemradio");
}

/** Each element's accessible name: its label, else its text. */
const names = (elements: HTMLElement[]): string[] =>
  elements.map(
    element => element.getAttribute("aria-label") ?? element.textContent ?? ""
  );

describe("the open device menu and the rest of the editor", () => {
  it("leaves the editor around it in the accessibility tree", () => {
    // As the zoom menu: a modal menu hides the focusable editor around it,
    // which axe reports as aria-hidden-focus.
    mount({ breakpoints: devicesFor(5) });
    const trigger = moreDevices();
    if (trigger === null) throw new Error("no More devices button");

    expect(openMore().length).toBeGreaterThan(0);

    expect(trigger.closest('[aria-hidden="true"]')).toBeNull();
    expect(document.querySelector('[aria-hidden="true"] button')).toBeNull();
  });
});

describe("how many devices are buttons", () => {
  it("offers nothing on a site with the base breakpoint alone", () => {
    const { container } = mount({ breakpoints: devicesFor(1) });
    expect(container.firstChild).toBeNull();
  });

  it("shows two buttons and no menu for two breakpoints", () => {
    mount({ breakpoints: devicesFor(2) });
    expect(names(options())).toEqual([
      "Desktop · 1200px and wider · previewed at 1280px",
      "Laptop · up to 1199px · previewed at 1199px",
    ]);
    expect(moreDevices()).toBeNull();
  });

  it("shows three buttons and no menu for three breakpoints", () => {
    mount({ breakpoints: devicesFor(3) });
    expect(options()).toHaveLength(3);
    expect(moreDevices()).toBeNull();
  });

  it("puts the fourth breakpoint in a menu, the base and the two widest staying buttons", () => {
    mount({ breakpoints: devicesFor(4) });
    expect(names(options())).toEqual([
      "Desktop · 1200px and wider · previewed at 1280px",
      "Laptop · up to 1199px · previewed at 1199px",
      "Tablet · up to 991px · previewed at 820px",
    ]);
    expect(names(openMore())).toEqual([
      "Phone L · up to 767px · previewed at 767px",
    ]);
  });

  it("lists every breakpoint past the third in the menu, widest first, for seven", () => {
    mount({ breakpoints: devicesFor(7) });
    expect(options()).toHaveLength(3);
    expect(names(openMore())).toEqual([
      "Phone L · up to 767px · previewed at 767px",
      "Phone · up to 575px · previewed at 390px",
      "Phone S · up to 375px · previewed at 375px",
      "Watch · up to 280px · previewed at 280px",
    ]);
  });

  it("names each device in the menu as its button would be named", () => {
    mount({ breakpoints: devicesFor(5) });
    expect(names(openMore())).toEqual([
      "Phone L · up to 767px · previewed at 767px",
      "Phone · up to 575px · previewed at 390px",
    ]);
  });

  it("keeps the menu outside the radio group, as its own button", () => {
    mount({ breakpoints: devicesFor(4) });
    const group = screen.getByRole("radiogroup", { name: "Device" });
    const more = moreDevices();
    expect(more).not.toBeNull();
    expect(group.contains(more)).toBe(false);
  });
});

describe("a device chosen from the menu", () => {
  it("emits the breakpoint's id", () => {
    const { onSelect } = mount({ breakpoints: devicesFor(7) });
    const phone = openMore().find(
      item =>
        item.getAttribute("aria-label") ===
        "Phone · up to 575px · previewed at 390px"
    );
    if (phone === undefined) throw new Error("no Phone item");
    fireEvent.click(phone);
    expect(onSelect).toHaveBeenCalledWith("phone");
  });

  it("shows on the menu's button, with its exact width beside the buttons, while it is the one styled", () => {
    mount({ breakpoints: devicesFor(7), selected: "phone" });
    const trigger = moreDevices();
    expect(trigger?.getAttribute("aria-label")).toBe(
      "More devices, styling Phone · up to 575px · previewed at 390px"
    );
    expect(trigger?.getAttribute("data-styling")).toBe("");
    expect(activeWidth()?.textContent).toBe("390px");
  });

  it("leaves no button checked, and the buttons where they were", () => {
    mount({ breakpoints: devicesFor(7), selected: "phone" });
    expect(checked()).toEqual([]);
    expect(names(options())).toEqual([
      "Desktop · 1200px and wider · previewed at 1280px",
      "Laptop · up to 1199px · previewed at 1199px",
      "Tablet · up to 991px · previewed at 820px",
    ]);
  });

  it("keeps the first button in the tab order when the choice is in the menu", () => {
    mount({ breakpoints: devicesFor(7), selected: "phone" });
    expect(options().filter(option => option.tabIndex === 0)).toEqual([
      options()[0],
    ]);
  });

  it("is marked as chosen in the open menu", () => {
    mount({ breakpoints: devicesFor(7), selected: "phone-s" });
    const marked = openMore().filter(
      item => item.getAttribute("aria-checked") === "true"
    );
    expect(marked.map(item => item.getAttribute("aria-label"))).toEqual([
      "Phone S · up to 375px · previewed at 375px",
    ]);
  });

  it("names the menu's button plainly while a button is the one styled", () => {
    mount({ breakpoints: devicesFor(7), selected: "tablet" });
    expect(moreDevices()?.getAttribute("aria-label")).toBe("More devices");
    expect(moreDevices()?.textContent).toBe("");
  });

  it("is inert until the saved breakpoints have been read", () => {
    mount({ breakpoints: devicesFor(7), status: "loading" });
    expect((moreDevices() as HTMLButtonElement | null)?.disabled).toBe(true);
  });
});

describe("arrow keys with a menu of devices", () => {
  it("move among the buttons only, wrapping past the last", () => {
    const { onSelect } = mount({
      breakpoints: devicesFor(7),
      selected: "tablet",
    });
    fireEvent.keyDown(screen.getByRole("radiogroup"), { key: "ArrowRight" });
    expect(onSelect).toHaveBeenCalledWith("base");
  });

  it("start from the first button when the choice is in the menu", () => {
    const { onSelect } = mount({
      breakpoints: devicesFor(7),
      selected: "phone",
    });
    fireEvent.keyDown(screen.getByRole("radiogroup"), { key: "ArrowRight" });
    expect(onSelect).toHaveBeenCalledWith("laptop");
  });
});

describe("the menu's button while a device in it is styled", () => {
  it("describes the device in its tooltip as every surface does", async () => {
    mount({ breakpoints: devicesFor(7), selected: "phone" });
    const trigger = moreDevices();
    if (trigger === null) throw new Error("no More devices button");
    expect(await tooltipOf(trigger)).toBe(
      "Phone · up to 575px · previewed at 390px"
    );
  });
});

describe("each device in the menu, one alone included", () => {
  it("reads as a choice: its glyph and name, its range set apart, named in full", () => {
    // Four devices put one in the menu, where a lone line of the tooltip's
    // words read as a tooltip rather than something to choose.
    mount({ breakpoints: devicesFor(4) });
    const [item, ...rest] = openMore();
    expect(rest).toEqual([]);
    expect(item?.querySelector("svg:not([data-indicator] svg)")).not.toBeNull();
    expect(item?.querySelector("[data-device-name]")?.textContent).toBe(
      "Phone L"
    );
    expect(item?.querySelector("[data-device-range]")?.textContent).toBe(
      "up to 767px · previewed at 767px"
    );
    // Named as its button would be, so a screen reader hears it whole.
    expect(item?.getAttribute("aria-label")).toBe(
      "Phone L · up to 767px · previewed at 767px"
    );
  });

  it("is named by its name and then its detail, the words it shows, for every device", () => {
    mount({ breakpoints: devicesFor(7) });
    for (const item of openMore()) {
      const shown = [
        item.querySelector("[data-device-name]")?.textContent,
        item.querySelector("[data-device-range]")?.textContent,
      ].join(" · ");
      expect(item.getAttribute("aria-label")).toBe(shown);
    }
  });

  it("hides the button's tooltip while its menu is open", async () => {
    mount({ breakpoints: devicesFor(4) });
    const trigger = moreDevices();
    if (trigger === null) throw new Error("no More devices button");
    expect(await tooltipOf(trigger)).toBe("More devices");
    openMore();
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  });
});

describe("an open menu when the saved breakpoints stop being trusted", () => {
  it("closes, so nothing in it can be chosen against an untrusted list", () => {
    const onSelect = vi.fn();
    const props = {
      breakpoints: devicesFor(7),
      selected: "base",
      onSelect,
    } as const;
    // Inside the shell's tooltip provider, as the top bar draws it.
    const { rerender } = render(
      <TooltipProvider delayDuration={0}>
        <BreakpointSwitcher {...props} status="ready" />
      </TooltipProvider>
    );
    openMore();
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(4);

    rerender(
      <TooltipProvider delayDuration={0}>
        <BreakpointSwitcher {...props} status="loading" />
      </TooltipProvider>
    );
    expect(screen.queryAllByRole("menuitemradio")).toEqual([]);
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("a width previewed in place of the device's own", () => {
  it("shows the previewed width in the warning colour, with Reset", () => {
    const onPreviewWidth = vi.fn();
    mount({ previewWidth: 900, onPreviewWidth });
    const width = activeWidth();
    expect(width?.textContent).toBe("900px");
    expect(width?.hasAttribute("data-previewing")).toBe(true);
    // The device being edited stays chosen.
    expect(checked().map(option => option.getAttribute("aria-label"))).toEqual([
      expect.stringMatching(/^Desktop/),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(onPreviewWidth).toHaveBeenCalledWith(null);
  });

  it("offers no Reset at the device's own width", () => {
    mount({ previewWidth: null, onPreviewWidth: vi.fn() });
    expect(activeWidth()?.textContent).toBe("1280px");
    expect(activeWidth()?.hasAttribute("data-previewing")).toBe(false);
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  });

  it("lets the author type a width, applied with Enter", () => {
    const onPreviewWidth = vi.fn();
    mount({ previewWidth: null, onPreviewWidth });
    fireEvent.click(screen.getByRole("button", { name: /^Preview width/ }));
    const field = screen.getByRole("spinbutton", { name: "Preview width" });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "600" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onPreviewWidth).toHaveBeenCalledWith(600);
    expect(screen.queryByRole("spinbutton")).toBeNull();
  });

  it("keeps a typed width inside the range, and the device's own as none", () => {
    const onPreviewWidth = vi.fn();
    mount({ previewWidth: 900, onPreviewWidth });
    const type = (value: string): void => {
      fireEvent.click(screen.getByRole("button", { name: /^Preview width/ }));
      const field = screen.getByRole("spinbutton", { name: "Preview width" });
      fireEvent.change(field, { target: { value } });
      fireEvent.keyDown(field, { key: "Enter" });
    };
    type("100");
    type("1280");
    expect(onPreviewWidth.mock.calls).toEqual([[320], [null]]);
  });

  it("cancels a typed width with Escape", () => {
    const onPreviewWidth = vi.fn();
    mount({ previewWidth: null, onPreviewWidth });
    fireEvent.click(screen.getByRole("button", { name: /^Preview width/ }));
    const field = screen.getByRole("spinbutton", { name: "Preview width" });
    fireEvent.change(field, { target: { value: "600" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onPreviewWidth).not.toHaveBeenCalled();
    expect(screen.queryByRole("spinbutton")).toBeNull();
    expect(activeWidth()?.textContent).toBe("1280px");
  });

  it("stays plain text where the host previews no other width", () => {
    mount();
    expect(screen.queryByRole("button", { name: /^Preview width/ })).toBeNull();
    expect(activeWidth()?.textContent).toBe("1280px");
  });
});

describe("a previewed width on a site with no viewport breakpoints", () => {
  const none = (): BreakpointSet => ({ viewport: [], container: [] });

  it("still shows the width and Reset, with no device buttons", () => {
    const onPreviewWidth = vi.fn();
    mount({ breakpoints: none(), previewWidth: 900, onPreviewWidth });
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(activeWidth()?.textContent).toBe("900px");
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(onPreviewWidth).toHaveBeenCalledWith(null);
  });

  it("offers the Desktop width to type over", () => {
    mount({ breakpoints: none(), previewWidth: null, onPreviewWidth: vi.fn() });
    expect(activeWidth()?.textContent).toBe("1280px");
  });
});

describe("the built-in screen sizes", () => {
  const builtIn = { breakpoints: BUILT_IN_BREAKPOINTS } as const;

  it("previews Desktop at 1280, Tablet at 820 and Mobile at 390, beside the buttons", () => {
    const shown = (selected: string): string | null | undefined => {
      cleanup();
      mount({ ...builtIn, selected });
      return activeWidth()?.textContent;
    };
    expect(shown("base")).toBe("1280px");
    expect(shown("tablet")).toBe("820px");
    expect(shown("mobile")).toBe("390px");
  });

  it("names each device's preview width and the widths it styles, in its tooltip", async () => {
    // The screen sizes stay where the layout switches (up to 1024 and 640);
    // the preview width is a sample inside them.
    mount(builtIn);
    expect(names(options())).toEqual([
      "Desktop · 1025px and wider · previewed at 1280px",
      "Tablet · up to 1024px · previewed at 820px",
      "Mobile · up to 640px · previewed at 390px",
    ]);
    expect(
      await tooltipOf(screen.getByRole("radio", { name: /^Mobile/ }))
    ).toBe("Mobile · up to 640px · previewed at 390px");
  });

  it("goes back to the device's preview width after a typed width and Reset", () => {
    // As the editor holds it: a typed width in place of the device's own,
    // `null` for the device's own.
    function Harness(): React.JSX.Element {
      const [previewed, setPreviewed] = React.useState<number | null>(null);
      return (
        <TooltipProvider delayDuration={0}>
          <BreakpointSwitcher
            breakpoints={BUILT_IN_BREAKPOINTS}
            selected="mobile"
            onSelect={vi.fn()}
            status="ready"
            previewWidth={previewed}
            onPreviewWidth={setPreviewed}
          />
        </TooltipProvider>
      );
    }
    render(<Harness />);
    expect(activeWidth()?.textContent).toBe("390px");

    fireEvent.click(screen.getByRole("button", { name: /^Preview width/ }));
    const field = screen.getByRole("spinbutton", { name: "Preview width" });
    fireEvent.change(field, { target: { value: "600" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(activeWidth()?.textContent).toBe("600px");
    // Still Mobile: a typed width previews, it never changes the device.
    expect(checked().map(option => option.getAttribute("aria-label"))).toEqual([
      expect.stringMatching(/^Mobile/),
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(activeWidth()?.textContent).toBe("390px");
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  });
});
