// @vitest-environment jsdom
/**
 * The soft link that prefetches on intent: `next/link` with its own prefetch
 * off, asking the router for the page once a visitor points at the link or
 * moves focus to it, and only once.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ prefetch: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
// `next/link` by a stand-in that writes the prefetch it was handed.
vi.mock("next/link", () => ({
  default: ({
    prefetch,
    children,
    ...rest
  }: Record<string, unknown> & { children?: ReactNode }) =>
    createElement(
      "a",
      { ...rest, "data-prefetch": String(prefetch) },
      children
    ),
}));

const { IntentLink } = await import("./soft-link");

afterEach(() => {
  cleanup();
  router.prefetch.mockReset();
});

describe("a soft link that prefetches on intent", () => {
  it("turns Next.js's own prefetch off", () => {
    const { container } = render(<IntentLink href="/about">About</IntentLink>);
    expect(container.querySelector("a")?.getAttribute("data-prefetch")).toBe(
      "false"
    );
    expect(router.prefetch).not.toHaveBeenCalled();
  });

  it("asks for the page once a visitor points at it, and only once", () => {
    const { container } = render(<IntentLink href="/about">About</IntentLink>);
    const link = container.querySelector("a") as HTMLAnchorElement;
    fireEvent.pointerEnter(link);
    fireEvent.pointerEnter(link);
    fireEvent.focus(link);
    expect(router.prefetch).toHaveBeenCalledTimes(1);
    expect(router.prefetch).toHaveBeenCalledWith("/about");
  });

  it("asks on focus too, and still runs a handler of its own", () => {
    const onFocus = vi.fn();
    const { container } = render(
      <IntentLink href="/contact" onFocus={onFocus}>
        Contact
      </IntentLink>
    );
    fireEvent.focus(container.querySelector("a") as HTMLAnchorElement);
    expect(router.prefetch).toHaveBeenCalledWith("/contact");
    expect(onFocus).toHaveBeenCalledTimes(1);
  });
});
