// @vitest-environment jsdom

/**
 * While an author edits a Button's Disabled state, the canvas shows the
 * selected Button in its Disabled look: the button the canvas draws, which
 * an author can't disable just to look at it, is marked
 * with the state's preview class, the canvas's sheet carries the forceable
 * form of the Disabled rule, and that rule reaches the marked Button and no
 * other. The page around it isn't marked: a box around a disabled button
 * isn't disabled.
 *
 * @module canvas-disabled-state.test
 */
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import * as React from "react";

import {
  clearBlocks,
  PAGE_ROOT_CLASS,
  previewStateClass,
  registerBlocks,
  type StyleState,
} from "@nextlyhq/blocks-engine";
import { NODE_ID_ATTRIBUTE } from "@nextlyhq/blocks-react";
import { createElement } from "react";

import { Canvas } from "./canvas";

beforeAll(() => {
  clearBlocks();
  // A button that may be disabled, drawn at once, as the canvas draws one.
  registerBlocks(
    [
      {
        name: "acme/push",
        version: 1,
        description: "A button.",
        example: { props: {} },
        mayBeDisabled: true,
        render: ({ className }: { className: string }) =>
          createElement("button", { className, type: "button" }, "Send"),
      },
    ] as never,
    { source: "canvas-disabled-test" }
  );
});
afterAll(clearBlocks);
afterEach(cleanup);

/** A gray Disabled look, set on each Button. */
const GRAY = { disabled: { base: { backgroundColor: "#777777" } } };

function renderCanvas(forcedState?: StyleState) {
  return render(
    <Canvas
      document={
        {
          formatVersion: 1,
          kind: "page",
          nodes: ["a", "b"].map(id => ({
            id,
            type: "acme/push",
            version: 1,
            props: { label: "Send" },
            styles: GRAY,
          })),
        } as never
      }
      siteStyles={{ css: "", classes: {} } as never}
      // Compiled with each state's preview class, as the editor's host does.
      render={{
        styleContext: {
          breakpoints: { viewport: [], container: [] },
          previewStates: true,
        },
      }}
      selectedId="a"
      {...(forcedState === undefined ? {} : { forcedState })}
    />
  );
}

const elementFor = (id: string): Element | null =>
  document.querySelector(`[${NODE_ID_ATTRIBUTE}="${id}"]`);

/** A Button renders asynchronously: wait until both are drawn. */
async function drawn(): Promise<void> {
  await waitFor(() => {
    expect(elementFor("a")).not.toBeNull();
    expect(elementFor("b")).not.toBeNull();
  });
}

/** Whether a rule of the canvas's sheets that sets the gray reaches `element`. */
function wearsGray(element: Element | null): boolean {
  if (element === null) return false;
  const css = [...document.querySelectorAll("style")]
    .map(sheet => sheet.textContent ?? "")
    .join("\n");
  const selectors = [...css.matchAll(/([^{}]+)\{[^}]*#777777[^}]*\}/g)].map(
    match => (match[1] ?? "").trim()
  );
  return selectors.some(selector => element.matches(selector));
}

describe("editing the Disabled state on the canvas", () => {
  it("shows the selected Button in its Disabled look, and only it", async () => {
    const view = renderCanvas("disabled");
    await drawn();
    await waitFor(() =>
      expect(elementFor("a")?.className).toContain(
        previewStateClass("disabled")
      )
    );
    expect(wearsGray(elementFor("a"))).toBe(true);
    // The other Button, unselected, keeps its normal look.
    expect(wearsGray(elementFor("b"))).toBe(false);
    // Disabled doesn't reach the page around the Button.
    const pageRoot = view.container.querySelector(`.${PAGE_ROOT_CLASS}`);
    expect((pageRoot as Element).className).not.toContain(
      previewStateClass("disabled")
    );
  });

  it("shows the normal look while another state is edited", async () => {
    renderCanvas("hover");
    await drawn();
    await waitFor(() =>
      expect(elementFor("a")?.className).toContain(previewStateClass("hover"))
    );
    expect(wearsGray(elementFor("a"))).toBe(false);
  });
});
