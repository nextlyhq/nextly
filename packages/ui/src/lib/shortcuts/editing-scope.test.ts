// @vitest-environment jsdom
/**
 * What an editing surface does to the keys typed on it.
 *
 * The defect: with focus on a surface that is not a field (an editor's canvas,
 * one of its panels), every word typed there was offered to the shortcut stack
 * key by key, and a sequence that opens on a plain character completed inside
 * an ordinary word. `background` holds `g` then `r`, and the admin's "go to
 * roles" ran, navigating the author out of the editor.
 *
 * The property under test is that a sequence opening on a plain character does
 * not START or COMPLETE while the keystroke lands inside a declared editing
 * surface (or a `role="application"` widget), while everything else the stack
 * answers there still works: a single key, a chord with a modifier, Escape.
 * Each case types into a real element through the manager's own listener, so
 * the target and its ancestors are what the browser would hand it, and each
 * suppressing case has a control beside it in which the same keys DO run the
 * binding, so a fixture that never reached the mechanism cannot pass.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createShortcutManager,
  EDITING_SHORTCUT_SCOPE,
  type ShortcutBinding,
} from "./manager";

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  document.body.replaceChildren();
});

/** A manager listening on `target`, as a provider attaches one. */
function listeningManager(target: Document = document) {
  const manager = createShortcutManager({ isApple: false });
  cleanups.push(manager.attach(target));
  return manager;
}

/** Listens on a second document too, as the editor does for its canvas frame. */
function alsoListenOn(
  manager: ReturnType<typeof createShortcutManager>,
  target: Document
): void {
  cleanups.push(manager.attach(target));
}

const binding = (
  keys: string,
  run: () => void,
  extra: Partial<ShortcutBinding> = {}
): ShortcutBinding => ({ keys, description: `test ${keys}`, run, ...extra });

function press(
  target: EventTarget,
  key: string,
  init: KeyboardEventInit = {}
): void {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      // Crosses a shadow root, as a real keystroke does.
      composed: true,
      ...init,
    })
  );
}

/** Each character of `text` pressed on `target`, as typing it does. */
function type(target: EventTarget, text: string): void {
  for (const character of text) press(target, character);
}

/** A focusable element that is not a field, with what it declares. */
function surface(attributes: Record<string, string> = {}): HTMLDivElement {
  const element = document.createElement("div");
  element.tabIndex = 0;
  for (const [name, value] of Object.entries(attributes)) {
    element.setAttribute(name, value);
  }
  document.body.append(element);
  return element;
}

/** The admin's go-to sequence, in the shape the palette registers it. */
function goToRoles() {
  const manager = listeningManager();
  const goTo = vi.fn();
  manager.register([binding("g r", goTo)], { name: "go-to", depth: 0 });
  return { manager, goTo };
}

describe("a sequence opening on a plain character, typed on a surface that is not a field", () => {
  it("completes inside a word where nothing declares the surface (the control)", () => {
    const { goTo } = goToRoles();
    type(surface(), "background");
    expect(goTo).toHaveBeenCalledTimes(1);
  });

  it("does not complete inside a word typed on an editing surface", () => {
    const { goTo } = goToRoles();
    type(surface({ ...EDITING_SHORTCUT_SCOPE }), "background");
    expect(goTo).not.toHaveBeenCalled();
  });

  it("does not complete on a control inside an editing surface either", () => {
    const { goTo } = goToRoles();
    const button = document.createElement("button");
    surface({ ...EDITING_SHORTCUT_SCOPE }).append(button);
    type(button, "background");
    expect(goTo).not.toHaveBeenCalled();
  });

  it("does not complete inside a role=application widget, which declares it without the attribute", () => {
    const { goTo } = goToRoles();
    const thumb = document.createElement("span");
    thumb.tabIndex = 0;
    surface({ role: "application" }).append(thumb);
    type(thumb, "background");
    expect(goTo).not.toHaveBeenCalled();
  });

  it("does not complete when the second key lands on the surface after the first landed outside it", () => {
    const { goTo } = goToRoles();
    const outside = surface();
    const inside = surface({ ...EDITING_SHORTCUT_SCOPE });
    press(outside, "g");
    press(inside, "r");
    expect(goTo).not.toHaveBeenCalled();
  });

  it("still completes when the binding says it fires while typing", () => {
    const manager = listeningManager();
    const run = vi.fn();
    manager.register([binding("g r", run, { whenTyping: true })], {
      name: "go-to",
      depth: 0,
    });
    type(surface({ ...EDITING_SHORTCUT_SCOPE }), "gr");
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("the boundaries an editing surface is found across", () => {
  it("covers a frame drawn inside the surface, whose keys arrive in the frame's own document", () => {
    const { manager, goTo } = goToRoles();
    const region = surface({ ...EDITING_SHORTCUT_SCOPE });
    const frame = document.createElement("iframe");
    region.append(frame);
    const inner = frame.contentDocument;
    if (inner === null) throw new Error("jsdom gave the frame no document");
    alsoListenOn(manager, inner);
    type(inner.body, "background");
    expect(goTo).not.toHaveBeenCalled();
  });

  it("does not cover a frame outside any surface (the control)", () => {
    const { manager, goTo } = goToRoles();
    const frame = document.createElement("iframe");
    surface().append(frame);
    const inner = frame.contentDocument;
    if (inner === null) throw new Error("jsdom gave the frame no document");
    alsoListenOn(manager, inner);
    type(inner.body, "background");
    expect(goTo).toHaveBeenCalledTimes(1);
  });

  it("covers an element in a shadow root whose host is inside the surface", () => {
    const { goTo } = goToRoles();
    const host = document.createElement("div");
    surface({ ...EDITING_SHORTCUT_SCOPE }).append(host);
    const inner = document.createElement("span");
    inner.tabIndex = 0;
    host.attachShadow({ mode: "open" }).append(inner);
    type(inner, "background");
    expect(goTo).not.toHaveBeenCalled();
  });
});

describe("what an editing surface leaves working", () => {
  it("opens the command palette on mod+k", () => {
    const manager = listeningManager();
    const open = vi.fn();
    manager.register([binding("mod+k", open)], { name: "palette", depth: 0 });
    press(surface({ ...EDITING_SHORTCUT_SCOPE }), "k", { ctrlKey: true });
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("completes a sequence that opens on a modifier", () => {
    const manager = listeningManager();
    const run = vi.fn();
    manager.register([binding("mod+k c", run)], { name: "chord", depth: 0 });
    const editing = surface({ ...EDITING_SHORTCUT_SCOPE });
    press(editing, "k", { ctrlKey: true });
    press(editing, "c");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("answers the surface's own single keys", () => {
    const manager = listeningManager();
    const openLayers = vi.fn();
    manager.register([binding("l", openLayers)], { name: "panels", depth: 0 });
    press(surface({ ...EDITING_SHORTCUT_SCOPE }), "l");
    expect(openLayers).toHaveBeenCalledTimes(1);
  });

  it("answers Escape", () => {
    const manager = listeningManager();
    const dismiss = vi.fn();
    manager.register([binding("Escape", dismiss)], { name: "esc", depth: 0 });
    press(surface({ ...EDITING_SHORTCUT_SCOPE }), "Escape");
    expect(dismiss).toHaveBeenCalledTimes(1);
  });
});
