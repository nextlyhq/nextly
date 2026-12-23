// @vitest-environment jsdom
/**
 * Words typed on the editor's canvas and panels stay words.
 *
 * The editor shares one shortcut manager with the page it is mounted in, and
 * the admin around it binds go-to sequences that open on a plain letter
 * (`g r`, go to roles). With focus on the canvas or a panel rather than a
 * field, an author typing `background` completed `g r` and was navigated out
 * of the editor. The canvas's region and both side panels now declare
 * themselves editing surfaces, so such a sequence is held to the typing rule
 * there; the host's binding stands in for the admin's below, registered
 * outside the shell exactly as the admin registers its own.
 *
 * Each suppressing case types the same word that, in the control, runs the
 * host's binding with the editor mounted, so what separates them is where the
 * keystroke lands, not whether the editor is on the page.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ShortcutProvider, useShortcuts } from "@nextlyhq/ui";

import { BuilderShell } from "./builder-shell";
import { CanvasFrameProvider } from "../canvas/canvas-frame-context";
import { CommandPalette } from "./command-palette";
import { MIN_SHELL_WIDTH, type PreferenceStore } from "../shell-state";

afterEach(cleanup);

/** Wide enough for the full shell: it measures its container to decide. */
const WIDE = MIN_SHELL_WIDTH + 160;

/** `ResizeObserver`, which jsdom lacks, reporting one wide container. */
class WideResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) {
    this.callback(
      [
        {
          target,
          borderBoxSize: [{ inlineSize: WIDE, blockSize: 900 }],
          contentRect: { width: WIDE, height: 900 },
        } as unknown as ResizeObserverEntry,
      ],
      this as never
    );
  }
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", WideResizeObserver);
vi.stubGlobal(
  "matchMedia",
  vi.fn(() => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
);

function memoryStore(): PreferenceStore {
  let value: string | null = null;
  return {
    read: () => value,
    write: next => {
      value = next;
    },
  };
}

/** The host page's go-to key, as the admin registers it: outside the shell. */
function HostGoTo({ onGo }: { onGo: () => void }): null {
  useShortcuts([{ keys: "g r", description: "Go to roles", run: onGo }], {
    name: "host-go-to",
  });
  return null;
}

/**
 * The editor inside a host page, with the canvas drawn in a frame inside the
 * canvas's region as the editor draws it, and a control of the host's own
 * outside the editor.
 */
function HostPage({
  onGo,
  children,
}: {
  onGo: () => void;
  children?: React.ReactNode;
}): React.JSX.Element {
  const [frame, setFrame] = React.useState<HTMLIFrameElement | null>(null);
  return (
    <ShortcutProvider>
      <HostGoTo onGo={onGo} />
      <button type="button">Host control</button>
      <CanvasFrameProvider frame={frame}>
        <BuilderShell
          onExit={vi.fn()}
          store={memoryStore()}
          renderPanel={panel => <p>{panel} panel</p>}
          inspector={<p>Style tab</p>}
        >
          <iframe title="Page" ref={setFrame} />
          {children}
        </BuilderShell>
      </CanvasFrameProvider>
    </ShortcutProvider>
  );
}

/** Each character of `text` pressed on `target`, as typing it does. */
function type(target: EventTarget, text: string): void {
  for (const key of text) fireEvent.keyDown(target, { key });
}

function renderHostPage(children?: React.ReactNode) {
  const onGo = vi.fn();
  render(<HostPage onGo={onGo}>{children}</HostPage>);
  return { onGo };
}

const canvasRegion = () => screen.getByRole("region", { name: "Canvas" });

describe("a word typed with the editor on the page", () => {
  it("runs the host's go-to key from the host's own control (the control)", () => {
    const { onGo } = renderHostPage();
    const control = screen.getByRole("button", { name: "Host control" });
    act(() => control.focus());
    type(control, "background");
    expect(onGo).toHaveBeenCalledTimes(1);
  });

  it("runs nothing of the host's from the canvas's region", () => {
    const { onGo } = renderHostPage();
    type(canvasRegion(), "background");
    expect(onGo).not.toHaveBeenCalled();
  });

  it("runs nothing of the host's from inside the canvas's frame", () => {
    const { onGo } = renderHostPage();
    const frame = screen.getByTitle("Page") as HTMLIFrameElement;
    const inner = frame.contentDocument;
    if (inner === null) throw new Error("jsdom gave the frame no document");
    // A key typed with focus in the frame is dispatched in the frame's own
    // document, which the shell's manager listens on as well.
    type(inner.body, "background");
    expect(onGo).not.toHaveBeenCalled();
  });

  it("runs nothing of the host's from the open left panel", () => {
    const { onGo } = renderHostPage();
    fireEvent.click(
      within(
        screen.getByRole("navigation", { name: "Editor panels" })
      ).getByRole("button", { name: "Layers" })
    );
    const panel = screen.getByText("layers panel").closest("section");
    if (panel === null) throw new Error("the left panel did not open");
    type(panel, "background");
    expect(onGo).not.toHaveBeenCalled();
  });

  it("runs nothing of the host's from the right panel", () => {
    const { onGo } = renderHostPage();
    type(
      screen.getByRole("complementary", { name: "Right panel" }),
      "background"
    );
    expect(onGo).not.toHaveBeenCalled();
  });
});

describe("the command palette, from the canvas", () => {
  it("still opens on mod+k", () => {
    renderHostPage(
      <CommandPalette
        commands={[{ id: "add", label: "Add a section", run: () => {} }]}
      />
    );
    const region = canvasRegion();
    // One of the two is `mod` on whichever platform the manager detects.
    fireEvent.keyDown(region, { key: "k", ctrlKey: true });
    fireEvent.keyDown(region, { key: "k", metaKey: true });
    expect(screen.getByText("Add a section")).toBeTruthy();
  });
});
