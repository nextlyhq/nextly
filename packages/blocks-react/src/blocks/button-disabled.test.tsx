// @vitest-environment jsdom
/**
 * A Button that can't be pressed: offered only while it has no link, drawn
 * as a real disabled `<button>`, and the only time it wears its style's
 * Disabled values. A link Button never does, whatever it stores.
 *
 * The page is rendered whole, with its compiled stylesheet, and each
 * Disabled rule's selector is asked of the drawn elements, so what is
 * asserted is which element the published rule reaches.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type AnyBlockDefinition,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { createStandaloneContext } from "../context";
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";

import { button } from "./button";
import { coreBlocks } from "./index";

const blocks = createBlockResolver(coreBlocks as AnyBlockDefinition[]);

/** A gray Disabled look, as a style a Button wears. */
const GRAY = { disabled: { base: { backgroundColor: "#777777" } } };

function buttonNode(id: string, props: Record<string, unknown>): BlockNode {
  return {
    id,
    type: "core/button",
    version: 1,
    props: { label: "Send", ...props },
    styles: GRAY,
  } as BlockNode;
}

/** The page drawn into a document, its stylesheet compiled in this render. */
async function drawn(
  nodes: BlockNode[],
  context = createStandaloneContext({})
): Promise<HTMLElement> {
  const document_: BlockDocument = {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes,
  };
  const stream = await renderToReadableStream(
    <PageRenderer
      document={document_}
      blocks={blocks}
      context={context}
      styleContext={{ breakpoints: { viewport: [], container: [] } }}
    />
  );
  const html = await new Response(stream).text();
  const host = document.createElement("div");
  host.innerHTML = settled(html.replace(/<script>[\s\S]*?<\/script>/g, ""));
  return host;
}

/**
 * Streamed markup with each part a block waited for put back where it goes:
 * React streams an async block (a Button is one) after the page, in a hidden
 * part a placeholder names, so it would otherwise sit outside the page root
 * its rules are written under.
 */
