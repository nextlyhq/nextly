// @vitest-environment jsdom

/**
 * The editor's left bar: five panels (Add, Layers, Pages, Components and
 * Design) in that order, Settings and Help at its foot, and every item an
 * icon alone, named by its tooltip on hover (with the key that opens it) and
 * by its accessible name, with no text label drawn under it.
 *
 * Each case names the broken bar it rules out: a sixth panel or one missing,
 * the foot's items among the panels, a word drawn beside an icon, a tooltip
 * that names the item without its key, or one that names another item.
 *
 * @module editor-rail.test
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LEFT_PANELS } from "../shell-state";

import { EditorRail } from "./editor-rail";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** The bar as the shell draws it, with every panel and Settings offered. */
function renderRail(keysOn = true): HTMLElement {
  render(
    <ShortcutProvider>
      <EditorRail
        openPanel={null}
        isAvailable={() => true}
        onSelect={() => {}}
        onHelp={() => {}}
        onSettings={() => {}}
        railRef={() => {}}
        keysOn={keysOn}
      />
    </ShortcutProvider>
  );
  return screen.getByRole("navigation", { name: "Editor panels" });
}

/** The names of a list's buttons, in the order the bar draws them. */
function buttonsIn(list: Element): string[] {
  return [...list.querySelectorAll("button")].map(
    button => button.getAttribute("aria-label") ?? ""
  );
}

/**
 * The tooltip a pointer resting on `item` opens: the name it gives, then the
 * key it shows, if any ("Add · A").
 */
function tooltipOnHover(item: HTMLElement): string {
  fireEvent.pointerMove(item, { pointerType: "mouse" });
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  const tip = screen.getByRole("tooltip");
  const key = tip.querySelector("kbd")?.textContent?.trim();
  const name = [...tip.childNodes]
    .filter(node => node.nodeName !== "KBD")
    .map(node => node.textContent ?? "")
    .join("")
    .trim();
  const text = key === undefined ? name : `${name} · ${key}`;
  // Moved off again, so the next item's tooltip is the only one.
  fireEvent.pointerLeave(item, { pointerType: "mouse" });
  fireEvent.keyDown(document.body, { key: "Escape" });
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  return text;
}

describe("the editor's left bar", () => {
  it("keeps five panels, then Settings and Help at its foot", () => {
    const rail = renderRail();
    const [panels, foot] = rail.querySelectorAll("ul");
    expect(panels).toBeDefined();
    expect(foot).toBeDefined();
    expect(buttonsIn(panels!)).toEqual([
      "Add",
      "Layers",
      "Pages",
      "Components",
      "Design",
    ]);
    expect(buttonsIn(foot!)).toEqual(["Settings", "Help"]);
    // The panels the shell knows are the bar's five: none is left out of it,
    // and Settings is a dialog at the foot, never a sixth panel.
    expect([...LEFT_PANELS]).toEqual([
      "add",
      "layers",
      "pages",
      "components",
      "design",
    ]);
  });

  it("draws an icon alone on every item, with no text label", () => {
    const rail = renderRail();
    const buttons = [...rail.querySelectorAll("button")];
    expect(buttons).toHaveLength(7);
    for (const button of buttons) {
      // Named for assistive technology by its label, and drawing no words.
      expect(
        button.textContent?.trim(),
        button.getAttribute("aria-label")!
      ).toBe("");
      expect(button.querySelector("svg")).not.toBeNull();
    }
    // No text anywhere in the bar besides what a tooltip shows on hover.
    expect(rail.textContent?.trim()).toBe("");
  });

  it("names each item and the key that opens it in the tooltip a hover shows", () => {
    vi.useFakeTimers();
    renderRail();
    const tip = (name: string) =>
      tooltipOnHover(screen.getByRole("button", { name }));
    expect(tip("Add")).toBe("Add · A");
    expect(tip("Layers")).toBe("Layers · L");
    expect(tip("Pages")).toBe("Pages · P");
    expect(tip("Components")).toBe("Components · C");
    expect(tip("Design")).toBe("Design · D");
    // The foot's items open a dialog and have no key of their own.
    expect(tip("Settings")).toBe("Settings");
    expect(tip("Help")).toBe("Help");
  });

  it("gives each panel its key for assistive technology too", () => {
    renderRail();
    const keys = ["Add", "Layers", "Pages", "Components", "Design"].map(name =>
      screen.getByRole("button", { name }).getAttribute("aria-keyshortcuts")
    );
    expect(keys).toEqual(["A", "L", "P", "C", "D"]);
  });

  it("names no key in a tooltip while the single-letter keys are off", () => {
    vi.useFakeTimers();
    renderRail(false);
    expect(tooltipOnHover(screen.getByRole("button", { name: "Layers" }))).toBe(
      "Layers"
    );
  });
});
