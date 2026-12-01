// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CANVAS_ROOT_CLASS, type PreferenceStore } from "../shell-state";
import { Canvas } from "../canvas/canvas";
import { BuilderShell } from "../shell/builder-shell";

import { useCanvasInputs } from "./canvas-inputs";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function memoryStore(): PreferenceStore {
  let value: string | null = null;
  return {
    read: () => value,
    write: next => {
      value = next;
    },
  };
}

const PAGE = {
  formatVersion: 1,
  kind: "page",
  nodes: [{ id: "a", type: "acme/leaf", version: 1, props: {} }],
} as never;

/** What a view drawing the site's look reads, said as text. */
function Reader(): React.JSX.Element {
  const inputs = useCanvasInputs();
  const root = inputs?.canvasRoot;
  return (
    <p data-testid="read">
      {inputs === undefined
        ? "nothing"
        : [
            `nodes ${String(inputs.document.nodes.length)}`,
            `css ${inputs.siteStyles === false ? "none" : inputs.siteStyles.css}`,
            `prefix ${inputs.render?.context?.locale ?? "none"}`,
            `root ${root?.classList.contains(CANVAS_ROOT_CLASS) === true ? "canvas" : "other"}`,
          ].join(" · ")}
    </p>
  );
}

function shellWith(css: string, canvas = true): React.JSX.Element {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
  );
  return (
    <BuilderShell store={memoryStore()} inspector={<Reader />}>
      {canvas ? (
        <Canvas
          document={PAGE}
          siteStyles={{ css, classes: [] } as never}
          render={{ context: { locale: "en" } } as never}
        />
      ) : null}
    </BuilderShell>
  );
}

describe("what the canvas draws the page with", () => {
  it("reaches a view elsewhere in the editor: the page, the site's sheet, the render inputs and the canvas root", () => {
    render(shellWith(".a{}"));
    expect(screen.getByTestId("read").textContent).toBe(
      "nodes 1 · css .a{} · prefix en · root canvas"
    );
  });

  it("follows the canvas: a changed site sheet reaches the view as the canvas redraws", () => {
    const { rerender } = render(shellWith(".a{}"));
    rerender(shellWith(".b{}"));
    expect(screen.getByTestId("read").textContent).toContain("css .b{}");
  });

  it("is taken back when the canvas goes", () => {
    const { rerender } = render(shellWith(".a{}"));
    rerender(shellWith(".a{}", false));
    expect(screen.getByTestId("read").textContent).toBe("nothing");
  });

  it("is nothing outside an editor", () => {
    render(<Reader />);
    expect(screen.getByTestId("read").textContent).toBe("nothing");
  });
});
