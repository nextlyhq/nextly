// @vitest-environment jsdom

/**
 * A spacing-box side's own tooltip, shown where a value reaches the side
 * from elsewhere: it leads with what the setting does, as the field's does,
 * then says where the value comes from, then the CSS it writes.
 *
 * @module spacing-side-tooltip.test
 */
import { STYLE_CATALOG } from "@nextlyhq/blocks-engine";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { styleControlsFor } from "../../styles/style-controls";
import { CssHint } from "../css-hint";

import { InheritedSource } from "./inherited-value";
import { SpacingSide } from "./spacing-side";

afterEach(cleanup);

beforeAll(() => {
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

/** Padding's top side, as the catalog makes it. */
function paddingTop() {
  const property = STYLE_CATALOG.find(each => each.property === "padding");
  if (property === undefined) throw new Error("no padding in the catalog");
  const control = styleControlsFor(property).controls[0];
  if (control === undefined) throw new Error("padding has no control");
  return control;
}

/** The side inside its field's hint, reached by `source` when one is given. */
function mount(source: string | undefined, inherited: string | undefined) {
  render(
    <CssHint summary="Space inside the block's edges." writes="padding-top">
      <div>
        <InheritedSource.Provider value={source}>
          <span id="side-label">Padding top</span>
          <SpacingSide
            id="side"
            labelledBy="side-label"
            name="Padding top"
            control={paddingTop()}
            stored={undefined}
            inherited={inherited}
            tokens={undefined}
            describedBy={undefined}
            refusal={null}
            onCommit={() => "applied"}
            onCommitSides={() => "applied"}
          />
        </InheritedSource.Provider>
      </div>
    </CssHint>
  );
  return screen.getByRole("button", { name: /^Padding top/ });
}

/** The tooltip's lines, in order. */
async function linesOn(element: Element): Promise<string[]> {
  fireEvent.pointerMove(element);
  const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
  return [...tip.querySelectorAll(".nx-css-hint > *")].map(
    line => line.textContent ?? ""
  );
}

describe("a spacing side's tooltip", () => {
  it("leads with what the setting does, then where the value comes from, then the CSS", async () => {
    const side = mount("Comes from Site default: Section spacing", "24px");
    expect(await linesOn(side)).toEqual([
      "Space inside the block's edges.",
      "Comes from Site default: Section spacing",
      "padding-top",
    ]);
  });

  it("leaves the field's tooltip to say it where nothing reaches the side", async () => {
    const side = mount(undefined, undefined);
    // The field's own tooltip opens, from the field around the side.
    expect(await linesOn(side.parentElement as Element)).toEqual([
      "Space inside the block's edges.",
      "padding-top",
    ]);
  });
});
