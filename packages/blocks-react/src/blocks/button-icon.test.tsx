// @vitest-environment jsdom
/**
 * A Button's icon: drawn from the same icon set as the Icon block, before or
 * after the label, in the button's text color, and hidden from screen readers
 * while the label names the button. A Button with no icon renders exactly as
 * one did before icons existed.
 */
import type { BlockNode } from "@nextlyhq/blocks-engine";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { createStandaloneContext, type PageContext } from "../context";
import { resolveLucideIcon } from "../icons/lucide";

import { button, renderButton, type ButtonProps } from "./button";

const NODE: BlockNode = {
  id: "n1",
  type: "core/button",
  version: 1,
  props: {},
};

/** The part classes the render asks for, named so a test can find them. */
const partClass = (name: string): string => `part-${name}`;

async function draw(
  props: ButtonProps,
  // `null` for a host with no icon resolver at all.
  resolveIcon: PageContext["resolveIcon"] | null = resolveLucideIcon
): Promise<HTMLElement> {
  const ctx = createStandaloneContext(
    resolveIcon === null ? {} : { resolveIcon }
  );
  const markup = renderToStaticMarkup(
    await renderButton({
      props,
      node: NODE,
      className: "nx-n1",
      partClass,
      ctx,
      renderSlot: () => null,
    })
  );
  const host = document.createElement("div");
  host.innerHTML = markup;
  return host.firstElementChild as HTMLElement;
}

/** What the button holds, in order: "icon" for the SVG, else the text. */
function order(root: HTMLElement): string[] {
  return [...root.childNodes].map(child =>
    child.nodeName.toLowerCase() === "svg" ? "icon" : (child.textContent ?? "")
  );
}

describe("a Button's icon", () => {
  it("draws the icon after the label by default", async () => {
    const root = await draw({
      label: "Start Browsing",
      icon: "lucide:arrow-right",
    });
    expect(order(root)).toEqual(["Start Browsing", "icon"]);
  });

  it("draws the icon before the label when placed before", async () => {
    const root = await draw({
      label: "Find Dealer",
      icon: "lucide:map-pin",
      iconPlace: "before",
    });
    expect(order(root)).toEqual(["icon", "Find Dealer"]);
  });

  it("draws the icon in the button's text color, so a hover color recolors it", async () => {
    const svg = (
      await draw({ label: "Go", icon: "lucide:arrow-right" })
    ).querySelector("svg");
    // Stroked lucide icons paint with the stroke.
    expect(svg?.getAttribute("stroke")).toBe("currentColor");
  });

  it("marks the button and the icon with their parts, which lay them out on one line", async () => {
    const root = await draw({ label: "Go", icon: "lucide:arrow-right" });
    expect(root.classList.contains("part-with-icon")).toBe(true);
    expect(root.querySelector("svg")?.classList.contains("part-icon")).toBe(
      true
    );
  });

  it("hides the icon from screen readers while the label names the button", async () => {
    const root = await draw({ label: "Go", icon: "lucide:arrow-right" });
    expect(root.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(root.textContent).toBe("Go");
  });

  it("names an icon-only button by its Screen reader label", async () => {
    const root = await draw({
      label: "",
      icon: "lucide:arrow-right",
      ariaLabel: "Next page",
    });
    expect(root.getAttribute("aria-label")).toBe("Next page");
    expect(root.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("draws the icon in a link as well as a button", async () => {
    const root = await draw({
      label: "Shop",
      href: "/shop",
      icon: "lucide:arrow-right",
    });
    expect(root.nodeName).toBe("A");
    expect(order(root)).toEqual(["Shop", "icon"]);
  });

  it("renders a Button with no icon exactly as before", async () => {
    // The markup a Button had before icons existed, byte for byte.
    expect((await draw({ label: "Send" })).outerHTML).toBe(
      '<button class="nx-n1" type="button">Send</button>'
    );
    expect((await draw({ label: "Go", href: "/x" })).outerHTML).toBe(
      '<a class="nx-n1" href="/x">Go</a>'
    );
  });

  it("renders as if it had no icon where the host can't draw it", async () => {
    // An unknown icon, and a host with no icon set at all.
    expect(
      (await draw({ label: "Send", icon: "lucide:no-such-icon" })).outerHTML
    ).toBe('<button class="nx-n1" type="button">Send</button>');
    expect(
      (await draw({ label: "Send", icon: "lucide:arrow-right" }, null))
        .outerHTML
    ).toBe('<button class="nx-n1" type="button">Send</button>');
  });

  it("offers Icon from the Icon block's picker, and Place, after the text by default", () => {
    expect(button.props?.icon).toMatchObject({ label: "Icon", type: "icon" });
    expect(button.props?.iconPlace).toMatchObject({
      label: "Place",
      type: "select",
      options: ["before", "after"],
      optionLabels: { before: "Before the text", after: "After the text" },
    });
    expect(button.defaultProps?.iconPlace).toBe("after");
  });
});
