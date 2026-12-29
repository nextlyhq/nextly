/**
 * The rail never hides an entry without a cue. While its entries run past the
 * rail's height, it shows that more are there: a fade at the edge they run
 * past, and a "More" button that scrolls to them. With every entry in view,
 * neither shows. The rail's foot stays outside the scrolling list.
 *
 * jsdom lays nothing out, so each case gives the entries' list the sizes a
 * short window would, then lets the rail measure them as a scroll does.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({ logoText: "Nextly" }),
}));

import { RailColumn } from "../RailColumn";

/** The rail, with `count` entries and a foot. */
function renderRail(count: number) {
  render(
    <RailColumn
      settled
      foot={<div data-testid="rail-foot">Inbox Help Avatar</div>}
    >
      {Array.from({ length: count }, (_, i) => (
        <a key={i} href={`/admin/place-${i}`}>
          Place {i}
        </a>
      ))}
    </RailColumn>
  );
  return screen.getByRole("navigation");
}

/** Gives the list a window's sizes and scroll position, then lets it measure. */
function sizeAndScroll(
  list: HTMLElement,
  sizes: { scrollHeight: number; clientHeight: number; scrollTop: number }
) {
  for (const [name, value] of Object.entries(sizes)) {
    Object.defineProperty(list, name, { configurable: true, value });
  }
  fireEvent.scroll(list);
}

describe("the rail's entries on a short window", () => {
  it("show a fade and a More button while entries run past its bottom edge", () => {
    const list = renderRail(12);
    sizeAndScroll(list, { scrollHeight: 800, clientHeight: 400, scrollTop: 0 });

    expect(screen.getByRole("button", { name: "More" })).toBeVisible();
    expect(document.querySelector('[data-rail-fade="bottom"]')).not.toBeNull();
    // Nothing is above the first entry yet.
    expect(document.querySelector('[data-rail-fade="top"]')).toBeNull();
  });

  it("scroll to the entries out of view when More is pressed", () => {
    const list = renderRail(12);
    const scrollBy = vi.fn();
    Object.defineProperty(list, "scrollBy", {
      configurable: true,
      value: scrollBy,
    });
    sizeAndScroll(list, { scrollHeight: 800, clientHeight: 400, scrollTop: 0 });

    fireEvent.click(screen.getByRole("button", { name: "More" }));

    expect(scrollBy).toHaveBeenCalledTimes(1);
    const [options] = scrollBy.mock.calls[0] as [{ top: number }];
    // Down, by most of what the list shows.
    expect(options.top).toBeGreaterThan(0);
  });

  it("show the fade at the top instead once scrolled to the bottom, and no More", () => {
    const list = renderRail(12);
    sizeAndScroll(list, {
      scrollHeight: 800,
      clientHeight: 400,
      scrollTop: 400,
    });

    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    expect(document.querySelector('[data-rail-fade="top"]')).not.toBeNull();
    expect(document.querySelector('[data-rail-fade="bottom"]')).toBeNull();
  });

  it("show no cue when every entry is in view", () => {
    const list = renderRail(3);
    sizeAndScroll(list, { scrollHeight: 300, clientHeight: 400, scrollTop: 0 });

    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    expect(document.querySelector("[data-rail-fade]")).toBeNull();
  });

  it("drop the cue once the entries fit without More's slot, as a window resized taller leaves them", () => {
    const list = renderRail(8);
    // Short: the entries run 20px past the list, so More's slot shows.
    sizeAndScroll(list, { scrollHeight: 420, clientHeight: 400, scrollTop: 0 });
    const more = screen.getByRole("button", { name: "More" });
    // The slot takes its 28px from the list; the entries fit the list with
    // that height given back, as a fresh load at this size shows them.
    Object.defineProperty(more.parentElement!, "offsetHeight", {
      configurable: true,
      value: 28,
    });
    sizeAndScroll(list, { scrollHeight: 420, clientHeight: 400, scrollTop: 0 });

    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    expect(document.querySelector("[data-rail-fade]")).toBeNull();
  });

  it("drop the cue once the entries fit without More's slot, even with the list scrolled when the window grew", () => {
    const list = renderRail(8);
    // Scrolled near the end on a short window: More's slot shows.
    sizeAndScroll(list, {
      scrollHeight: 600,
      clientHeight: 400,
      scrollTop: 150,
    });
    const slot = document.querySelector("[data-rail-fade]")?.parentElement
      ?.nextElementSibling as HTMLElement;
    Object.defineProperty(slot, "offsetHeight", {
      configurable: true,
      value: 28,
    });
    // The window grew: the entries fit the list with the slot's height given
    // back, and the browser has clamped the offset to the furthest the list
    // can now scroll, still more than a pixel.
    sizeAndScroll(list, {
      scrollHeight: 420,
      clientHeight: 400,
      scrollTop: 20,
    });

    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    expect(document.querySelector("[data-rail-fade]")).toBeNull();
  });

  it("keep the cue where the entries run past even the slot's height", () => {
    const list = renderRail(12);
    sizeAndScroll(list, { scrollHeight: 800, clientHeight: 400, scrollTop: 0 });
    const more = screen.getByRole("button", { name: "More" });
    Object.defineProperty(more.parentElement!, "offsetHeight", {
      configurable: true,
      value: 28,
    });
    sizeAndScroll(list, { scrollHeight: 800, clientHeight: 400, scrollTop: 0 });

    expect(screen.getByRole("button", { name: "More" })).toBeVisible();
  });

  it("keep the foot outside the scrolling list, so it is always in view", () => {
    const list = renderRail(12);
    expect(list.contains(screen.getByTestId("rail-foot"))).toBe(false);
  });
});
