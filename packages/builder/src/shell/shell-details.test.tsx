// @vitest-environment jsdom
/**
 * The shell with a second view of the document drawn in place of the canvas:
 * the top bar stays, less the canvas's tools; the left bar, both side panels,
 * the canvas and the bottom bar step aside, kept mounted, and the canvas's
 * keys are off. Nothing on either side is drawn afresh by a switch.
 *
 * @module shell-details.test
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BuilderShell } from "./builder-shell";
import { MIN_SHELL_WIDTH, type PreferenceStore } from "../shell-state";

afterEach(() => {
  cleanup();
  store = memoryStore();
});

/** An observer reporting a container wide enough for the whole shell. */
class WideObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) {
    this.callback(
      [
        {
          target,
          borderBoxSize: [
            { inlineSize: MIN_SHELL_WIDTH + 160, blockSize: 900 },
          ],
          contentRect: { width: MIN_SHELL_WIDTH + 160, height: 900 },
        } as unknown as ResizeObserverEntry,
      ],
      this as never
    );
  }
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", WideObserver);

function memoryStore(): PreferenceStore {
  let value: string | null = null;
  return {
    read: () => value,
    write: next => {
      value = next;
    },
  };
}

/** How many times each side was mounted, which a switch must not change. */
const mounts = { canvas: 0, details: 0 };

function Counted({
  side,
  children,
}: {
  side: keyof typeof mounts;
  children: React.ReactNode;
}): React.JSX.Element {
  React.useEffect(() => {
    mounts[side] += 1;
  }, [side]);
  return <>{children}</>;
}

/**
 * One store for every render of a test: a new store is a new author's
 * preferences, which the shell reloads, drawing its regions afresh.
 */
let store = memoryStore();

function Shell({ shown }: { shown: boolean | undefined }): React.JSX.Element {
  return (
    <BuilderShell
      onExit={() => {}}
      store={store}
      onZoomChange={() => {}}
      renderPanel={panel => <p>{panel} panel</p>}
      topBar={<span>Page title</span>}
      topBarCenter={<button type="button">Desktop</button>}
      topBarEnd={<button type="button">Publish</button>}
      inspector={<p>right panel</p>}
      breadcrumb={<span>Body</span>}
      {...(shown === undefined
        ? {}
        : {
            details: {
              shown,
              content: (
                <Counted side="details">
                  <label>
                    Summary <input />
                  </label>
                </Counted>
              ),
            },
          })}
    >
      <Counted side="canvas">
        <p>the canvas</p>
      </Counted>
    </BuilderShell>
  );
}

/** Whether an element is out of sight and out of reach: invisible and inert. */
function steppedAside(element: Element): boolean {
  const aside = element.closest("[inert]");
  return aside !== null && aside.classList.contains("invisible");
}

/** Whether an element is drawn: inside nothing the bar hides. */
function shownIn(element: Element): boolean {
  return element.closest("[hidden]") === null;
}

const bar = () => screen.getByRole("banner", { name: "Editor actions" });

describe("the shell's second view", () => {
  it("hides only the canvas's tools in the top bar while it shows", () => {
    render(<Shell shown />);

    // Gone: the host's centre (the devices), the zoom and the panel toggles.
    expect(screen.queryByRole("button", { name: "Desktop" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Zoom in" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Left panel" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Right panel" })).toBeNull();
    // Kept: the exit, the host's start and end.
    expect(
      shownIn(within(bar()).getByRole("button", { name: "Exit editor" }))
    ).toBe(true);
    expect(shownIn(within(bar()).getByText("Page title"))).toBe(true);
    expect(
      shownIn(within(bar()).getByRole("button", { name: "Publish" }))
    ).toBe(true);
  });

  it("draws the same bar as the canvas does, with its tools, while it does not show", () => {
    render(<Shell shown={false} />);

    expect(shownIn(screen.getByRole("button", { name: "Desktop" }))).toBe(true);
    expect(shownIn(screen.getByRole("button", { name: "Zoom in" }))).toBe(true);
    expect(shownIn(screen.getByRole("button", { name: "Right panel" }))).toBe(
      true
    );
  });

  it("steps the left bar, the canvas, the right panel and the trail aside, kept mounted", () => {
    render(<Shell shown />);

    const rail = screen.getByRole("navigation", { name: "Editor panels" });
    expect(steppedAside(rail)).toBe(true);
    expect(steppedAside(screen.getByText("the canvas"))).toBe(true);
    expect(steppedAside(screen.getByText("right panel"))).toBe(true);
    expect(screen.getByText("Body").closest("footer")?.hidden).toBe(true);
    expect(steppedAside(screen.getByLabelText("Summary"))).toBe(false);
  });

  it("draws the second view only once it is first shown", () => {
    render(<Shell shown={false} />);

    expect(screen.queryByLabelText("Summary")).toBeNull();
    expect(steppedAside(screen.getByText("the canvas"))).toBe(false);
  });

  it("mounts neither side afresh across switches, and keeps what the second view holds", () => {
    const { rerender } = render(<Shell shown />);
    // Counted from here: the store's first read draws the regions once more.
    const before = { ...mounts };
    const field = screen.getByLabelText("Summary");
    fireEvent.change(field, { target: { value: "typed" } });

    rerender(<Shell shown={false} />);
    expect(steppedAside(screen.getByLabelText("Summary"))).toBe(true);
    rerender(<Shell shown />);

    expect(screen.getByLabelText("Summary")).toBe(field);
    expect((field as HTMLInputElement).value).toBe("typed");
    expect(mounts).toEqual(before);
  });

  it("leaves the canvas's keys alone while it shows", () => {
    render(<Shell shown />);
    const layers = within(
      screen.getByRole("navigation", { name: "Editor panels" })
    ).getByRole("button", { name: /Layers/ });
    const before = layers.getAttribute("aria-pressed");

    fireEvent.keyDown(document.body, { key: "l" });

    expect(layers.getAttribute("aria-pressed")).toBe(before);
  });

  it("answers the canvas's keys with no second view", () => {
    render(<Shell shown={undefined} />);
    const layers = within(
      screen.getByRole("navigation", { name: "Editor panels" })
    ).getByRole("button", { name: /Layers/ });
    const before = layers.getAttribute("aria-pressed");

    fireEvent.keyDown(document.body, { key: "l" });

    expect(layers.getAttribute("aria-pressed")).not.toBe(before);
  });
  it("names the second view as a region of the editor", () => {
    render(<Shell shown />);
    expect(screen.getByRole("region", { name: "Details" })).toBeTruthy();
  });

  it("takes focus from a side that steps aside, and leaves a bar control focused", () => {
    const { rerender } = render(<Shell shown={false} />);
    // A door inside the right panel, about to step aside.
    const door = document.createElement("button");
    screen.getByText("right panel").append(door);
    door.focus();
    rerender(<Shell shown />);
    expect(document.activeElement).toBe(
      screen.getByRole("region", { name: "Details" })
    );

    rerender(<Shell shown={false} />);
    // Out of the side now stepped aside, back to the canvas's region.
    expect(document.activeElement?.closest("[inert]")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);

    // From the bar, which stays: focus is left where it is.
    const publish = within(bar()).getByRole("button", { name: "Publish" });
    publish.focus();
    rerender(<Shell shown />);
    expect(document.activeElement).toBe(publish);
  });
});
