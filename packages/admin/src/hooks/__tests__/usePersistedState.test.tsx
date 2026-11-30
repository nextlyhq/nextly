/**
 * A persisted preference's first render.
 *
 * By default the first render holds the default and the kept value arrives
 * in an effect, so markup drawn before the page is interactive agrees with
 * the server's. A caller that is never drawn on the server can ask for the
 * kept value in its first render instead, so it never draws the default
 * first and then swaps (a flash a person sees).
 */
import { render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { usePersistedState } from "../usePersistedState";

const KEY = "nextly:admin:test:first-read";
const isShape = (value: string): value is "grid" | "list" =>
  value === "grid" || value === "list";

/** Every value the hook rendered, in order. */
function renders(options?: { readOnFirstRender?: boolean }): string[] {
  const seen: string[] = [];
  function Probe() {
    const [value] = usePersistedState(KEY, "grid", isShape, options);
    seen.push(value);
    return null;
  }
  render(<Probe />);
  return seen;
}

afterEach(() => window.localStorage.clear());

describe("usePersistedState's first render", () => {
  it("holds the default, then the kept value, when no first read is asked for", () => {
    window.localStorage.setItem(KEY, "list");
    const seen = renders();

    expect(seen[0]).toBe("grid");
    expect(seen.at(-1)).toBe("list");
  });

  it("holds the kept value from the first render when asked to read it then", () => {
    window.localStorage.setItem(KEY, "list");
    const seen = renders({ readOnFirstRender: true });

    expect(seen).not.toContain("grid");
    expect(seen.at(-1)).toBe("list");
  });

  it("holds the default from the first render when nothing valid is kept", () => {
    window.localStorage.setItem(KEY, "table");
    expect(new Set(renders({ readOnFirstRender: true }))).toEqual(
      new Set(["grid"])
    );
  });
});
