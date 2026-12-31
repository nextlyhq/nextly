/**
 * The admin's error boundary recovers only when asked: a parent drawing again
 * never mounts a child that threw afresh, which would lose everything it held
 * and read to the person using it as the screen starting over.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ErrorBoundary } from "./index";

/**
 * A child that throws until `mend` is called, and counts its renders. React
 * renders a throwing child more than once before an error boundary takes over,
 * so a child that threw only once would never reach the boundary.
 */
function failing(): {
  Child: () => React.JSX.Element;
  renders: () => number;
  mend: () => void;
} {
  let count = 0;
  let broken = true;
  return {
    Child: () => {
      count += 1;
      if (broken) throw new Error("first render failed");
      return <p>drawn again</p>;
    },
    renders: () => count,
    mend: () => {
      broken = false;
    },
  };
}

/**
 * A parent that draws again on a press and makes its child's element anew
 * each time, as a slot drawing a plugin's component does: new `children` on
 * every render.
 */
function Parent({
  Child,
}: {
  Child: () => React.JSX.Element;
}): React.JSX.Element {
  const [, setTick] = useState(0);
  return (
    <>
      <button type="button" onClick={() => setTick(tick => tick + 1)}>
        draw again
      </button>
      <ErrorBoundary fallback={<p>it failed</p>}>
        <Child />
      </ErrorBoundary>
    </>
  );
}

beforeEach(() => {
  // React reports a caught render error on the console.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ErrorBoundary", () => {
  it("stays in its error state when its parent draws again", () => {
    const { Child, renders } = failing();
    render(<Parent Child={Child} />);
    expect(screen.getByText("it failed")).toBeInTheDocument();
    const before = renders();

    fireEvent.click(screen.getByText("draw again"));
    fireEvent.click(screen.getByText("draw again"));

    expect(screen.getByText("it failed")).toBeInTheDocument();
    expect(screen.queryByText("drawn again")).toBeNull();
    // The child that threw was never drawn afresh.
    expect(renders()).toBe(before);
  });

  it("draws the children again from the default fallback's Try again", () => {
    const { Child, mend } = failing();
    render(
      <ErrorBoundary>
        <Child />
      </ErrorBoundary>
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
    mend();

    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));

    expect(screen.getByText("drawn again")).toBeInTheDocument();
  });

  it("hands a fallback drawn as a function the error and reset", () => {
    const { Child, mend } = failing();
    const onReset = vi.fn();
    render(
      <ErrorBoundary
        onReset={onReset}
        fallback={({ error, reset }) => (
          <button type="button" onClick={reset}>
            {error.message}
          </button>
        )}
      >
        <Child />
      </ErrorBoundary>
    );
    mend();

    fireEvent.click(screen.getByText("first render failed"));

    expect(onReset).toHaveBeenCalledTimes(1);
    expect(screen.getByText("drawn again")).toBeInTheDocument();
  });

  it("clears the error when a reset key changes, and only then", () => {
    const { Child, mend } = failing();
    // The same element each time, so only the key differs between renders.
    const child = <Child />;
    const at = (address: string) => (
      <ErrorBoundary fallback={<p>it failed</p>} resetKeys={[address]}>
        {child}
      </ErrorBoundary>
    );
    const { rerender } = render(at("/admin/a"));
    expect(screen.getByText("it failed")).toBeInTheDocument();
    mend();

    rerender(at("/admin/a"));
    expect(screen.getByText("it failed")).toBeInTheDocument();

    rerender(at("/admin/b"));
    expect(screen.getByText("drawn again")).toBeInTheDocument();
  });
});
