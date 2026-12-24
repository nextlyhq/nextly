// @vitest-environment jsdom
/**
 * Words typed on the editor's canvas and panels stay words.
 *
 * The editor shares one shortcut manager with the page it is mounted in. The
 * admin around it binds go-to sequences that open on a plain letter (`g r`, go
 * to roles), and the editor binds single letters of its own (`a` opens Add,
 * `d` opens Design). With a block selected and focus on the canvas or a panel
 * rather than a field (a click on a search box that did not reach its input
 * leaves it there), an author typing `background` completed `g r` and was
 * navigated out of the editor, and typing `Footer raised` opened Add and then
 * Design. The canvas's region, both side panels and the overlay host that
 * holds the editor's popups now declare themselves editing surfaces, so a
 * shortcut that opens on a plain character is held to the typing rule there.
 *
 * The host's binding stands in for the admin's, registered outside the shell
 * exactly as the admin registers its own. Each suppressing case types the
 * words that, in a control, do run the host's binding or open a panel with the
 * editor mounted, so what separates them is where the keystroke lands, not
 * whether the editor is on the page. The keys the editor does want on the
 * canvas (Delete, Alt+arrows, Escape, mod+k) are shown still working there.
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

import type { BlockDocument } from "@nextlyhq/blocks-engine";
import {
  EDITING_SHORTCUT_SCOPE,
  ShortcutProvider,
  useShortcuts,
} from "@nextlyhq/ui";

import { BuilderShell } from "./builder-shell";
import { CanvasFrameProvider } from "../canvas/canvas-frame-context";
import { CommandPalette } from "./command-palette";
import { BlockKeyboardActions } from "./keyboard-actions";
import type { EditorState } from "../store/editor-state";
import {
  CANVAS_ROOT_CLASS,
  MIN_SHELL_WIDTH,
  type PreferenceStore,
} from "../shell-state";

afterEach(cleanup);

// jsdom draws no layout, so it has no `scrollIntoView`; the command palette
// scrolls its highlighted row into view as it opens.
Element.prototype.scrollIntoView = function scrollIntoView() {};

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

/** Three top-level blocks, one of them holding a child. */
function pageDocument(): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      { id: "a", type: "acme/text", version: 1, props: {} },
      {
        id: "b",
        type: "acme/box",
        version: 1,
        props: {},
        children: [{ id: "b1", type: "acme/text", version: 1, props: {} }],
      },
      { id: "c", type: "acme/text", version: 1, props: {} },
    ],
  } as BlockDocument;
}

type EditorSpy = EditorState & {
  applyAll: ReturnType<typeof vi.fn>;
  select: ReturnType<typeof vi.fn>;
};

/** The open editor with `selectedId` selected, its edits recorded. */
function editorSpy(selectedId: string): EditorSpy {
  const doc = pageDocument();
  return {
    document: doc,
    selectedId,
    selection: { ids: [selectedId], primary: selectedId },
    select: vi.fn(),
    apply: vi.fn(() => doc),
    applyAll: vi.fn(() => doc),
    undo: vi.fn(() => Promise.resolve(true)),
    redo: vi.fn(() => Promise.resolve(true)),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
  } as unknown as EditorSpy;
}

/** The host page's go-to key, as the admin registers it: outside the shell. */
function HostGoTo({ onGo }: { onGo: () => void }): null {
  useShortcuts([{ keys: "g r", description: "Go to roles", run: onGo }], {
    name: "host-go-to",
  });
  return null;
}

interface HostPageProps {
  onGo: () => void;
  editor: EditorState;
  onAddBlockHere: () => void;
  /**
   * The frame the canvas is drawn in, once it sits inside the canvas's region,
   * as the editor draws it there; `null` for a canvas in the editor's own
   * document.
   */
  frame?: HTMLIFrameElement | null;
  children?: React.ReactNode;
}

/**
 * The editor inside a host page, with a block selected, the editor's own keys
 * registered, and a control of the host's own outside the editor.
 */
function HostPage({
  onGo,
  editor,
  onAddBlockHere,
  frame = null,
  children,
}: HostPageProps): React.JSX.Element {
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
          <div className={CANVAS_ROOT_CLASS} />
          <BlockKeyboardActions
            editor={editor}
            onSaveAsPattern={() => undefined}
            onAddBlockHere={onAddBlockHere}
          />
          {children}
        </BuilderShell>
      </CanvasFrameProvider>
    </ShortcutProvider>
  );
}

function renderHostPage(
  options: {
    framed?: boolean;
    selected?: string;
    children?: React.ReactNode;
  } = {}
) {
  const onGo = vi.fn();
  const onAddBlockHere = vi.fn();
  const editor = editorSpy(options.selected ?? "a");
  // Handed to the editor from its first render, as the editor's own frame
  // is, then placed in the canvas's region and loaded, as the editor draws it
  // there: its `load` is what hands the shell the frame's document to listen
  // in.
  const frame =
    options.framed === true ? document.createElement("iframe") : null;
  render(
    <HostPage
      onGo={onGo}
      editor={editor}
      onAddBlockHere={onAddBlockHere}
      frame={frame}
    >
      {options.children}
    </HostPage>
  );
  if (frame !== null) {
    screen.getByRole("region", { name: "Canvas" }).append(frame);
    act(() => {
      frame.dispatchEvent(new Event("load"));
    });
  }
  return { onGo, onAddBlockHere, editor, frame };
}

