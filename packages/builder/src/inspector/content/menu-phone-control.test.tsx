// @vitest-environment jsdom
/**
 * A Menu's "Show ☰ menu on" in the right panel: the site's own screen sizes,
 * smallest first, between "Never" and "All screen sizes", the first size
 * below Desktop chosen while none is; and "Preview: Closed · Open" under it
 * while the canvas shows a screen size the Menu shows "☰" at, asked of the
 * rule the Menu's own rules are written from.
 */
import {
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type BreakpointSet,
} from "@nextlyhq/blocks-engine";
import { phoneMenuWidthOf } from "@nextlyhq/blocks-react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { editedBreakpointAtWidth } from "../../canvas/canvas-width";
import {
  HoveredBlockProvider,
  useMenuShownHolders,
  type MenuShown,
} from "../../canvas/hovered-block";
import type { EditorState } from "../../editor-state";
import { InspectorPanel } from "../inspector-panel";

import { phoneMenuDrawnAt } from "./menu-phone-control";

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

afterEach(() => {
  cleanup();
  clearBlocks();
});

/** The site's screen sizes as a new site has them. */
const DEFAULT_SIZES: BreakpointSet = {
  viewport: [
    { id: "desktop", label: "Desktop" },
    { id: "tablet", label: "Tablet", maxWidth: 991 },
    { id: "mobile", label: "Mobile", maxWidth: 767 },
  ],
  container: [],
};

/** The same, with a screen size the site added below Mobile. */
const WITH_SMALL_PHONE: BreakpointSet = {
  ...DEFAULT_SIZES,
  viewport: [
    ...DEFAULT_SIZES.viewport,
    { id: "small", label: "Small phone", maxWidth: 400 },
  ],
};

let holders: MenuShown | undefined;
function Holders(): null {
  holders = useMenuShownHolders();
  return null;
}

/** A Menu, its panel open on it at the screen size the canvas shows. */
async function mount(
  props: Record<string, unknown>,
  {
    sizes = DEFAULT_SIZES,
    shown = "desktop",
  }: { sizes?: BreakpointSet; shown?: string } = {}
) {
  const { menu } = await import("@nextlyhq/blocks-react/blocks");
  registerBlocks([menu] as never, { source: "menu-phone-control-test" });
  const document = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "m",
        type: "core/menu",
        version: 1,
        props: { links: [{ id: "one", label: "One", href: "/one" }], ...props },
      } as BlockNode,
    ],
  } as BlockDocument;
  const apply = vi.fn(() => document);
  const editor = {
    document,
    selectedId: "m",
    selection: { ids: ["m"], primary: "m" },
    applyAll: vi.fn(() => document),
    select: vi.fn(),
    apply,
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    composed: () => undefined,
  } as unknown as EditorState;
  const panel = (at: string) => (
    <HoveredBlockProvider>
      <Holders />
      <InspectorPanel editor={editor} breakpoints={sizes} breakpoint={at} />
    </HoveredBlockProvider>
  );
  const view = render(panel(shown));
  return { apply, show: (at: string) => view.rerender(panel(at)) };
}

/** "Show ☰ menu on", its choices as the menu lists them, and the one chosen. */
function phoneMenuOn() {
  const trigger = screen.getByLabelText("Show ☰ menu on");
  return {
    trigger,
    chosen: trigger.textContent,
    open: () => {
      fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
      return within(screen.getByRole("listbox"))
        .getAllByRole("option")
        .map(option => option.textContent);
    },
  };
}

/** The Preview choice; its section may be folded, which keeps it mounted. */
const preview = () =>
  screen.queryByRole("radiogroup", { name: "Preview", hidden: true });

