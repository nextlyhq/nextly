// @vitest-environment jsdom

/**
 * Landing on the page's Header or Footer row in the right panel: found by its
 * label, waited for while its choices load, and, where it can't be changed,
 * the page's settings themselves.
 *
 * @module admin/editor/page-settings/page-part-focus.test
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { useRef, type JSX, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { focusPagePart, usePagePanel } from "./page-part-focus";

function Panel({
  isPage = true,
  children,
}: {
  isPage?: boolean;
  children: ReactNode;
}): JSX.Element {
  const panel = useRef<HTMLElement>(null);
  usePagePanel(panel, isPage);
  return (
    <section ref={panel} tabIndex={-1} aria-label="Page settings">
      {children}
    </section>
  );
}

function Row({
  name,
  disabled = false,
}: {
  name: string;
  disabled?: boolean;
}): JSX.Element {
  return (
    <div>
      <label htmlFor={`row-${name}`}>{name}</label>
      <button id={`row-${name}`} type="button" disabled={disabled}>
        Site default
      </button>
    </div>
  );
}

const rows = (disabled: boolean): JSX.Element => (
  <>
    <Row name="Header" disabled={disabled} />
    <Row name="Footer" disabled={disabled} />
  </>
);

/** Long enough for every attempt to have been made. */
const settle = () => act(() => vi.advanceTimersByTime(2_000));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("focusPagePart", () => {
  it("lands on the row its label names, for the header and for the footer", () => {
    render(<Panel>{rows(false)}</Panel>);

    focusPagePart("header");
    settle();
    expect(document.activeElement).toBe(screen.getByLabelText("Header"));

    (document.activeElement as HTMLElement).blur();
    focusPagePart("footer");
    settle();
    expect(document.activeElement).toBe(screen.getByLabelText("Footer"));
  });

  it("waits for a panel drawn after the press, and for its row to take the focus", () => {
    const view = render(<p>The block</p>);
    focusPagePart("header");
    act(() => vi.advanceTimersByTime(50));

    view.rerender(<Panel>{rows(true)}</Panel>);
    act(() => vi.advanceTimersByTime(50));
    expect(document.activeElement).toBe(document.body);

    view.rerender(<Panel>{rows(false)}</Panel>);
    settle();
    expect(document.activeElement).toBe(screen.getByLabelText("Header"));
  });

  it("waits by the clock, however fast the screen draws", () => {
    // Every frame at once, as on a screen far faster than 60 a second.
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation(draw =>
      Number(setTimeout(() => draw(performance.now()), 1))
    );
    const view = render(<Panel>{rows(true)}</Panel>);
    focusPagePart("header");
    act(() => vi.advanceTimersByTime(1_000));
    view.rerender(<Panel>{rows(false)}</Panel>);
    act(() => vi.advanceTimersByTime(10));
    expect(document.activeElement).toBe(screen.getByLabelText("Header"));
  });

  it("lands on the page's settings where the row can't be changed", () => {
    render(<Panel>{rows(true)}</Panel>);
    focusPagePart("header");
    settle();
    expect(document.activeElement).toBe(
      screen.getByRole("region", { name: "Page settings" })
    );
  });

  it("leaves the focus where the author has put it since", () => {
    const view = render(<input aria-label="Search" />);
    focusPagePart("header");
    screen.getByLabelText("Search").focus();
    view.rerender(
      <>
        <input aria-label="Search" />
        <Panel>{rows(false)}</Panel>
      </>
    );
    settle();
    expect(document.activeElement).toBe(screen.getByLabelText("Search"));
  });

  it("finds no row in another document's settings", () => {
    render(<Panel isPage={false}>{rows(false)}</Panel>);
    focusPagePart("header");
    settle();
    expect(document.activeElement).toBe(document.body);
  });
});
