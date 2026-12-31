import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PluginComponentBoundary } from "./index";

const Boom = (): never => {
  throw new Error("plugin blew up");
};

describe("PluginComponentBoundary", () => {
  afterEach(() => vi.restoreAllMocks());

  it("renders children when they do not throw", () => {
    render(
      <PluginComponentBoundary componentPath="@p/x#Ok">
        <div>healthy</div>
      </PluginComponentBoundary>
    );
    expect(screen.getByText("healthy")).toBeInTheDocument();
  });

  it("renders a contained, identifiable fallback when a child throws", () => {
    // React logs caught render errors to console.error — silence for a clean run.
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <PluginComponentBoundary componentPath="@p/x#Boom">
        <Boom />
      </PluginComponentBoundary>
    );
    expect(screen.getByText(/failed to load/i)).toBeInTheDocument();
    expect(screen.getByText("@p/x#Boom")).toBeInTheDocument();
  });

  it("renders a custom fallback when provided", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <PluginComponentBoundary
        componentPath="@p/x#Boom"
        fallback={<div>custom fallback</div>}
      >
        <Boom />
      </PluginComponentBoundary>
    );
    expect(screen.getByText("custom fallback")).toBeInTheDocument();
  });

  it("keeps its failure until Try again, which draws the component afresh", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let broken = true;
    let renders = 0;
    const Flaky = (): React.JSX.Element => {
      renders += 1;
      if (broken) throw new Error("plugin blew up");
      return <div>healthy again</div>;
    };
    const slot = () => (
      <PluginComponentBoundary componentPath="@p/x#Flaky">
        <Flaky />
      </PluginComponentBoundary>
    );
    const { rerender } = render(slot());
    const before = renders;
    broken = false;

    // The slot drawn again, with a new element for the component.
    rerender(slot());
    expect(screen.getByText(/failed to load/i)).toBeInTheDocument();
    expect(renders).toBe(before);

    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    expect(screen.getByText("healthy again")).toBeInTheDocument();
  });

  it("clears its failure when the admin moves to another address", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    window.history.replaceState(null, "", "/admin/collections/pages/1/builder");
    let broken = true;
    const Flaky = (): React.JSX.Element => {
      if (broken) throw new Error("plugin blew up");
      return <div>the next entry's view</div>;
    };
    render(
      <PluginComponentBoundary componentPath="@p/x#Flaky">
        <Flaky />
      </PluginComponentBoundary>
    );
    expect(screen.getByText(/failed to load/i)).toBeInTheDocument();
    broken = false;

    act(() => {
      window.history.pushState(null, "", "/admin/collections/pages/2/builder");
      window.dispatchEvent(new CustomEvent("locationchange"));
    });

    expect(screen.getByText("the next entry's view")).toBeInTheDocument();
    window.history.replaceState(null, "", "/");
  });

  it("clears its failure when only the address's query moves (another field of the same entry)", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    window.history.replaceState(
      null,
      "",
      "/admin/collections/pages/1/builder?field=content"
    );
    let broken = true;
    const Flaky = (): React.JSX.Element => {
      if (broken) throw new Error("plugin blew up");
      return <div>the other field's view</div>;
    };
    render(
      <PluginComponentBoundary componentPath="@p/x#Flaky">
        <Flaky />
      </PluginComponentBoundary>
    );
    expect(screen.getByText(/failed to load/i)).toBeInTheDocument();
    broken = false;

    act(() => {
      window.history.pushState(
        null,
        "",
        "/admin/collections/pages/1/builder?field=sidebar"
      );
      window.dispatchEvent(new CustomEvent("locationchange"));
    });

    expect(screen.getByText("the other field's view")).toBeInTheDocument();
    window.history.replaceState(null, "", "/");
  });
});
