// @vitest-environment jsdom

/**
 * Where a Design editor opens: beside the row it was opened from, level with
 * it, just outside the panel's outer edge, and held there by the builder's
 * popup rule.
 *
 * jsdom lays nothing out, so boxes are stated: the window's, the top bar's,
 * the panel's, the row's and the popup's own size. The popover library
 * positions from those exactly as it would in a browser, and writes where it
 * put the popup on its wrapper.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Popover, PopoverTrigger } from "@nextlyhq/ui";
import * as React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { BesidePanelAnchor, BesidePanelContent } from "./variable-popup-parts";

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const TOP_BAR_HEIGHT = 48;
const GAP = 8;

let windowSize = { width: 1440, height: 900 };
/** The panel the rows scroll in: the builder's left panel. */
let panelBox: Box = { left: 48, top: 48, width: 300, height: 820 };
/** The row an editor opens from, inside the panel's 12px padding. */
let rowBox: Box = { left: 60, top: 300, width: 276, height: 30 };
/** The editor's own size, which a test changes as its content would. */
let size = { width: 240, height: 300 };

const rectOf = (box: Box): DOMRect =>
  ({
    ...box,
    x: box.left,
    y: box.top,
    right: box.left + box.width,
    bottom: box.top + box.height,
    toJSON: () => box,
  }) as DOMRect;

const isWrapper = (element: Element): boolean =>
  element.hasAttribute("data-radix-popper-content-wrapper");
const isContent = (element: Element): boolean =>
  element.getAttribute("data-slot") === "popover-content";

/** Where the popover put the popup: the wrapper's `translate(x, y)`. */
function placedAt(wrapper: HTMLElement): { left: number; top: number } {
  const match = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(
    wrapper.style.transform
  );
  return match === null
    ? { left: 0, top: -9999 }
    : { left: Number(match[1]), top: Number(match[2]) };
}

function setWindow(width: number, height: number): void {
  windowSize = { width, height };
  for (const [target, w, h] of [
    [window, "innerWidth", "innerHeight"],
    [document.documentElement, "clientWidth", "clientHeight"],
  ] as const) {
    Object.defineProperty(target, w, { value: width, configurable: true });
    Object.defineProperty(target, h, { value: height, configurable: true });
  }
}

beforeAll(() => {
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
  const own = (element: HTMLElement, axis: "width" | "height"): number =>
    isWrapper(element) || isContent(element) ? size[axis] : 0;
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return own(this, "width");
    },
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return own(this, "height");
    },
  });
  Element.prototype.getBoundingClientRect = function boxOf(
    this: Element
  ): DOMRect {
    if (isWrapper(this)) {
      return rectOf({ ...placedAt(this as HTMLElement), ...size });
    }
    if (this.classList.contains("nx-builder-topbar")) {
      return rectOf({
        left: 0,
        top: 0,
        width: windowSize.width,
        height: TOP_BAR_HEIGHT,
      });
    }
    if (this.getAttribute("data-testid") === "panel") return rectOf(panelBox);
    if (this.getAttribute("data-testid") === "row") return rectOf(rowBox);
    return rectOf({ left: 0, top: 0, width: 0, height: 0 });
  };
});

beforeEach(() => {
  setWindow(1440, 900);
  panelBox = { left: 48, top: 48, width: 300, height: 820 };
  rowBox = { left: 60, top: 300, width: 276, height: 30 };
  size = { width: 240, height: 300 };
});

afterEach(cleanup);

function Editor({ rows }: { rows: number }): React.JSX.Element {
  const row = React.useRef<HTMLDivElement>(null);
  return (
    <>
      <header className="nx-builder-topbar" />
      <div data-testid="panel" style={{ overflowY: "auto" }}>
        <Popover open>
          {/* As in the panel: the row holds the button that opens it, which
              the popover would otherwise take for its anchor. */}
          <BesidePanelAnchor row={row} />
          <div data-testid="row" ref={row}>
            <PopoverTrigger>Brand</PopoverTrigger>
          </div>
          <BesidePanelContent aria-label="Edit Brand">
            {Array.from({ length: rows }, (_, at) => (
              <p key={at}>Field {at}</p>
            ))}
          </BesidePanelContent>
        </Popover>
      </div>
    </>
  );
}

const wrapper = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    "[data-radix-popper-content-wrapper]"
  );
  if (found === null) throw new Error("no editor open");
  return found;
};
const content = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    '[data-slot="popover-content"]'
  );
  if (found === null) throw new Error("no editor open");
  return found;
};

async function opened(): Promise<ReturnType<typeof render>> {
  const view = render(<Editor rows={3} />);
  await waitFor(() =>
    expect(content().getAttribute("data-nx-popup")).toBe("held")
  );
  return view;
}

const panelEdge = (): number => panelBox.left + panelBox.width;

describe("a Design editor when it opens", () => {
  it("opens just outside the panel's outer edge, level with its row", async () => {
    await opened();
    expect(content().getAttribute("data-nx-popup-side")).toBe("right");
    expect(placedAt(wrapper())).toEqual({
      left: panelEdge() + GAP,
      top: rowBox.top,
    });
  });

  it("opens outside the panel's scrollbar, not over it", async () => {
    // A classic scrollbar takes 15px from the panel's inside, so the row
    // ends 15px further in than the panel does.
    rowBox = { ...rowBox, width: rowBox.width - 15 };
    await opened();
    expect(placedAt(wrapper()).left).toBe(panelEdge() + GAP);
  });

  it("opens outside the panel from a row that runs to the panel's edge", async () => {
    rowBox = { left: 48, top: 300, width: 300, height: 30 };
    await opened();
    expect(placedAt(wrapper()).left).toBe(panelEdge() + GAP);
  });

  it("moves up just enough to fit from a row low in a short window", async () => {
    setWindow(1280, 720);
    panelBox = { ...panelBox, height: 640 };
    rowBox = { ...rowBox, top: 660 };
    size = { width: 240, height: 420 };
    await opened();
    const at = placedAt(wrapper());
    expect(at.top + size.height).toBe(720 - 8);
    expect(at.left).toBe(panelEdge() + GAP);
  });

  it("stays inside the window and off its row with no room beside the panel", async () => {
    // A window so narrow that the editor fits on neither side of the row.
    setWindow(520, 720);
    await opened();
    const at = placedAt(wrapper());
    const room = Number.parseFloat(
      wrapper().style.getPropertyValue("--radix-popper-available-width")
    );
    // Never over the row or the panel it sits in.
    expect(at.left).toBeGreaterThanOrEqual(panelEdge());
    // Held to the room it has, inside the window's edge.
    expect(at.left + Math.min(size.width, room)).toBeLessThanOrEqual(520 - 8);
  });
});

describe("a Design editor while it is open", () => {
  it("stays exactly where it is as its content grows", async () => {
    const view = await opened();
    const before = placedAt(wrapper());
    for (let edit = 1; edit <= 5; edit += 1) {
      size = { ...size, height: size.height + 24 };
      view.rerender(<Editor rows={3 + edit} />);
      await act(async () => {
        await Promise.resolve();
      });
      expect(placedAt(wrapper())).toEqual(before);
    }
  });

  it("follows its row as the panel scrolls", async () => {
    await opened();
    const before = placedAt(wrapper());
    rowBox = { ...rowBox, top: rowBox.top - 100 };
    await act(async () => {
      document
        .querySelector('[data-testid="panel"]')
        ?.dispatchEvent(new Event("scroll"));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(placedAt(wrapper())).toEqual({
        left: before.left,
        top: before.top - 100,
      })
    );
  });
});
