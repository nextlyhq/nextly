/**
 * A screen's query boundary keeps its error while the screen stays, and
 * clears it when the admin moves to another address: a screen with a
 * parameter (one entry, then another) is the same component, so nothing
 * else would draw the new address.
 */
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { QueryErrorBoundary } from "./index";

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("QueryErrorBoundary", () => {
  it("clears its error when the admin moves to another address", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    window.history.replaceState(null, "", "/admin/collections/posts/1");
    let broken = true;
    const Screen = (): React.JSX.Element => {
      if (broken) throw new Error("the entry could not be read");
      return <p>the entry</p>;
    };
    render(
      <QueryErrorBoundary fallback={<p>it failed</p>}>
        <Screen />
      </QueryErrorBoundary>
    );
    expect(screen.getByText("it failed")).toBeInTheDocument();
    broken = false;

    act(() => {
      window.history.pushState(null, "", "/admin/collections/posts/2");
      window.dispatchEvent(new CustomEvent("locationchange"));
    });

    expect(screen.getByText("the entry")).toBeInTheDocument();
  });
});