function settled(html: string): string {
  const parts = new Map<string, string>();
  const page = html.replace(
    /<div hidden id="S:(\d+)">([\s\S]*?)<\/div>(?=<div hidden id="S:|$)/g,
    (_whole, id: string, part: string) => {
      parts.set(id, part);
      return "";
    }
  );
  return page.replace(
    /<!--\$\?--><template id="B:(\d+)"><\/template><!--\/\$-->/g,
    (_whole, id: string) => parts.get(id) ?? ""
  );
}

/** The selectors of the sheet's rules that set the gray, page root dropped. */
function grayRuleSelectors(page: HTMLElement): string[] {
  const css = [...page.querySelectorAll("style")]
    .map(sheet => sheet.textContent ?? "")
    .join("\n");
  return [...css.matchAll(/([^{}]+)\{[^}]*#777777[^}]*\}/g)].map(match =>
    (match[1] ?? "").trim()
  );
}

/** Whether a gray rule of the page reaches `element`. */
function wearsGray(page: HTMLElement, element: Element): boolean {
  return grayRuleSelectors(page).some(selector => element.matches(selector));
}

describe("a disabled Button", () => {
  it("is a real disabled button and wears its Disabled values", async () => {
    const page = await drawn([buttonNode("b1", { disabled: true })]);
    const drawnButton = page.querySelector("button");
    expect(drawnButton?.hasAttribute("disabled")).toBe(true);
    // The rule exists, so the check below can't pass by finding none.
    expect(grayRuleSelectors(page)).toHaveLength(1);
    expect(wearsGray(page, drawnButton as Element)).toBe(true);
  });

  it("never draws the gray on a Button that can be pressed", async () => {
    const page = await drawn([buttonNode("b1", {})]);
    const drawnButton = page.querySelector("button");
    expect(drawnButton?.hasAttribute("disabled")).toBe(false);
    expect(grayRuleSelectors(page)).toHaveLength(1);
    expect(wearsGray(page, drawnButton as Element)).toBe(false);
  });

  it("stays a link, never disabled or gray, once it has a link", async () => {
    // A stored `disabled` left behind when a link was added later.
    const page = await drawn([
      buttonNode("b1", { disabled: true, href: "/pricing" }),
    ]);
    const link = page.querySelector("a");
    expect(link).not.toBeNull();
    expect(page.querySelector("button")).toBeNull();
    expect(link?.hasAttribute("disabled")).toBe(false);
    expect(link?.hasAttribute("aria-disabled")).toBe(false);
    expect(grayRuleSelectors(page)).toHaveLength(1);
    expect(wearsGray(page, link as Element)).toBe(false);
  });
});

describe("a disabled Button on the editor's canvas", () => {
  it("is marked aria-disabled, not disabled, so a click still selects it, and wears its Disabled values", async () => {
    // A disabled control gets no clicks, and the canvas selects by click.
    const page = await drawn(
      [buttonNode("b1", { disabled: true })],
      createStandaloneContext({ diagnostics: true, canvas: true })
    );
    const drawnButton = page.querySelector("button");
    expect(drawnButton?.hasAttribute("disabled")).toBe(false);
    expect(drawnButton?.getAttribute("aria-disabled")).toBe("true");
    expect(wearsGray(page, drawnButton as Element)).toBe(true);
  });
});

describe("a disabled Button in a working-draft preview", () => {
  it("is really disabled, as on the published page", async () => {
    // An author is looking, but nothing selects by click here: the button
    // must not be focused or pressed.
    const page = await drawn(
      [buttonNode("b1", { disabled: true })],
      createStandaloneContext({ diagnostics: true })
    );
    const drawnButton = page.querySelector("button");
    expect(drawnButton?.hasAttribute("disabled")).toBe(true);
    expect(drawnButton?.hasAttribute("aria-disabled")).toBe(false);
    expect(wearsGray(page, drawnButton as Element)).toBe(true);
  });
});

describe("a disabled Button given a link later", () => {
  it("isn't disabled while its linked entry can't be found", async () => {
    // The switch is hidden once a link is stored, so a link that fails to
    // resolve must not leave a disabled button nobody can switch back on.
    const page = await drawn([
      buttonNode("b1", {
        disabled: true,
        entryCollection: "pages",
        entryId: "gone",
      }),
    ]);
    const drawnButton = page.querySelector("button");
    expect(drawnButton).not.toBeNull();
    expect(drawnButton?.hasAttribute("disabled")).toBe(false);
    expect(drawnButton?.hasAttribute("aria-disabled")).toBe(false);
    expect(wearsGray(page, drawnButton as Element)).toBe(false);
  });
});

describe("a disabled Button whose stored address draws no link", () => {
  it.each([
    ["spaces", "   "],
    ["a refused scheme", "javascript:alert(1)"],
  ])(
    "is really disabled with %s, since it is drawn as a button",
    async (_case, href) => {
      const page = await drawn([buttonNode("b1", { disabled: true, href })]);
      expect(page.querySelector("a")).toBeNull();
      const drawnButton = page.querySelector("button");
      expect(drawnButton?.hasAttribute("disabled")).toBe(true);
      expect(wearsGray(page, drawnButton as Element)).toBe(true);
    }
  );
});

describe("the Button's Disabled setting", () => {
  it("declares that a Button may be disabled", () => {
    expect(button.mayBeDisabled).toBe(true);
  });

  it("is a switch, off by default, offered only without a link", () => {
    expect(button.props?.disabled).toEqual(
      expect.objectContaining({
        label: "Disabled",
        type: "checkbox",
        hint: "Visitors can't press it.",
        // The same rule its button type follows.
        onlyWithout: button.props?.type?.onlyWithout,
      })
    );
    expect(button.defaultProps?.disabled ?? false).toBe(false);
  });
});
