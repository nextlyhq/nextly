// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CANVAS_ROOT_CLASS, type PreferenceStore } from "../shell-state";
import { Canvas } from "../canvas/canvas";
import { BuilderShell } from "../shell/builder-shell";

import {
  CanvasInputsHost,
  useCanvasInputs,
  usePublishCanvasInputs,
} from "./canvas-inputs";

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

/** One site sheet, kept, as a host's memoised one is. */
const SHEET = { breakpoints: [] } as never;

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
            `prefix ${inputs.siteStyles === false ? "none" : (inputs.siteStyles.tokenPrefix ?? "none")}`,
            `locale ${inputs.render?.context?.locale ?? "none"}`,
            `root ${root?.classList.contains(CANVAS_ROOT_CLASS) === true ? "canvas" : "other"}`,
          ].join(" · ")}
    </p>
  );
}

function shellWith(prefix: string, canvas = true): React.JSX.Element {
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
          siteStyles={{ tokenPrefix: prefix, breakpoints: [] } as never}
          render={{ context: { locale: "en" } } as never}
        />
      ) : null}
    </BuilderShell>
  );
}

describe("what the canvas draws the page with", () => {
  it("reaches a view elsewhere in the editor: the page, the site's sheet, the render inputs and the canvas root", () => {
    render(shellWith("acme"));
    expect(screen.getByTestId("read").textContent).toBe(
      "nodes 1 · prefix acme · locale en · root canvas"
    );
  });

  it("follows the canvas: a changed site sheet reaches the view as the canvas redraws", () => {
    const { rerender } = render(shellWith("acme"));
    rerender(shellWith("other"));
    expect(screen.getByTestId("read").textContent).toContain("prefix other");
  });

  it("is taken back when the canvas goes", () => {
    const { rerender } = render(shellWith("acme"));
    rerender(shellWith("acme", false));
    expect(screen.getByTestId("read").textContent).toBe("nothing");
  });

  it("is nothing outside an editor", () => {
    render(<Reader />);
    expect(screen.getByTestId("read").textContent).toBe("nothing");
  });

  it("draws the canvas once per change: handing its inputs over doesn't draw it again", () => {
    let draws = 0;
    function Publisher(): React.JSX.Element {
      draws += 1;
      const root = React.useRef<HTMLDivElement>(null);
      usePublishCanvasInputs(root, PAGE, SHEET, undefined);
      return <div ref={root} className={CANVAS_ROOT_CLASS} />;
    }
    render(
      <CanvasInputsHost>
        <Publisher />
        <Reader />
      </CanvasInputsHost>
    );
    expect(screen.getByTestId("read").textContent).toContain("root canvas");
    expect(draws).toBe(1);
  });
});
