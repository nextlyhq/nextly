/**
 * The frame reads what chrome is hidden; it re-renders only when that changes.
 * A surface that asks to hide nothing (a loading outline whose screen keeps its
 * panel) makes no request, and a request that comes and goes without changing
 * what is hidden leaves the frame's set as it was.
 */
import { act, render } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import {
  ChromeSuppressionProvider,
  useSuppressAdminChrome,
  useSuppressedChrome,
} from "../ChromeSuppression";

const seen: Array<Set<string>> = [];
function Frame() {
  seen.push(useSuppressedChrome());
  return null;
}

function Asks({ layers }: { layers: readonly ("subSidebar" | "header")[] }) {
  useSuppressAdminChrome({ layers, canExit: true });
  return null;
}

let show: (surfaces: Array<readonly ("subSidebar" | "header")[]>) => void;
function Surfaces() {
  const [surfaces, setSurfaces] = useState<
    Array<readonly ("subSidebar" | "header")[]>
  >([]);
  show = setSurfaces;
  return (
    <>
      {surfaces.map((layers, i) => (
        <Asks key={i} layers={layers} />
      ))}
    </>
  );
}

function renderFrame() {
  seen.length = 0;
  render(
    <ChromeSuppressionProvider>
      <Frame />
      <Surfaces />
    </ChromeSuppressionProvider>
  );
  return seen.length;
}

describe("the frame's view of hidden chrome", () => {
  it("does not re-render for a surface that asks to hide nothing", () => {
    const before = renderFrame();
    act(() => show([[]]));
    act(() => show([[], []]));
    act(() => show([]));
    expect(seen.length).toBe(before);
  });

  it("keeps its set while the same layers stay hidden, and changes it when they change", () => {
    renderFrame();
    act(() => show([["subSidebar"]]));
    const hiding = seen.at(-1)!;
    expect([...hiding]).toEqual(["subSidebar"]);
    const rendersHiding = seen.length;

    // A second surface asking for the same layer changes nothing the frame shows.
    act(() => show([["subSidebar"], ["subSidebar"]]));
    expect(seen.length).toBe(rendersHiding);
    expect(seen.at(-1)).toBe(hiding);

    act(() => show([["subSidebar"], ["header"]]));
    expect([...seen.at(-1)!].sort()).toEqual(["header", "subSidebar"]);
  });
});
