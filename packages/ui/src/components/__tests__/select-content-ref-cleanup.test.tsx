// @vitest-environment jsdom
/**
 * The content's composed ref keeps the caller's detach work.
 *
 * A React 19 callback ref may return its own detach work, which React runs
 * when the node leaves: observers disconnect, listeners come off. The
 * content composes the caller's ref with its own tracking, and a wrapper
 * that forwards `null` instead of running that work leaks every resource
 * the caller released there. A ref that returns nothing keeps the older
 * contract and is called with null.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Select, SelectContent, SelectItem, SelectTrigger } from "../select";

afterEach(cleanup);

/** The drawing the picker's list observes that jsdom does not draw. */
function stubDrawing(): void {
  Element.prototype.scrollIntoView ??= () => {};
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

describe("the content's composed ref", () => {
  it("runs the detach work a React 19 callback ref returns", () => {
    stubDrawing();
    const detach = vi.fn();
    const seen: (HTMLDivElement | null)[] = [];
    const { unmount } = render(
      <Select open>
        <SelectTrigger aria-label="Status" />
        <SelectContent
          ref={node => {
            seen.push(node);
            return detach;
          }}
        >
          <SelectItem value="open">Open</SelectItem>
        </SelectContent>
      </Select>
    );
    expect(seen[0]).toBeInstanceOf(HTMLDivElement);
    unmount();
    // The returned cleanup is the detach work: it runs, and the caller's ref
    // is never handed a null it did not ask for. Each commit re-attaches, so
    // the count follows the renders; the contract does not.
    expect(detach).toHaveBeenCalled();
    expect(seen).not.toContain(null);
  });

  it("still calls a plain callback ref with null on detach", () => {
    stubDrawing();
    const seen: (HTMLDivElement | null)[] = [];
    const { unmount } = render(
      <Select open>
        <SelectTrigger aria-label="Status" />
        <SelectContent
          ref={node => {
            seen.push(node);
          }}
        >
          <SelectItem value="open">Open</SelectItem>
        </SelectContent>
      </Select>
    );
    unmount();
    expect(seen[0]).toBeInstanceOf(HTMLDivElement);
    expect(seen.at(-1)).toBeNull();
  });
});
