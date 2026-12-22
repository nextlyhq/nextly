// @vitest-environment jsdom
/**
 * The soft link that prefetches on intent: `next/link` with its own prefetch
 * off, asking the router for the page whenever a visitor points at the link
 * or moves focus to it; the router keeps what it fetched while it is fresh.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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

  it("asks for the page whenever a visitor points at it, so a link left on screen stays fresh", () => {
    const { container } = render(<IntentLink href="/about">About</IntentLink>);
    const link = container.querySelector("a") as HTMLAnchorElement;
    fireEvent.pointerEnter(link);
    fireEvent.pointerEnter(link);
    expect(router.prefetch).toHaveBeenCalledTimes(2);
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

// Every site choosing intent prefetching draws this entry: without its
// directive a host would run the router hook on the server, and fail.
describe("the published soft-link entry", () => {
  it("starts with the client directive", () => {
    const built = join(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "dist",
      "soft-link.mjs"
    );
    expect(readFileSync(built, "utf8").trimStart()).toMatch(
      /^["']use client["'];/
    );
  });
});