/** Each character of `text` pressed on `target`, as typing it does. */
function type(target: Element, text: string): void {
  for (const key of text) {
    fireEvent.keyDown(target, { key, shiftKey: key !== key.toLowerCase() });
  }
}

const RAIL_ITEMS = ["Add", "Layers", "Pages", "Components", "Design"];

function railItem(name: string): HTMLElement {
  return within(
    screen.getByRole("navigation", { name: "Editor panels" })
  ).getByRole("button", { name });
}

/** Which of the rail's panels is open, by whether its item is pressed. */
function openPanels(): string[] {
  return RAIL_ITEMS.filter(
    name => railItem(name).getAttribute("aria-pressed") === "true"
  );
}

const canvasRegion = () => screen.getByRole("region", { name: "Canvas" });

/** The two strings from the report, then the editor's other character keys. */
const TYPED = ["background", "Footer raised", "and/or!"];

/** Types every string on `target` and says what moved. */
function typeEverything(
  target: Element,
  page: { onGo: () => void; onAddBlockHere: () => void }
) {
  const before = openPanels();
  for (const text of TYPED) type(target, text);
  expect(page.onGo).not.toHaveBeenCalled();
  expect(page.onAddBlockHere).not.toHaveBeenCalled();
  expect(openPanels()).toEqual(before);
}

describe("words typed with the editor on the page and a block selected", () => {
  it("run the host's go-to key from the host's own control (the control)", () => {
    const page = renderHostPage();
    const control = screen.getByRole("button", { name: "Host control" });
    type(control, "background");
    expect(page.onGo).toHaveBeenCalledTimes(1);
  });

  it("open a panel, and add a block, from the rail (the control)", () => {
    const page = renderHostPage();
    const rail = railItem("Pages");
    type(rail, "raised");
    expect(openPanels()).toEqual(["Design"]);
    fireEvent.keyDown(rail, { key: "/" });
    expect(page.onAddBlockHere).toHaveBeenCalledTimes(1);
  });

  it("run nothing from the canvas's region", () => {
    const page = renderHostPage();
    typeEverything(canvasRegion(), page);
  });

  it("run nothing from inside the canvas's frame", () => {
    const page = renderHostPage({ framed: true });
    const inner = page.frame?.contentDocument ?? null;
    if (inner === null) throw new Error("jsdom gave the frame no document");
    // A key typed with focus in the frame is dispatched in the frame's own
    // document, which the shell's manager listens on as well: the control at
    // the end shows it does, with the region's declaration taken off.
    typeEverything(inner.body, page);
    const region = canvasRegion();
    for (const name of Object.keys(EDITING_SHORTCUT_SCOPE)) {
      region.removeAttribute(name);
    }
    type(inner.body, "gr");
    expect(page.onGo).toHaveBeenCalledTimes(1);
  });

  it("run nothing from the open left panel", () => {
    const page = renderHostPage();
    fireEvent.click(railItem("Layers"));
    const panel = screen.getByText("layers panel").closest("section");
    if (panel === null) throw new Error("the left panel did not open");
    typeEverything(panel, page);
    expect(openPanels()).toEqual(["Layers"]);
  });

  it("run nothing from the right panel", () => {
    const page = renderHostPage();
    typeEverything(
      screen.getByRole("complementary", { name: "Right panel" }),
      page
    );
  });

  it("run nothing from a popup the editor holds, where a click missed its field", () => {
    const page = renderHostPage();
    // A colour picker's popup portals into the editor's overlay host: a part
    // of it that is not its search field, as a click that missed the field
    // leaves focus on.
    const host = document.querySelector('[data-slot="builder-overlay-host"]');
    if (host === null) throw new Error("the shell drew no overlay host");
    const popupPart = document.createElement("div");
    popupPart.tabIndex = -1;
    host.append(popupPart);
    typeEverything(popupPart, page);
  });
});

describe("the editor's own keys on the canvas", () => {
  it("still delete the selected block", () => {
    const page = renderHostPage({ selected: "a" });
    canvasRegion().focus();
    fireEvent.keyDown(canvasRegion(), { key: "Delete" });
    expect(page.editor.applyAll.mock.calls[0]?.[0]?.[0]?.kind).toBe("remove");
  });

  it("still move it with Alt and an arrow", () => {
    renderHostPage({ selected: "c" });
    canvasRegion().focus();
    const event = new KeyboardEvent("keydown", {
      key: "ArrowUp",
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    canvasRegion().dispatchEvent(event);
    // Taken by the editor's move binding, which consumes the keys it answers.
    expect(event.defaultPrevented).toBe(true);
  });

  it("still move the selection on Escape", () => {
    // A top-level block: Escape clears the selection, the editor's own answer.
    const page = renderHostPage({ selected: "a" });
    canvasRegion().focus();
    fireEvent.keyDown(canvasRegion(), { key: "Escape" });
    expect(page.editor.select).toHaveBeenCalledWith(null);
  });

  it("still open the command palette on mod+k", () => {
    renderHostPage({
      children: (
        <CommandPalette
          commands={[{ id: "add", label: "Add a section", run: () => {} }]}
        />
      ),
    });
    const region = canvasRegion();
    // One of the two is `mod` on whichever platform the manager detects.
    fireEvent.keyDown(region, { key: "k", ctrlKey: true });
    fireEvent.keyDown(region, { key: "k", metaKey: true });
    expect(screen.getByText("Add a section")).toBeTruthy();
  });
});