describe('"Show ☰ menu on"', () => {
  it("offers the site's screen sizes smallest first, with Tablet and smaller chosen", async () => {
    await mount({});
    const setting = phoneMenuOn();
    expect(setting.chosen).toBe("Tablet and smaller");
    expect(setting.open()).toEqual([
      "Never",
      "Mobile",
      "Tablet and smaller",
      "All screen sizes",
    ]);
  });

  it("offers a screen size the site added, in its place by width", async () => {
    await mount({}, { sizes: WITH_SMALL_PHONE });
    expect(phoneMenuOn().open()).toEqual([
      "Never",
      "Small phone",
      "Mobile and smaller",
      "Tablet and smaller",
      "All screen sizes",
    ]);
  });

  it("stores the screen size chosen by its id", async () => {
    const { apply } = await mount({});
    phoneMenuOn().open();
    fireEvent.click(screen.getByRole("option", { name: "Mobile" }));
    const calls = apply.mock.calls as unknown as unknown[][];
    const op = calls.at(-1)?.[0] as
      | { patch?: { props?: Record<string, unknown> } }
      | undefined;
    expect(op?.patch?.props?.phoneMenuOn).toBe("mobile");
  });

  it("shows the default for a size the site no longer has", async () => {
    await mount({ phoneMenuOn: "gone" });
    expect(phoneMenuOn().chosen).toBe("Tablet and smaller");
  });

  it('says "Screen size", never "breakpoint"', async () => {
    await mount({});
    phoneMenuOn().open();
    expect(document.body.textContent?.toLowerCase()).not.toContain(
      "breakpoint"
    );
  });
});

describe('"Preview: Closed · Open"', () => {
  it("is offered only while the canvas shows a screen size with ☰", async () => {
    const { show } = await mount({});
    // Desktop: the links show, no ☰.
    expect(preview()).toBeNull();
    show("tablet");
    expect(preview()).not.toBeNull();
    show("mobile");
    expect(preview()).not.toBeNull();
  });

  it("follows the Menu's own choice", async () => {
    const { show } = await mount(
      { phoneMenuOn: "mobile" },
      { shown: "tablet" }
    );
    expect(preview()).toBeNull();
    show("mobile");
    expect(preview()).not.toBeNull();
  });

  it("asks nothing of a Menu that never folds, and everything of one that always does", async () => {
    const { show } = await mount({ phoneMenuOn: "never" }, { shown: "mobile" });
    expect(preview()).toBeNull();
    cleanup();
    clearBlocks();
    await mount({ phoneMenuOn: "always" }, { shown: "desktop" });
    expect(preview()).not.toBeNull();
    void show;
  });

  it("opens the phone menu on the canvas, and closes it, storing nothing", async () => {
    const { apply, show } = await mount({}, { shown: "mobile" });
    const group = preview();
    if (group === null) throw new Error("no preview");
    expect(
      within(group)
        .getByRole("radio", { name: "Closed", hidden: true })
        .getAttribute("aria-checked")
    ).toBe("true");
    fireEvent.click(
      within(group).getByRole("radio", { name: "Open", hidden: true })
    );
    expect(holders?.phone.get()).toBe(true);
    fireEvent.click(
      within(group).getByRole("radio", { name: "Closed", hidden: true })
    );
    expect(holders?.phone.get()).toBeNull();
    fireEvent.click(
      within(group).getByRole("radio", { name: "Open", hidden: true })
    );
    // The canvas closing it (the author pressed Close there) reads back.
    act(() => holders?.phone.set(null));
    expect(
      within(group)
        .getByRole("radio", { name: "Closed", hidden: true })
        .getAttribute("aria-checked")
    ).toBe("true");
    fireEvent.click(
      within(group).getByRole("radio", { name: "Open", hidden: true })
    );
    // Gone once the canvas shows a size with no ☰.
    show("desktop");
    expect(holders?.phone.get()).toBeNull();
    expect(apply).not.toHaveBeenCalled();
  });
});

describe("the panel's rule and the canvas's media query", () => {
  it("agree at every width, between screen sizes as well as at them", () => {
    // The canvas is laid out at a width; the Menu's rules show ☰ where that
    // width is at most the chosen size's (`@media (max-width: W)`). The panel
    // asks the screen size the canvas shows at that width instead.
    for (const sizes of [DEFAULT_SIZES, WITH_SMALL_PHONE]) {
      for (const choice of [
        undefined,
        "never",
        "always",
        "tablet",
        "mobile",
        "small",
        "gone",
      ]) {
        for (let width = 320; width <= 1600; width += 1) {
          const at = phoneMenuWidthOf(choice, sizes.viewport);
          const query =
            at === "all" ? true : at === "never" ? false : width <= at;
          const shown = editedBreakpointAtWidth(sizes, width);
          expect(
            phoneMenuDrawnAt(choice, sizes, shown),
            `${String(choice)} at ${String(width)}px (${shown})`
          ).toBe(query);
        }
      }
    }
  });
});
