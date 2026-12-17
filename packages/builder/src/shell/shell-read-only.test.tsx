// @vitest-environment jsdom
/**
 * The shell for a document the person may look at but not change: no left
 * bar, no right panel and no buttons or keys that would show them, with the
 * top bar, the zoom, the canvas and the second view kept, and the author's
 * own side preferences left as they were.
 *
 * @module shell-read-only.test
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BuilderShell } from "./builder-shell";
import { MIN_SHELL_WIDTH, type PreferenceStore } from "../shell-state";

afterEach(() => {
  cleanup();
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

/** A store holding an author's sides as they left them: Layers open. */
function storeWithLayersOpen(): PreferenceStore & { value: () => string } {
  let value: string | null = JSON.stringify({ leftPanel: "layers" });
  return {
    read: () => value,
    write: next => {
      value = next;
    },
    value: () => value ?? "",
  };
}

function Shell({
  readOnly,
  store,
  request,
}: {
  readOnly: boolean;
  store: PreferenceStore;
  request?: { panel: "pages"; count: number };
}): React.JSX.Element {
  return (
    <BuilderShell
      readOnly={readOnly}
      {...(request === undefined ? {} : { openPanelRequest: request })}
      onExit={() => {}}
      store={store}
      onZoomChange={() => {}}
      renderPanel={panel => <p>{panel} panel</p>}
      renderSettings={() => <p>settings dialog</p>}
      topBar={<span>Page title</span>}
      topBarCenter={<button type="button">Desktop</button>}
      topBarEnd={<button type="button">Preview</button>}
      inspector={<p>inspector body</p>}
      breadcrumb={<span>Body</span>}
      details={{ shown: false, content: <p>the fields</p> }}
    >
      <p>the canvas</p>
    </BuilderShell>
  );
}

describe("the shell for a document the person may only read", () => {
  it("leaves out the left bar, its panels, the right panel and both toggles", () => {
    render(<Shell readOnly store={storeWithLayersOpen()} />);

    expect(
      screen.queryByRole("navigation", { name: "Editor panels" })
    ).toBeNull();
    expect(screen.queryByText("layers panel")).toBeNull();
    expect(screen.queryByText("inspector body")).toBeNull();
    expect(screen.queryByRole("button", { name: "Left panel" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Right panel" })).toBeNull();
  });

  it("keeps the top bar, the zoom, the canvas and the trail", () => {
    render(<Shell readOnly store={storeWithLayersOpen()} />);

    expect(screen.getByRole("button", { name: "Exit editor" })).toBeTruthy();
    expect(screen.getByText("Page title")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Desktop" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Zoom in" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Preview" })).toBeTruthy();
    expect(screen.getByText("the canvas")).toBeTruthy();
    expect(screen.getByText("Body")).toBeTruthy();
  });

  it("opens no side on the keys that show them, and keeps the author's sides as left", () => {
    const store = storeWithLayersOpen();
    render(<Shell readOnly store={store} />);
    const before = store.value();

    fireEvent.keyDown(document, { key: "\\", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "l" });

    expect(screen.queryByText("layers panel")).toBeNull();
    expect(screen.queryByText("inspector body")).toBeNull();
    expect(JSON.parse(store.value())).toMatchObject(JSON.parse(before));
  });

  it("opens no panel asked for from outside, and keeps the author's sides as left", () => {
    const store = storeWithLayersOpen();
    const { rerender } = render(<Shell readOnly store={store} />);
    const before = store.value();

    rerender(
      <Shell readOnly store={store} request={{ panel: "pages", count: 1 }} />
    );

    expect(screen.queryByText("pages panel")).toBeNull();
    expect(JSON.parse(store.value())).toMatchObject(JSON.parse(before));
  });

  it("opens a panel asked for from outside for a document they may change", () => {
    // CONTROL: the same request, editable.
    const store = storeWithLayersOpen();
    const { rerender } = render(<Shell readOnly={false} store={store} />);
    rerender(
      <Shell
        readOnly={false}
        store={store}
        request={{ panel: "pages", count: 1 }}
      />
    );
    expect(screen.getByText("pages panel")).toBeTruthy();
  });

  it("draws both sides, as the author left them, for a document they may change", () => {
    // CONTROL: the same shell and preferences, without `readOnly`.
    render(<Shell readOnly={false} store={storeWithLayersOpen()} />);

    expect(
      screen.getByRole("navigation", { name: "Editor panels" })
    ).toBeTruthy();
    expect(screen.getByText("layers panel")).toBeTruthy();
    expect(screen.getByText("inspector body")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Right panel" })).toBeTruthy();
  });
});
