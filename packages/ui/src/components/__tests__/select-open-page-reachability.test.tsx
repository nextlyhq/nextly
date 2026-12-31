// @vitest-environment jsdom
/**
 * An open select's picker leaves the page beside it reachable to assistive
 * technology, and lifts only the hiding the picker itself drew. Radix marks
 * every element outside the open picker `aria-hidden` while the page's
 * controls stay in the tab order, which hides the page from a screen reader
 * without taking it out of reach (axe: `aria-hidden-focus`). The region
 * hidden before the picker opened pins the boundary between the two
 * hidings: it holds a control in the tab order, and it is the assertion
 * that fails against a sweep that lifts every hiding rather than only the
 * picker's — hiding the page already carried, a modal dialog's or an
 * author's, has to survive. Decoration an author hid keeps its hiding, the
 * form fallback beside the trigger keeps its own, and the picker keeps its
 * listbox, the trigger's semantics and the page's tab order untouched.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Select, SelectContent, SelectItem, SelectTrigger } from "../select";

afterEach(cleanup);

/** The drawing the picker's list observes that jsdom does not draw. */
function stubDrawing(): void {
  Element.prototype.scrollIntoView ??= () => {};
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

/**
 * Render a page with a plain control, a hidden decoration and a region the
 * page hid before the picker opened — one holding a control in the tab
 * order — and the picker open over all of it.
 */
function openPickerOverAPage(): {
  beside: HTMLElement;
  decoration: Element;
  preHidden: HTMLElement;
} {
  stubDrawing();
  render(
    <div>
      <button type="button">Beside the select</button>
      <span aria-hidden="true">Decoration</span>
      <div aria-hidden="true">
        <button type="button">Hidden before the picker opened</button>
      </div>
      <Select open>
        <SelectTrigger aria-label="Status" />
        <SelectContent>
          <SelectItem value="open">Open</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
  // The control beside the select, the decoration and the pre-hidden
  // region on the same page, found whether or not the picker's hiding
  // covers them.
  const beside = document.querySelector("button");
  const page = beside?.parentElement ?? null;
  const decoration = page?.querySelector(":scope > span") ?? null;
  // Found by its place on the page, not by its hiding: in the broken state
  // this test exists to catch, the sweep has already lifted the region's
  // aria-hidden by the time the helper runs.
  const preHidden = page?.querySelector<HTMLElement>(":scope > div") ?? null;
  if (
    beside === null ||
    page === null ||
    decoration === null ||
    preHidden === null
  ) {
    throw new Error("the page beside the select is gone");
  }
  return { beside, decoration, preHidden };
}

/** Whether an element, or anything around it, is hidden from assistive technology. */
function hiddenFromReaders(element: Element): boolean {
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    if (at.getAttribute("aria-hidden") === "true") return true;
  }
  return false;
}

describe("an open select's picker", () => {
  it("leaves the page beside it reachable to assistive technology", () => {
    const { beside } = openPickerOverAPage();
    expect(hiddenFromReaders(beside)).toBe(false);
  });

  it("keeps the hiding the page had before the picker opened", () => {
    const { preHidden } = openPickerOverAPage();
    // The region holds a control in the tab order and was hidden before the
    // picker opened; that hiding is the page's own, not the picker's to
    // lift.
    expect(preHidden.getAttribute("aria-hidden")).toBe("true");
    expect(preHidden.querySelector("button")).toBeTruthy();
  });

  it("keeps decoration the author hid out of the accessibility tree", () => {
    const { decoration } = openPickerOverAPage();
    expect(decoration.getAttribute("aria-hidden")).toBe("true");
  });

  it("keeps the picker's listbox and the trigger's semantics", () => {
    openPickerOverAPage();
    expect(screen.getByRole("option", { name: "Open" })).toBeTruthy();
    const trigger = screen.getByRole("combobox");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.getAttribute("aria-controls")).toBeTruthy();
  });

  it("leaves the page's tab order as the author wrote it", () => {
    const { beside } = openPickerOverAPage();
    // Earning an axe pass by pushing the page out of the tab order would be
    // a different regression; the page keeps its control as it was written.
    expect(beside.getAttribute("tabindex")).toBeNull();
  });

  it("keeps the form fallback beside the trigger hidden", () => {
    stubDrawing();
    render(
      <form>
        <button type="button">Beside the select</button>
        <Select open name="status">
          <SelectTrigger aria-label="Status" />
          <SelectContent>
            <SelectItem value="open">Open</SelectItem>
          </SelectContent>
        </Select>
      </form>
    );
    // Radix's native select mirrors the chosen value for the form. Its
    // `tabindex="-1"` keeps it out of the tab order, so the page around the
    // picker can be un-hidden without exposing this duplicate of the
    // trigger's semantics to a screen reader.
    const fallback = document.querySelector("select");
    if (fallback === null) throw new Error("the form fallback is gone");
    expect(fallback.getAttribute("aria-hidden")).toBe("true");
    expect(fallback.getAttribute("tabindex")).toBe("-1");
  });
});
