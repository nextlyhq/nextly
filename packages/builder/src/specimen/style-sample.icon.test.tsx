// @vitest-environment jsdom

/**
 * A button style's sample draws the style's icon, as a page draws it on a
 * button wearing the style: the icon the editor holds, else the stored one.
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  registerBlocks,
  type NamedClass,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import { createStandaloneContext } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { resolveLucideIcon } from "@nextlyhq/blocks-react/icons/lucide";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import * as React from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { BLANK_PAGE_ATTRIBUTE } from "../canvas/canvas-frame-sheet";

import {
  sampleNodeId,
  type SampleEdit,
  type SampleRender,
} from "./sample-document";
import { StyleSample } from "./style-sample";

beforeAll(() => {
  registerBlocks(coreBlocks, { source: "style-sample-icon-test" });
});
afterAll(clearBlocks);
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

const SITE = { viewport: [], container: [] };
const styles = { base: { [BASE_BREAKPOINT]: { opacity: 0.9 } } } as NodeStyles;

/** The stored style, as the site's library holds it. */
function storedStyle(extra: Partial<NamedClass> = {}): NamedClass {
  return {
    id: "look-arrow",
    slug: "button-arrow",
    label: "Primary with arrow",
    orderIndex: 1,
    blockType: "core/button",
    styles,
    ...extra,
  };
}

/** The canvas's render inputs, with an icon set as the canvas has one. */
function inputsFor(stored: NamedClass): SampleRender {
  return {
    siteStyles: { breakpoints: SITE, classes: [stored] },
    render: {
      context: createStandaloneContext({ resolveIcon: resolveLucideIcon }),
      styleContext: {
        breakpoints: SITE,
        namedClasses: [stored],
        previewStates: true,
      },
    },
  };
}

/** The sample's Normal block, once the frame has loaded and it has drawn. */
async function normalBlock(
  edit: SampleEdit,
  stored: NamedClass
): Promise<Element> {
  const { container } = render(
    <StyleSample
      name="Primary with arrow"
      edit={edit}
      state="base"
      breakpoint={BASE_BREAKPOINT}
      device="Desktop"
      inputs={inputsFor(stored)}
    />
  );
  const frame = container.querySelector<HTMLIFrameElement>(
    "iframe.nx-style-sample__frame"
  );
  const doc = frame?.contentDocument;
  if (frame === null || doc === null || doc === undefined) {
    throw new Error("no sample frame");
  }
  act(() => {
    doc.documentElement.setAttribute(BLANK_PAGE_ATTRIBUTE, "");
    frame.dispatchEvent(new Event("load"));
  });
  let block: Element | null = null;
  await waitFor(() => {
    block = doc.querySelector(`[data-nx-node="${sampleNodeId("base")}"]`);
    expect(block).not.toBeNull();
  });
  return block as unknown as Element;
}

const edit = (extra: Partial<SampleEdit> = {}): SampleEdit => ({
  id: "look-arrow",
  blockType: "core/button",
  own: false,
  styles,
  ...extra,
});

/** What the block holds, in order: "icon" for the SVG, else the text. */
function order(block: Element): string[] {
  return [...block.childNodes].map(child =>
    child.nodeName.toLowerCase() === "svg" ? "icon" : (child.textContent ?? "")
  );
}

describe("a button style's sample", () => {
  it("draws the icon the editor holds, at its place", async () => {
    const block = await normalBlock(
      edit({ icon: "lucide:arrow-right", iconPlace: "before" }),
      storedStyle()
    );
    await waitFor(() => expect(order(block)).toEqual(["icon", "Get started"]));
  });

  it("draws the stored icon while the editor holds none of its own", async () => {
    const block = await normalBlock(
      edit(),
      storedStyle({ icon: "lucide:arrow-right" })
    );
    await waitFor(() => expect(order(block)).toEqual(["Get started", "icon"]));
  });

  it("draws no icon for a style without one", async () => {
    const block = await normalBlock(edit(), storedStyle());
    expect(order(block)).toEqual(["Get started"]);
  });
});
