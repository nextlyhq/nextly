// @vitest-environment jsdom
/**
 * A list's footer: the items a list keeps in view whatever its length.
 *
 * A long list scrolls inside its viewport. An item that must always be
 * reachable, such as a "Custom…" that turns the picker into a field, sits in
 * the footer: after every row and held at the viewport's foot while the rows
 * scroll under it, and still one of the list's options, in its place, for
 * the pointer, the keyboard and a screen reader. The scroll arrows, drawn
 * over the list's ends, would cover it, so a list with a footer has none.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../select";

afterEach(cleanup);

/**
 * A viewport taller inside than it is drawn, as a long list's is, so the
 * list would draw its scroll-down arrow: jsdom lays nothing out, and
 * without this no arrow is ever drawn, with a footer or without one.
 */
function stubOverflowingViewport(): () => void {
  const scroll = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollHeight"
  );
  const client = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "clientHeight"
  );
  const isViewport = (element: HTMLElement) =>
    element.hasAttribute("data-radix-select-viewport");
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return isViewport(this) ? 1000 : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return isViewport(this) ? 100 : 0;
    },
  });
  return () => {
    if (scroll)
      Object.defineProperty(HTMLElement.prototype, "scrollHeight", scroll);
    if (client)
      Object.defineProperty(HTMLElement.prototype, "clientHeight", client);
  };
}

/** The drawing the picker's list observes that jsdom does not draw. */
function stubDrawing(): void {
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const STEPS = Array.from({ length: 20 }, (_, index) => `Step ${index + 1}`);

function List({
  onValueChange,
}: {
  onValueChange?: (value: string) => void;
}): React.JSX.Element {
  return (
    <Select open onValueChange={onValueChange}>
      <SelectTrigger aria-label="Padding">
        <SelectValue />
      </SelectTrigger>
      <SelectContent footer={<SelectItem value="custom">Custom…</SelectItem>}>
        {STEPS.map(step => (
          <SelectItem key={step} value={step}>
            {step}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

describe("a select list's footer", () => {
  it("sits after every row, held at the list's foot, as its last option", () => {
    stubDrawing();
    render(<List />);
    const viewport = document.querySelector("[data-radix-select-viewport]");
    const custom = screen.getByRole("option", { name: "Custom…" });
    const footer = custom.closest<HTMLElement>('[data-slot="select-footer"]');
    expect(footer).not.toBeNull();
    // In the viewport, its last child, where the list orders its options.
    expect(footer?.parentElement).toBe(viewport);
    expect(viewport?.lastElementChild).toBe(footer);
    expect(footer?.className).toContain("sticky");
    expect(screen.getAllByRole("option").at(-1)).toBe(custom);
  });

  it("draws no scroll arrow over a long list's foot, where one would cover it", async () => {
    stubDrawing();
    const restore = stubOverflowingViewport();
    try {
      // The control: without a footer, the long list draws its arrow.
      const { unmount } = render(
        <Select open>
          <SelectTrigger aria-label="Padding" />
          <SelectContent>
            {STEPS.map(step => (
              <SelectItem key={step} value={step}>
                {step}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
      await waitFor(() =>
        expect(
          document.querySelector('[data-slot="select-scroll-down-button"]')
        ).not.toBeNull()
      );
      unmount();
      render(<List />);
      await screen.findByRole("option", { name: "Custom…" });
      expect(
        document.querySelector('[data-slot="select-scroll-down-button"]')
      ).toBeNull();
    } finally {
      restore();
    }
  });

  it("draws a list as before where the footer is empty", () => {
    stubDrawing();
    render(
      <Select open>
        <SelectTrigger aria-label="Status" />
        <SelectContent footer={null}>
          <SelectItem value="open">Open</SelectItem>
        </SelectContent>
      </Select>
    );
    expect(document.querySelector('[data-slot="select-footer"]')).toBeNull();
  });

  it("is chosen by a click", () => {
    stubDrawing();
    const chosen = vi.fn();
    render(<List onValueChange={chosen} />);
    const custom = screen.getByRole("option", { name: "Custom…" });
    fireEvent.pointerUp(custom, { pointerType: "mouse" });
    fireEvent.click(custom);
    expect(chosen).toHaveBeenCalledWith("custom");
  });

  it("is reached by End from the keyboard, and chosen by Enter", async () => {
    stubDrawing();
    const chosen = vi.fn();
    render(<List onValueChange={chosen} />);
    // The list moves focus a tick after the key, as Radix does.
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "End" });
    const custom = screen.getByRole("option", { name: "Custom…" });
    await waitFor(() => expect(document.activeElement).toBe(custom));
    fireEvent.keyDown(custom, { key: "Enter" });
    expect(chosen).toHaveBeenCalledWith("custom");
  });

  it("draws no footer without one", () => {
    stubDrawing();
    render(
      <Select open>
        <SelectTrigger aria-label="Status" />
        <SelectContent>
          <SelectItem value="open">Open</SelectItem>
        </SelectContent>
      </Select>
    );
    expect(document.querySelector('[data-slot="select-footer"]')).toBeNull();
    // Every other list is drawn as before: its viewport keeps the room for
    // the scroll arrows and hides its own scrollbar, as Radix draws it.
    const viewport = document.querySelector<HTMLElement>(
      "[data-radix-select-viewport]"
    );
    expect(viewport?.className).toContain("scroll-py-7");
    expect(viewport?.className).not.toContain("scrollbar-width");
    expect(viewport?.className).not.toContain("scroll-pb-14");
    expect(viewport?.lastElementChild?.getAttribute("role")).toBe("option");
  });
});
