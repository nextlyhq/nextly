// @vitest-environment jsdom

/**
 * The messages that said what the code knew rather than what an author can
 * do, each as the place that says it now words it.
 */
import { cleanup, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { compositionRefusalReason } from "../canvas/composition-refusal";
import { spacingStart } from "../canvas/spacing-drag";
import { UnsupportedField } from "../inspector/style-inspector/style-control-value";

afterEach(() => cleanup());

describe("the rewritten messages", () => {
  it("says a dragged side uses a variable, and where to change it", () => {
    expect(spacingStart({ $token: "space-4" }, 16)).toEqual({
      ok: false,
      reason: "This side uses a variable. Change it in the Style tab.",
    });
  });

  it("says two blocks share an anchor name, and where to change one", () => {
    expect(compositionRefusalReason({ problem: "duplicate-dom-id" })).toBe(
      "Two blocks have the same anchor name. Change one in Advanced."
    );
    expect(compositionRefusalReason({ problem: "dom-id-collision" })).toBe(
      "An anchor name here clashes with another. Change it in Advanced and try again."
    );
  });

  it("says which component to take out of the selection", () => {
    expect(compositionRefusalReason({ problem: "self-reference" })).toBe(
      "This selection already uses the component being made. Remove that component from your selection first."
    );
  });

  it("says a value it draws no field for can't be edited here, but can be cleared", () => {
    render(
      <UnsupportedField
        labelId="future-label"
        label="Glow"
        summary={undefined}
        actionName="Glow"
        leafKind={"gradient" as never}
        stored="x"
        onClear={vi.fn()}
      />
    );
    expect(
      screen.getByText("This setting can't be edited here. You can clear it.")
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/build|gradient values/);
  });
});
