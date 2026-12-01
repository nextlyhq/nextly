// @vitest-environment jsdom
/**
 * A Button wearing a block style that carries an icon draws that icon, as the
 * page, the canvas and a preview draw it: through `PageRenderer`, from the
 * site's styles. Its own icon goes over the style's, and "No icon" removes
 * it. A Button whose styles carry no icon renders byte for byte as before.
 */
import type {
  BlockDocument,
  BlockNode,
  NamedClass,
} from "@nextlyhq/blocks-engine";
import { prerender } from "react-dom/static";
import { describe, expect, it } from "vitest";

import { createStandaloneContext } from "../context";
import { resolveLucideIcon } from "../icons/lucide";
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";

import { coreBlocks } from ".";

const ARROW = "look:core/button:arrow";
const PLAIN = "look:core/button:plain";

const arrowStyle: NamedClass = {
  id: ARROW,
  slug: "button-arrow",
  label: "Primary with arrow",
  orderIndex: 0,
  blockType: "core/button",
  styles: { base: { base: { color: "#123456" } } },
  icon: "lucide:arrow-right",
  iconPlace: "after",
};

const plainStyle: NamedClass = {
  id: PLAIN,
  slug: "button-plain",
  orderIndex: 1,
  blockType: "core/button",
  styles: { base: { base: { color: "#654321" } } },
};

function buttonNode(
  id: string,
  props: Record<string, unknown>,
  classes?: string[]
): BlockNode {
  return {
    id,
    type: "core/button",
    version: 1,
    props: { label: id, type: "button", iconPlace: "after", ...props },
    ...(classes === undefined ? {} : { classes }),
  };
}

/**
 * The page drawn as a published page draws it (`canvas` false) or as the
 * builder's canvas does (`canvas` true, with node addresses), from these
 * site styles.
 */
async function draw(
  nodes: BlockNode[],
  library: readonly NamedClass[],
  canvas = false
): Promise<HTMLElement> {
  const document: BlockDocument = { formatVersion: 1, kind: "page", nodes };
  const { prelude } = await prerender(
    <PageRenderer
      document={document}
      blocks={createBlockResolver(coreBlocks)}
      context={createStandaloneContext({
        resolveIcon: resolveLucideIcon,
        ...(canvas ? { canvas: true } : {}),
      })}
      siteStyles={{
        breakpoints: { viewport: [], container: [] },
        classes: library,
      }}
      {...(canvas ? { nodeAttribute: true } : {})}
    />
  );
  const host = window.document.createElement("div");
  host.innerHTML = await new Response(prelude).text();
  return host;
}

/** The button drawn for a node, by its label. */
function buttonOf(host: HTMLElement, label: string): HTMLElement {
  const found = [...host.querySelectorAll("button, a")].find(
    element => element.textContent === label
  );
  if (found === undefined) throw new Error(`no button "${label}"`);
  return found as HTMLElement;
}

/** What the button holds, in order: "icon" for the SVG, else the text. */
function order(root: HTMLElement): string[] {
  return [...root.childNodes].map(child =>
    child.nodeName.toLowerCase() === "svg" ? "icon" : (child.textContent ?? "")
  );
}

/** The icon's name, as Lucide draws it, or `null` for no icon. */
function iconName(root: HTMLElement): string | null {
  const svg = root.querySelector("svg");
  return svg === null ? null : (svg.getAttribute("data-icon") ?? svg.outerHTML);
}

describe.each([
  ["the published page", false],
  ["the builder's canvas", true],
])("a Button wearing a style with an icon, on %s", (_where, canvas) => {
  it("draws the style's icon, at the style's place", async () => {
    const host = await draw(
      [buttonNode("Shop", {}, [ARROW])],
      [arrowStyle, plainStyle],
      canvas
    );
    const shop = buttonOf(host, "Shop");
    expect(order(shop)).toEqual(["Shop", "icon"]);
    // Hidden from screen readers: the label names the button.
    expect(shop.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("draws the button's own icon over the style's", async () => {
    const host = await draw(
      [
        buttonNode("Own", { icon: "lucide:map-pin", iconPlace: "before" }, [
          ARROW,
        ]),
        buttonNode("Styled", {}, [ARROW]),
      ],
      [arrowStyle],
      canvas
    );
    const own = buttonOf(host, "Own");
    expect(order(own)).toEqual(["icon", "Own"]);
    expect(iconName(own)).not.toBe(iconName(buttonOf(host, "Styled")));
  });

  it("draws no icon on a button set to No icon", async () => {
    const host = await draw(
      [buttonNode("Bare", { icon: "none" }, [ARROW])],
      [arrowStyle],
      canvas
    );
    expect(order(buttonOf(host, "Bare"))).toEqual(["Bare"]);
  });

  it("draws no icon on a button wearing a style without one", async () => {
    const host = await draw(
      [buttonNode("Plain", {}, [PLAIN])],
      [arrowStyle, plainStyle],
      canvas
    );
    expect(order(buttonOf(host, "Plain"))).toEqual(["Plain"]);
  });
});

describe("a site whose styles carry no icon", () => {
  it("renders its buttons byte for byte as before", async () => {
    const nodes = [
      buttonNode("A", {}, [PLAIN]),
      buttonNode("B", { icon: "lucide:map-pin" }),
      buttonNode("C", { href: "/c" }),
    ];
    const host = await draw(nodes, [plainStyle]);
    // Each button as it was drawn before a style could carry an icon, taken
    // from this render on the code before the change.
    expect(
      ["A", "B", "C"].map(label => buttonOf(host, label).outerHTML)
    ).toEqual([
      '<button class="nx-pb-1vx24ypc2tq nx-l-button-plain nx-bt-core--button" type="button">A</button>',
      '<button class="nx-pb-1wyh4k6gu62 nx-bt-core--button nx-bp-core--button--with-icon" type="button">B<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true" class="nx-bp-core--button--icon"><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"></path><circle cx="12" cy="10" r="3"></circle></svg></button>',
      '<a class="nx-pb-1wm04p168g0 nx-bt-core--button" href="/c">C</a>',
    ]);
  });
});
